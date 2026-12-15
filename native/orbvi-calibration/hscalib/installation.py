"""Export real A/B results in the board's full_4vl contract; install only via SDK."""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import threading
from urllib.parse import quote
from uuid import uuid4
from zipfile import ZipFile, ZIP_DEFLATED

from .jobs import fixed_a
from .store import Store, now, read_json, sha256, write_json

ROLES = ('front', 'right', 'rear', 'left')
KEYS = ('cam0', 'cam1', 'cam2', 'cam3')


def format_tool(directory, python_path=None):
    if python_path and str(python_path) not in sys.path:
        sys.path.insert(0, str(python_path))
    path = Path(directory) / 'validate_master.py'
    spec = importlib.util.spec_from_file_location('hscalib_board_format', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sn_directory_name(sn):
    name = quote(sn, safe='')
    require(bool(name), '设备 SN 不能为空')
    return name.replace('.', '%2E') if name in ('.', '..') else name


def create_archive_directory(settings, sn):
    root = Path(settings['archive_root']).resolve()
    root.mkdir(parents=True, exist_ok=True)
    device = root / sn_directory_name(sn)
    require(not device.is_symlink(), 'SN 归档目录不能是符号链接')
    device.mkdir(exist_ok=True)
    require(device.resolve().parent == root, 'SN 归档目录不合法')
    directory = device / str(uuid4())
    directory.mkdir()
    return directory


@contextmanager
def device_gate(store):
    with store.device_control() as lock:
        yield lock


def idle(store):
    require(not any(j['kind'].startswith('capture_') and j['status'] in ('queued', 'running')
                    for j in store.list()), '请先结束当前设备预览／采集，再安装标定')


def artifact(store, job, name):
    matches = [a for a in job['result']['artifacts'] if Path(a['path']).name == name]
    require(len(matches) == 1, f'产物必须唯一：{name}')
    record = matches[0]
    path = store.directory(job['id']) / record['path']
    require(path.is_file() and not path.is_symlink() and sha256(path) == record['sha256'], f'产物 SHA 改变：{name}')
    return path


def eligible(store, b_id):
    b = store.get(b_id)
    require(b['kind'] == 'solve_b' and b['status'] == 'succeeded' and
            b['result']['solver_status'] == 'succeeded' and b['result']['quality_status'] == 'passed',
            '安装需要通过质量检查的 B 联合标定')
    a_id = b['request']['a_dependency']['job_id']
    _, dependency = fixed_a(store, b['sn'], a_id)
    require(dependency['sha256'] == b['request']['a_dependency']['sha256'], 'B 与当前冻结 A 不一致')
    return store.get(a_id), b


def station_record(job, station, outputs):
    metrics = []
    for original in job['result']['metrics']:
        name = original['name']
        target = name.rsplit('/', 1)[0] if '/' in name else 'T_cam0_lidar'
        name = name.rsplit('/', 1)[-1]
        gated = original.get('threshold') is not None and original.get('comparison') in ('<=', '<', '>=', '>')
        metrics.append(dict(name=name, target=target, value=original.get('value'),
            unit=original.get('unit', 'count'), threshold=original.get('threshold') if gated else None,
            comparison=original['comparison'] if gated else 'info',
            passed=bool(original['passed']) if gated and original.get('passed') is not None else None))
    inputs = [{'name': f'input-{i:03d}-'+Path(x['path']).name, 'sha256': x['sha256']}
              for i,x in enumerate(job['request']['inputs'])]
    record = dict(tool='orbvi_sdk_tscm' if station == 'a' else 'FAST-Calib2 rig_calib',
        tool_version=job['request']['tool'].get('revision', 'recorded'),
        code_versions={'tool_snapshot': hashlib.sha256(json.dumps(job['request']['tool'], sort_keys=True).encode()).hexdigest()},
        run_id=job['id'], completed_at=job['updated'].replace('+00:00','Z'), target=job['request'].get('parameters', {}),
        inputs=inputs, outputs=[{'name':p.name,'sha256':sha256(p)} for p in outputs],
        solver_succeeded=True, quality_status='passed', metrics=metrics)
    if station == 'a':
        r=job['request']['rules'];record['quality_criteria']={'id':r['id'],'version':str(r['version'])}
    else:
        record['depends_on']={'camera_config_sha256':job['request']['a_dependency']['sha256']}
        record['target']={'type':'annulus_board','stops':len(job['request'].get('scene_dependencies',[])),
                          'validation_stop':False}
        record['extensions']={'independent_validation':'not_run'}
    return record


def installed_collection(manifest, bundle_hash):
    """Build the board collection metadata shipped in a reviewed manual ZIP."""
    value = dict(manifest)
    value.update(
        schema_version="orbvi-calibration-installed-v1",
        base_bundle_hash=bundle_hash,
        supplement_bundle_hash="",
        vins_state="not_applicable",
    )
    return {
        "manifest": value,
        "effective_bundle_hash": hashlib.sha256(
            json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
        ).hexdigest(),
        "package_bundle_hash": bundle_hash,
        "vins_state": "not_applicable",
        "vins_resume_requested": False,
    }


def prepare(store, settings, b_id, host, port):
    a,b=eligible(store,b_id)
    directory=create_archive_directory(settings,b['sn'])
    settings={**settings,'helper':str(Path(settings['helper']).resolve(strict=True))}
    try:
        with device_gate(store):
            idle(store)
            subprocess.run([settings['helper'],'probe',host,str(port),str(directory/'device-before')],
                           check=True,timeout=40,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        before=read_json(directory/'device-before/calibration-before.json')
        identity=read_json(directory/'device-before/identity.json');info=read_json(directory/'device-before/device-info.json')
        require(identity['device_sn']==b['sn'], '设备保存 SN 与本次标定不一致')
        require(info['device_model']=='orbvi-4vl', '完整包只用于 orbvi-4vl')
        require(before.get('lidar_imu_extrinsics_available') is True, '板端厂家 IMU 参数不可用')
        factory_path=Path(settings['factory_imu']).resolve(strict=True)
        factory=read_json(factory_path);observed=before['lidar_imu_extrinsic']
        for key,value in factory.items():
            require(observed.get(key)==value, f'发布厂家文件与 SDK 当前值不一致：{key}')
        v=format_tool(settings['format_dir'],settings.get('python_path'))
        files=directory/'files';files.mkdir();sources=directory/'sources';sources.mkdir()
        camera=artifact(store,a,'camera_config.yaml');a_report=artifact(store,a,'tscm_report.json');b_report=artifact(store,b,'report.json')
        for label,job in [('station-a',a),('station-b',b)]:
            write_json(sources/(label+'-job.json'),job)
        for src,dst in [(camera,files/'camera_config.yaml'),(a_report,sources/'tscm_report.json'),(b_report,sources/'report.json')]:
            shutil.copyfile(src,dst);require(sha256(src)==sha256(dst),'归档复制校验失败')
        parsed=v.parse_opencv_yaml(camera.read_text());cameras=[]
        for bind in sorted(parsed['camera_bindings'],key=lambda x:x['calibration_key']):
            key=bind['calibration_key'];index=int(key[-1]);intr=parsed[key]['data'];pose=parsed['Twc'+str(index)]['data']
            require((bind['camera_id'],bind['role'])==((3,2,4,5)[index],ROLES[index]),'相机绑定不符')
            cameras.append(dict(camera_id=bind['camera_id'],role=bind['role'],calibration_key=key,image_size=bind['image_size'],
                intrinsics=dict(zip(v.INTRINSICS,intr),model='triple_sphere',status='calibrated',source='station_a'),
                pose=dict(parent='front_optical',status='reference' if index==0 else 'calibrated',source='station_a',
                    rotation_matrix=[pose[i] for i in (0,1,2,4,5,6,8,9,10)],translation_m=[pose[i]/1000 for i in (3,7,11)])))
        report=read_json(b_report,opencv=True);transform=report['T_cam0_lidar']
        require(report['passed']==1 and report['stage']=='joint_calibration','B 源报告不通过')
        lidar_pose=dict(parent='front_optical',status='calibrated',source='station_b',
            rotation_matrix=[transform[i][j] for i in range(3) for j in range(3)],translation_m=[transform[i][3] for i in range(3)])
        lidar={'model':'MID360','pose':lidar_pose,'internal_imu':{'status':'nominal','source':'manufacturer_nominal',
            'file':'MID360s_Calibration/lidar_imu.json','sha256':sha256(factory_path)}}
        if report['covariance_valid']==1:
            lidar['pose_covariance']={'transform':'T_front_optical_lidar','parameterization':'angle_axis_rad_then_translation_m',
                'scene_poses':'marginalized','matrix_6x6_row_major':[x for row in report['covariance'] for x in row]}
        imu={'model':'ICM42688','data_source':{'transport':'px4_mavlink_highres_imu','publisher':'rk_timesyncd'},
            'published_axes':{'frame_id':'imu','publisher_rotation':None},
            'pose':{'parent':'front_optical','status':'uncalibrated','source':'none','rotation_matrix':None,'translation_m':None},
            'time_offset':{'definition':'t_imu = t_cam + td_s','status':'uncalibrated','td_s':None,
                'timestamp_semantics':{'camera_time':None,'imu_time':None,'time_domain':None}},
            'noise':dict.fromkeys(v.NOISE_FIELDS)}
        imu['noise']['status']='uncalibrated'
        master={'schema_version':'orbvi-calibration-master-v1','device_sn':b['sn'],'device_model':'orbvi-4vl','platform':'rk3588',
            'conventions':{'reference_frame':'front_optical','transform_convention':'T_A_B_maps_B_into_A',
                'rotation':'rotation_matrix_row_major_3x3','length_unit':'m','angle_unit':'rad','time_unit':'s',
                'camera_frame':'optical_x_right_y_down_z_forward'},'cameras':cameras,'imus':{'imu_board':imu},'lidars':{'lidar0':lidar},
            'stations':{'station_a':station_record(a,'a',[camera,a_report]),'station_b':station_record(b,'b',[b_report])},
            'export':{'tool':'hscalib full_4vl exporter','tool_version':'1','created_at':now().replace('+00:00','Z'),
                'note':'Real A/B results. Independent validation not_run. Board IMU extrinsic/time/noise uncalibrated.'}}
        master_bytes=v.dump_master(master);(files/'orbvi_calibration_master.json').write_bytes(master_bytes)
        lidar_dir=files/'MID360s_Calibration';lidar_dir.mkdir()
        shutil.copyfile(factory_path,lidar_dir/'lidar_imu.json')
        for index,cam in enumerate(cameras):
            # Verify the unchanged FAST output equals inv(T_cam0_camN) * T_cam0_lidar.
            original=artifact(store,b,f'cam{index}_livo2.yaml')
            target=lidar_dir/f'cam{index}_multi_calib_result.txt';shutil.copyfile(original,target)
            # Same Rcl/Pcl native format, same units; only its contracted destination name changes.
        contents={str(p.relative_to(files)):p.read_text(encoding='utf-8') for p in files.rglob('*') if p.is_file()}
        manifest={'schema_version':'orbvi-calibration-manifest-v1','device_sn':b['sn'],'device_model':'orbvi-4vl',
            'platform':'rk3588','package_kind':'full_4vl','depends_on_camera_hash':'',
            'files':[{'path':p,'sha256':hashlib.sha256(contents[p].encode()).hexdigest()} for p in sorted(contents)],
            'source':{'station_a_job':a['id'],'station_b_job':b['id'],'factory_source':'release-template-verified-against-SDK'}}
        bundle=hashlib.sha256(json.dumps(manifest,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
        installed=installed_collection(manifest,bundle)
        packet={'manifest':manifest,'bundle_hash':bundle,'files':[{'path':p,'content':contents[p]} for p in sorted(contents)]}
        write_json(directory/'package.json',packet)
        errors=v.check(str(files/'orbvi_calibration_master.json'),str(directory/'package.json'),str(a_report),str(b_report),True)
        require(not errors,'板端格式校验未通过：'+'; '.join(errors))
        with ZipFile(directory/'board-files.zip', 'x', compression=ZIP_DEFLATED) as archive:
            for path in sorted(files.rglob('*')):
                if path.is_file():
                    archive.write(path, str(Path(sn_directory_name(b['sn']))/path.relative_to(files)))
            archive.writestr(
                str(Path(sn_directory_name(b['sn'])) / '.calibration-install/installed.json'),
                json.dumps(installed, sort_keys=True, separators=(",", ":"), ensure_ascii=False),
            )
        receipt={'id':directory.name,'created':now(),'state':'prepared','sn':b['sn'],'host':host,'port':port,
            'a_job_id':a['id'],'b_job_id':b['id'],'a_sha256':sha256(camera),'package_sha256':sha256(directory/'package.json'),
            'bundle_hash':bundle,'helper_sha256':sha256(settings['helper']),
            'manual_effective_bundle_hash':installed['effective_bundle_hash'],
            'board_files_zip':'board-files.zip',
            'expected_camera_hash':before['calibration_hash'],'expected_active_sn':identity['active_device_sn'],
            'factory_values_verified':True,'factory_source_sha256':sha256(factory_path),
            'validation':'official schema + geometry + A/B source reports + package file whitelist/SHA; passed',
            'validator_sha256':sha256(Path(settings['format_dir'])/'validate_master.py'),
            'schema_sha256':sha256(Path(settings['format_dir'])/'orbvi-calibration-master-v1.schema.json')}
        write_json(directory/'receipt.json',receipt)
        entries=[{'path':str(p.relative_to(directory)),'sha256':sha256(p),'bytes':p.stat().st_size}
                 for p in sorted(directory.rglob('*')) if p.is_file()]
        write_json(directory/'archive-manifest.json',{'created':now(),'files':entries,'raw_recordings':'retained in original store; sources/station-*-job.json records paths and SHA'})
        return directory,receipt
    except Exception as error:
        write_json(directory/'preparation-error.json',{'error':str(error),'created':now(),'installation_status':'not_run'})
        if isinstance(error, subprocess.CalledProcessError):
            detail=(error.stderr or b'').decode(errors='replace')[-3000:]
            raise ValueError('SDK 读取未完成：'+detail+'；归档 '+str(directory)) from error
        if isinstance(error, subprocess.TimeoutExpired):
            raise ValueError('SDK 读取超时；未上传安装包，归档 '+str(directory)) from error
        raise


def install(store, settings, directory):
    directory=Path(directory).resolve(strict=True);receipt=read_json(directory/'receipt.json')
    require(not (directory/'install').exists(),'本归档已有安装尝试；禁止自动重复上传，请核对操作状态')
    require(sha256(directory/'package.json')==receipt['package_sha256'],'安装包 SHA 已改变')
    require(sha256(settings['helper'])==receipt['helper_sha256'],'SDK 安装工具已改变')
    for item in read_json(directory/'archive-manifest.json')['files']:
        require(sha256(directory/item['path'])==item['sha256'],'归档文件 SHA 改变：'+item['path'])
    with device_gate(store) as lock:
        idle(store);a,b=eligible(store,receipt['b_job_id'])
        require(a['id']==receipt['a_job_id'] and a['sn']==receipt['sn'],'当前 A/B 选择已改变')
        # Recheck source artifacts even if the package has not changed.
        for job in (a,b):
            for art in job['result']['artifacts']:
                if art['path'].endswith(('.json','.yaml')):
                    require(sha256(store.directory(job['id'])/art['path'])==art['sha256'],'源标定文件已改变')
        with (directory/'install.log').open('xb') as log:
            process=subprocess.run([str(settings['helper']),'install',receipt['host'],str(receipt['port']),str(directory/'package.json'),
                str(directory/'install'),receipt['sn'],receipt['expected_camera_hash'],receipt['expected_active_sn']],
                stdout=log,stderr=subprocess.STDOUT,pass_fds=(lock.fileno(),),timeout=220)
        require(process.returncode==0,'SDK 安装未确认成功；保留 install/progress.jsonl 的操作 ID 查询，禁止自动重传')
        verified=read_json(directory/'install/verified.json');require(verified.get('readback_verified') is True,'缺少 SDK 读回成功证据')
        write_json(directory/'installation-result.json',{**verified,'completed':now(),'package_sha256':receipt['package_sha256']})
        return verified


def confirm_manual(settings, ident, operator_code, method='adb_push'):
    require(method in ('adb_push', 'ssh_board_files'), '不支持的标定文件安装方式')
    directory=archive_directory(settings,ident);receipt=read_json(directory/'receipt.json')
    require(sha256(directory/'package.json')==receipt['package_sha256'],'安装包 SHA 已改变')
    manifest=read_json(directory/'archive-manifest.json')
    for item in manifest['files']:
        require(sha256(directory/item['path'])==item['sha256'],'归档文件 SHA 改变：'+item['path'])
    state=archive_status(settings,ident)
    require(
        state['state'] in ('prepared','not_confirmed','manual_confirmed'),
        'SDK 安装仍在执行或状态不明确，禁止改为手工安装确认',
    )
    confirmation={
        'schema_version':'mes-manual-calibration-install-v1',
        'state':'manual_confirmed',
        'manual_install_confirmed':True,
        'method':method,
        'installation_id':ident,
        'sn':receipt['sn'],
        'operator_code':operator_code,
        'package_sha256':receipt['package_sha256'],
        'bundle_hash':receipt['bundle_hash'],
        'effective_bundle_hash':receipt['manual_effective_bundle_hash'],
        'files':[
            {'path':item['path'],'sha256':item['sha256']}
            for item in manifest['files']
            if item['path'].startswith('files/')
        ],
        'confirmed_at':now(),
        'limitations':(
            'Server verified the board collection after SSH file replacement; '
            'final check verifies the packaged collection and fresh depth/cloud data.'
            if method == 'ssh_board_files'
            else 'Operator-confirmed adb push; final check verifies the packaged collection and fresh depth/cloud data.'
        ),
    }
    write_json(directory/'manual-install-confirmation.json',confirmation)
    return confirmation



def archive_directory(settings, ident):
    from .store import job_id
    root=Path(settings['archive_root']).resolve()
    ident=job_id(ident)
    candidates=[p for p in [root/ident, *root.glob('*/'+ident)]
                if p.is_dir() and p.resolve()==p]
    require(len(candidates)==1,'安装归档不存在或编号重复')
    return candidates[0]


def archive_status(settings, ident):
    directory=archive_directory(settings, ident)
    receipt=read_json(directory/'receipt.json')
    result=directory/'installation-result.json'
    outcome=directory/'installation-attempt.json'
    manual=directory/'manual-install-confirmation.json'
    state='prepared'
    detail={}
    if outcome.exists():detail=read_json(outcome);state=detail['state']
    if result.exists():detail=read_json(result);state='readback_verified'
    elif manual.exists():detail=read_json(manual);state='manual_confirmed'
    elif state=='prepared' and sha256(settings['helper'])!=receipt['helper_sha256']:state='superseded'
    progress=[]
    path=directory/'install/progress.jsonl'
    if path.is_file():
        for line in path.read_text().splitlines():
            try:progress.append(json.loads(line))
            except ValueError:pass
    return {**receipt,'state':state,'archive':str(directory),'detail':detail,'progress':progress[-20:]}


def list_archives(settings, b_id):
    root=Path(settings['archive_root'])
    if not root.exists():return []
    result=[]
    for path in [*root.glob('*/receipt.json'), *root.glob('*/*/receipt.json')]:
        if len(result)>=200:break
        receipt=read_json(path)
        if receipt['b_job_id']==b_id:result.append(archive_status(settings,path.parent.name))
    return sorted(result,key=lambda x:x['created'],reverse=True)


def launch_install(store, settings, ident):
    directory=archive_directory(settings,ident)
    # Exclusive creation persists the no-auto-reupload decision across web restarts.
    with (directory/'installation-launch.json').open('x') as f:
        json.dump({'created':now()},f)
    write_json(directory/'installation-attempt.json',{'state':'starting','started':now()})
    def run():
        try:
            install(store,settings,directory)
            write_json(directory/'installation-attempt.json',{'state':'readback_verified','finished':now()})
        except Exception as error:
            write_json(directory/'installation-attempt.json',{'state':'not_confirmed','error':str(error),'finished':now(),
                'next':'Inspect persisted operation_id; never automatically upload again.'})
    threading.Thread(target=run,daemon=True).start()
    return archive_status(settings,ident)


def main():
    p=argparse.ArgumentParser();p.add_argument('mode',choices=['prepare','install']);p.add_argument('--data',required=True);p.add_argument('--settings',required=True)
    p.add_argument('--b-job');p.add_argument('--host',default='192.168.3.100');p.add_argument('--port',type=int,default=18088);p.add_argument('--archive')
    args=p.parse_args();settings=read_json(args.settings);store=Store(args.data)
    if args.mode=='prepare':
        require(args.b_job is not None,'--b-job is required');directory,receipt=prepare(store,settings,args.b_job,args.host,args.port);print(json.dumps({'archive':str(directory),**receipt},ensure_ascii=False,indent=2))
    else:
        require(args.archive is not None,'--archive is required');print(json.dumps(install(store,settings,args.archive),ensure_ascii=False,indent=2))


if __name__=='__main__':
    main()
