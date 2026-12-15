"""Durable, independent WebDAV export of verified SN archives and calibration evidence."""
import base64
from contextlib import contextmanager
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path, PurePosixPath
import ssl
import tempfile
import threading
import time
from urllib.parse import quote, unquote, urlsplit, urlunsplit

from .installation import archive_directory, require, sn_directory_name
from .store import job_id, now, read_json, sha256

RAW_SUFFIXES = {'.mcap', '.bag', '.db3', '.livox', '.lvx'}


def normalized_url(value):
    require(isinstance(value, str) and len(value) <= 2048, 'WebDAV 地址无效')
    parsed = urlsplit(value.strip())
    require(parsed.scheme in ('http', 'https') and parsed.hostname and parsed.username is None
            and parsed.password is None and not parsed.query and not parsed.fragment, '请填写不含账号密码的完整 HTTP/HTTPS WebDAV 目录地址')
    parsed.port  # Validate port before saving.
    path = unquote(parsed.path).rstrip('/')
    require(not any(x in ('.', '..') for x in path.split('/'))
            and not any(ord(x) < 32 for x in value), 'WebDAV 目录地址无效')
    return urlunsplit((parsed.scheme, parsed.netloc, quote(path, safe='/'), '', ''))


def private_json(path, data):
    path = Path(path)
    descriptor, name = tempfile.mkstemp(prefix=path.name + '.', suffix='.tmp', dir=path.parent)
    temporary = Path(name)
    try:
        with os.fdopen(descriptor, 'w', encoding='utf-8') as stream:
            json.dump(data, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def target_key(settings):
    return hashlib.sha256((settings['url'] + '\n' + settings['username']).encode()).hexdigest()


class DAVError(Exception):
    def __init__(self, status):
        self.status = status
        messages = {401: 'NAS 认证失败，请检查账号密码', 403: 'NAS 拒绝访问，请检查共享目录的读写权限',
                    404: 'NAS 目录或文件不存在', 405: 'NAS 不支持该 WebDAV 操作',
                    409: 'NAS 父目录不存在', 507: 'NAS 可用空间不足'}
        super().__init__(messages.get(status, 'NAS WebDAV 请求失败') + f'（HTTP {status}）')


class WebDAV:
    """Stream files; verify by streaming readback. Never follow authentication redirects."""
    def __init__(self, settings):
        parsed = urlsplit(settings['url'])
        self.parsed = parsed
        self.base = parsed.path.rstrip('/')
        self.auth = 'Basic ' + base64.b64encode((settings['username'] + ':' + settings['password']).encode()).decode()

    @contextmanager
    def request(self, method, path='', body=None, length=None, headers=None):
        p = self.parsed
        cls = http.client.HTTPSConnection if p.scheme == 'https' else http.client.HTTPConnection
        connection = cls(p.hostname, p.port, timeout=30, blocksize=1024 * 1024)
        extra = {'Authorization': self.auth, **(headers or {})}
        if length is not None:
            extra['Content-Length'] = str(length)
        target = self.base + ('/' + quote(path, safe='/') if path else '/')
        try:
            connection.request(method, target, body=body, headers=extra)
            response = connection.getresponse()
            yield response
        finally:
            connection.close()

    def check(self):
        with self.request('PROPFIND', headers={'Depth': '0'}) as response:
            if response.status not in (200, 207):
                raise DAVError(response.status)

    def mkdir(self, relative):
        with self.request('MKCOL', relative) as response:
            if response.status not in (201, 204, 405):
                raise DAVError(response.status)
            if response.status == 405:
                # Existing collections are normal. A file at this path must not pass.
                with self.request('PROPFIND', relative, headers={'Depth': '0'}) as probe:
                    if probe.status not in (200, 207):
                        raise DAVError(probe.status)
                    import xml.etree.ElementTree as ET
                    require(ET.fromstring(probe.read()).find('.//{DAV:}collection') is not None, 'NAS 路径已被同名文件占用')

    def digest(self, relative):
        with self.request('GET', relative) as response:
            if response.status == 404:
                return None
            if response.status != 200:
                raise DAVError(response.status)
            digest = hashlib.sha256()
            for block in iter(lambda: response.read(1024 * 1024), b''):
                digest.update(block)
            return digest.hexdigest()

    def small_json(self, relative):
        with self.request('GET', relative) as response:
            if response.status == 404:
                return None
            if response.status != 200:
                raise DAVError(response.status)
            body = response.read(16385)
            require(len(body) <= 16384, 'NAS 完成记录过大')
            return json.loads(body)

    def put(self, relative, path):
        with Path(path).open('rb') as stream:
            with self.request('PUT', relative, stream, Path(path).stat().st_size) as response:
                if response.status not in (200, 201, 204):
                    raise DAVError(response.status)


def safe_file(root, relative):
    part = PurePosixPath(relative)
    require(part.parts and not part.is_absolute() and '..' not in part.parts, '归档文件路径无效')
    root = Path(root).resolve(strict=True)
    path = root.joinpath(*part.parts)
    require(not any(p.is_symlink() for p in (path, *path.parents) if p != root and root in p.parents), '归档文件不能包含符号链接')
    require(path.is_file() and path.resolve().is_relative_to(root), '归档文件缺失：' + relative)
    return path


def build_plan(store, installation, ident, directory):
    """Reference existing immutable files; no second copy of images or recordings."""
    archive = archive_directory(installation, ident)
    receipt = read_json(archive / 'receipt.json')
    require(receipt['id'] == ident and receipt.get('validation', '').endswith('passed'), '只上传格式校验通过的归档')
    entries = []

    def add(root, relative, destination, expected):
        path = safe_file(root, relative)
        require(sha256(path) == expected, '上传源 SHA 已改变：' + destination)
        entries.append({'path': destination, 'source': str(path), 'sha256': expected, 'bytes': path.stat().st_size})

    for item in read_json(archive / 'archive-manifest.json')['files']:
        require(Path(item['path']).suffix.lower() not in RAW_SUFFIXES, '归档包含原始录包')
        add(archive, item['path'], 'archive/' + item['path'], item['sha256'])
    add(archive, 'archive-manifest.json', 'archive/archive-manifest.json', sha256(archive / 'archive-manifest.json'))
    require(sha256(archive / 'package.json') == receipt['package_sha256'], '板端安装包 SHA 已改变')
    a = read_json(archive / 'sources/station-a-job.json')
    b = read_json(archive / 'sources/station-b-job.json')
    for job, expected_id in ((a, receipt['a_job_id']), (b, receipt['b_job_id'])):
        require(job['id'] == expected_id and job['sn'] == receipt['sn'] and job['status'] == 'succeeded'
                and job['result']['quality_status'] == 'passed', 'A/B 来源与归档不一致或未通过质量检查')
    stops = b['request']['scene_dependencies']
    require(bool(stops), 'B 归档缺少停位来源')

    def add_job(job, prefix):
        require(job['sn'] == receipt['sn'] and job['status'] == 'succeeded', '停位／图集与归档 SN 不一致')
        root = store.directory(job['id'])
        for item in job['result']['artifacts']:
            relative = item['path']
            suffix = Path(relative).suffix.lower()
            if suffix in RAW_SUFFIXES or (suffix == '.zip' and Path(relative).name != 'calibration-samples.zip'):
                continue
            add(root, relative, prefix + '/' + relative, item['sha256'])
            if relative == 'output/calibration-dataset.json':
                for image in read_json(root / relative)['images']:
                    add(root, image['path'], prefix + '/' + image['path'], image['sha256'])
        add(root, 'job-input.json', prefix + '/job-input.json', sha256(root / 'job-input.json'))

    add_job(a, 'station-a/solve')
    capture = a['request'].get('capture_dependency', {})
    capture_ids = {x['job_id'] for x in capture.get('sources', [])}
    if capture.get('job_id'):
        capture_ids.add(capture['job_id'])
    for capture_id in sorted(capture_ids):
        add_job(store.get(capture_id), 'station-a/captures/' + capture_id)
    add_job(b, 'station-b/solve')
    for number, stop in enumerate(stops, 1):
        job = store.get(stop['job_id'])
        root = store.directory(job['id'])
        require(sha256(safe_file(root, 'output/scene.json')) == stop['sha256'], 'B 停位特征与联合标定输入不一致')
        add_job(job, f'station-b/stops/{number:03d}-{job["id"]}')
    require(len({x['path'] for x in entries}) == len(entries), 'NAS 文件路径重复')
    manifest = {'schema_version': 'hscalib-nas-archive-v1', 'sn': receipt['sn'], 'archive_id': ident,
                'a_job_id': a['id'], 'b_job_id': b['id'], 'stops': len(stops), 'raw_recordings': False,
                'camera_bindings': [{'calibration_key': f'cam{i}', 'role': role, 'camera_id': camera_id}
                                    for i, (role, camera_id) in enumerate(zip(('front', 'right', 'rear', 'left'), (3, 2, 4, 5)))],
                'files': [{k: v for k, v in x.items() if k != 'source'} for x in entries]}
    private_json(directory / 'manifest.json', manifest)
    entries.append({'path': 'manifest.json', 'source': str(directory / 'manifest.json'),
                    'sha256': sha256(directory / 'manifest.json'), 'bytes': (directory / 'manifest.json').stat().st_size})
    plan = {'sn': receipt['sn'], 'archive_id': ident, 'files': entries,
            'remote': sn_directory_name(receipt['sn']) + '/' + ident,
            'manifest_sha256': entries[-1]['sha256'], 'stops': len(stops)}
    private_json(directory / 'plan.json', plan)
    return plan


class NAS:
    def __init__(self, store, installation):
        self.store, self.installation = store, installation
        self.root = store.root / 'nas'
        self.root.mkdir(mode=0o700, exist_ok=True)
        self.root.chmod(0o700)
        (self.root / 'queue').mkdir(exist_ok=True)
        self.stop = threading.Event()

    @contextmanager
    def control(self):
        with (self.root / 'control.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield

    def settings(self):
        path = self.root / 'settings.json'
        return read_json(path) if path.exists() else {'enabled': False, 'url': '', 'username': '', 'password': ''}

    def public_settings(self):
        settings = self.settings()
        return {k: v for k, v in settings.items() if k != 'password'} | {'password_saved': bool(settings.get('password'))}

    def health(self):
        try:
            return read_json(self.root / 'health.json')
        except FileNotFoundError:
            return {'state': 'ready'}

    def save_settings(self, data):
        require(isinstance(data, dict) and type(data.get('enabled')) is bool, 'NAS 设置无效')
        url = normalized_url(data.get('url', ''))
        username = data.get('username', '')
        require(isinstance(username, str) and len(username) <= 256 and ':' not in username
                and not any(ord(x) < 32 for x in username), 'NAS 账号无效')
        with self.control():
            old = self.settings()
            same_account = old['username'] == username and urlsplit(old['url']).netloc == urlsplit(url).netloc
            password = data.get('password') or (old['password'] if same_account else '')
            require(isinstance(password, str) and len(password) <= 4096, 'NAS 密码无效')
            require(not data['enabled'] or (username and password), '请先填写 NAS 账号密码，再启用自动上传')
            private_json(self.root / 'settings.json', {'enabled': data['enabled'], 'url': url,
                                                     'username': username, 'password': password})
        return self.public_settings()

    def state(self, ident):
        job_id(ident)
        path = self.root / 'queue' / ident / 'state.json'
        state = read_json(path) if path.exists() else {'id': ident, 'state': 'not_queued'}
        settings = self.settings()
        if state.get('target_key') and state['target_key'] != target_key(settings):
            return {'id': ident, 'state': 'not_queued'}
        return {k: v for k, v in state.items() if k not in ('target_key', 'next_attempt')}

    def enqueue(self, ident, retry=False):
        require(self.installation, '尚未配置本地 SN 标定归档')
        archive_directory(self.installation, ident)
        settings = self.settings()
        require(settings['enabled'], '请先在 NAS 设置中启用自动上传')
        with self.control():
            directory = self.root / 'queue' / job_id(ident)
            directory.mkdir(exist_ok=True)
            path = directory / 'state.json'
            state = read_json(path) if path.exists() else {}
            same_target = state.get('target_key') == target_key(settings)
            if not same_target or (retry and state.get('state') in ('failed', 'retrying', 'paused')):
                state = {'id': ident, 'state': 'queued', 'created': now(), 'attempts': 0, 'target_key': target_key(settings)}
                private_json(path, state)
        return self.state(ident)

    def discover(self):
        if not self.installation or not self.settings()['enabled']:
            return
        root = Path(self.installation['archive_root'])
        latest = {}
        for path in (*root.glob('*/receipt.json'), *root.glob('*/*/receipt.json')):
            receipt = read_json(path)
            key = receipt['b_job_id']
            if receipt.get('validation', '').endswith('passed') and (key not in latest or receipt['created'] > latest[key]['created']):
                latest[key] = receipt
        for receipt in latest.values():
            self.enqueue(receipt['id'])

    def upload(self, directory, state, settings):
        path = directory / 'state.json'
        state.update(state='preparing', attempts=state.get('attempts', 0) + 1, error=None, updated=now())
        private_json(path, state)
        plan_path = directory / 'plan.json'
        plan = read_json(plan_path) if plan_path.exists() else build_plan(self.store, self.installation, state['id'], directory)
        dav = WebDAV(settings)
        dav.check()  # Configured base directory must already exist; never create arbitrary share roots.
        prefix = plan['remote']
        total = sum(x['bytes'] for x in plan['files'])
        state.update(state='uploading', sn=plan['sn'], remote=settings['url'] + '/' + quote(prefix, safe='/'),
                     total_bytes=total, total_files=len(plan['files']), done_bytes=0, done_files=0, stops=plan['stops'])
        marker = dav.small_json(prefix + '/_SUCCESS.json')
        if marker:
            require(marker.get('manifest_sha256') == plan['manifest_sha256']
                    and dav.digest(prefix + '/manifest.json') == plan['manifest_sha256'], 'NAS 已完成目录与本地归档不一致，拒绝覆盖')
        else:
            made = set()
            for item in plan['files']:
                current = self.settings()
                if self.stop.is_set() or not current['enabled'] or target_key(current) != state['target_key']:
                    state.update(state='paused', updated=now())
                    private_json(path, state)
                    return
                source = Path(item['source'])
                require(source.is_file() and not source.is_symlink() and sha256(source) == item['sha256'], '上传源文件缺失或 SHA 已改变：' + item['path'])
                remote = prefix + '/' + item['path']
                parts = PurePosixPath(remote).parts[:-1]
                for end in range(1, len(parts) + 1):
                    folder = '/'.join(parts[:end])
                    if folder not in made:
                        dav.mkdir(folder)
                        made.add(folder)
                if dav.digest(remote) != item['sha256']:
                    dav.put(remote, source)
                    require(dav.digest(remote) == item['sha256'], 'NAS 文件读回 SHA 不一致：' + item['path'])
                state.update(done_files=state['done_files'] + 1, done_bytes=state['done_bytes'] + item['bytes'],
                             current_file=item['path'], updated=now())
                private_json(path, state)
            marker = {'schema_version': 'hscalib-nas-complete-v1', 'sn': plan['sn'], 'archive_id': state['id'],
                      'manifest_sha256': plan['manifest_sha256'], 'files': len(plan['files']), 'bytes': total, 'completed': now()}
            marker_path = directory / '_SUCCESS.json'
            private_json(marker_path, marker)
            dav.put(prefix + '/_SUCCESS.json', marker_path)
            require(dav.small_json(prefix + '/_SUCCESS.json') == marker, 'NAS 完成记录读回不一致')
        state.update(state='succeeded', done_bytes=total, done_files=len(plan['files']), completed=now(), error=None)
        private_json(path, state)

    def tick(self):
        # One uploader across all web processes; restarting either process resumes durable jobs.
        with (self.root / 'uploader.lock').open('a') as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return
            settings = self.settings()
            if not settings['enabled']:
                return
            self.discover()
            for path in sorted((self.root / 'queue').glob('*/state.json')):
                state = read_json(path)
                if (state['target_key'] != target_key(settings) or state['state'] in ('succeeded', 'failed')
                        or state.get('next_attempt', 0) > time.time()):
                    continue
                try:
                    self.upload(path.parent, state, settings)
                except Exception as error:
                    # Never include server response bodies, credentials or arbitrary exception URLs.
                    if isinstance(error, DAVError):
                        message = str(error)
                    elif isinstance(error, ssl.SSLError):
                        message = 'NAS HTTPS 证书校验失败，请配置受信任证书'
                    elif isinstance(error, ValueError):
                        message = str(error)[:500]
                    else:
                        message = 'NAS 连接或传输中断，请检查网络后重试'
                    terminal = isinstance(error, ValueError) or (isinstance(error, DAVError) and error.status in (401, 403, 405, 507))
                    state.update(state='failed' if terminal or state.get('attempts', 0) >= 5 else 'retrying', error=message,
                                 next_attempt=time.time() + min(300, 10 * 2 ** state.get('attempts', 0)), updated=now())
                    private_json(path, state)
                break  # Re-read configuration before the next job.

    def run(self):
        while not self.stop.is_set():
            try:
                self.tick()
                health = self.root / 'health.json'
                if health.exists():
                    health.unlink()
            except Exception:
                # Surface queue/configuration failures even when no per-job state can be written.
                try:
                    private_json(self.root / 'health.json', {'state': 'failed', 'updated': now(),
                        'error': 'NAS 后台队列读取失败，请检查本机配置、归档清单及磁盘权限'})
                except OSError:
                    pass
            self.stop.wait(2)

    def start(self):
        threading.Thread(target=self.run, name='nas-uploader', daemon=True).start()

    def check(self):
        try:
            WebDAV(self.settings()).check()
        except DAVError as error:
            raise ValueError(str(error)) from None
        except (OSError, http.client.HTTPException, ValueError):
            raise ValueError('NAS 连接检查失败，请检查地址、网络及 HTTPS 证书') from None
        return {'connected': True, 'url': self.settings()['url']}
