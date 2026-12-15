import hashlib
import fcntl
import json
import math
import re
import sqlite3
from contextlib import contextmanager, nullcontext
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID


def now():
    return datetime.now(timezone.utc).isoformat()


def parse_json(text, opencv=False):
    if opencv:
        # OpenCV emits 1. in otherwise JSON reports. Never rewrite string values.
        text = re.sub(r'"(?:\\.|[^"\\])*"|(-?\d+)\.(?=[eE,\]}\s])',
                      lambda m: m[1] + '.0' if m[1] is not None else m[0], text)

    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError(f"JSON 重复键：{key}")
            result[key] = value
        return result

    def finite(value):
        if isinstance(value, float) and not math.isfinite(value):
            raise ValueError("JSON 含非有限数")
        if isinstance(value, dict):
            for item in value.values():
                finite(item)
        elif isinstance(value, list):
            for item in value:
                finite(item)

    result = json.loads(text, object_pairs_hook=pairs,
                        parse_constant=lambda s: (_ for _ in ()).throw(ValueError(f"非法数：{s}")))
    finite(result)
    return result


def read_json(path, opencv=False):
    return parse_json(Path(path).read_text(encoding="utf-8"), opencv)


def write_json(path, data):
    path = Path(path)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    temporary.replace(path)


def sha256(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def job_id(value):
    if str(UUID(value)) != value:
        raise ValueError("无效作业 ID")
    return value


class Store:
    def __init__(self, root):
        self.root = Path(root).resolve()
        (self.root / "jobs").mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY, kind TEXT NOT NULL, sn TEXT NOT NULL,
                status TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL,
                request TEXT NOT NULL, result TEXT, error TEXT)""")
            # Append-only: the newest row per SN is the current frozen A result.
            db.execute("""CREATE TABLE IF NOT EXISTS a_selections (
                id INTEGER PRIMARY KEY AUTOINCREMENT, sn TEXT NOT NULL, job_id TEXT NOT NULL,
                camera_sha256 TEXT NOT NULL, created TEXT NOT NULL)""")

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.root / "jobs.sqlite3", timeout=30)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def directory(self, ident):
        return self.root / "jobs" / job_id(ident)

    @staticmethod
    def decode(row):
        if row is None:
            raise KeyError("作业不存在")
        result = dict(row)
        result["request"] = parse_json(result["request"])
        result["result"] = parse_json(result["result"]) if result["result"] else None
        return result

    def get(self, ident):
        job_id(ident)
        with self.connect() as db:
            return self.decode(db.execute("SELECT * FROM jobs WHERE id=?", (ident,)).fetchone())

    def list(self):
        with self.connect() as db:
            return [self.decode(row) for row in db.execute("SELECT * FROM jobs ORDER BY created DESC LIMIT 100")]

    @contextmanager
    def device_control(self):
        with (self.root / "device-control.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise ValueError("设备正在安装标定或操作身份，请等待完成") from None
            yield lock

    def enqueue(self, ident, request):
        timestamp = now()
        with self.device_control() if request["kind"].startswith("capture_") else nullcontext():
            return self._enqueue(ident, request, timestamp)

    def _enqueue(self, ident, request, timestamp):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if request.get('submission_key'):
                for row in db.execute("SELECT id, request FROM jobs WHERE kind='solve_a' AND status IN ('queued','running')"):
                    if parse_json(row['request']).get('submission_key')==request['submission_key']:
                        return row['id']
            if request["kind"].startswith("capture_") and db.execute("SELECT 1 FROM jobs WHERE substr(kind,1,8)='capture_' AND status IN ('queued','running') LIMIT 1").fetchone():
                raise ValueError("已有预览／采集会话，请先结束当前会话")
            db.execute("INSERT INTO jobs VALUES (?,?,?,?,?,?,?,?,?)",
                       (ident, request["kind"], request["sn"], "queued", timestamp, timestamp,
                        json.dumps(request, ensure_ascii=False), None, None))
            return ident

    def claim(self, kinds=None):
        parameters = () if kinds is None else tuple(kinds)
        if kinds is not None and not parameters:
            return None
        kind_filter = "" if kinds is None else " AND kind IN (" + ",".join("?" for _ in parameters) + ")"
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM jobs WHERE status='queued'" + kind_filter + " ORDER BY created LIMIT 1", parameters).fetchone()
            if row is None:
                return None
            db.execute("UPDATE jobs SET status='running', updated=? WHERE id=?", (now(), row["id"]))
            return self.decode(row)

    def finish(self, ident, status, result=None, error=None):
        with self.connect() as db:
            db.execute("UPDATE jobs SET status=?, result=?, error=?, updated=? WHERE id=?",
                       (status, json.dumps(result, ensure_ascii=False, allow_nan=False) if result else None,
                        error, now(), ident))

    def recover(self):
        # Only call under the exclusive worker lock; never silently retry a solver.
        with self.connect() as db:
            db.execute("UPDATE jobs SET status='interrupted', error=?, updated=? WHERE status='running'",
                       ("上次 worker 中断，保留输入及日志；请新建求解作业", now()))

    def freeze_a(self, ident, camera_sha256):
        with self.device_control():
            return self._freeze_a(ident, camera_sha256)

    def _freeze_a(self, ident, camera_sha256):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            job = self.decode(db.execute("SELECT * FROM jobs WHERE id=?", (ident,)).fetchone())
            db.execute("INSERT INTO a_selections (sn, job_id, camera_sha256, created) VALUES (?,?,?,?)",
                       (job["sn"], ident, camera_sha256, now()))
        return self.frozen_a(job["sn"], job["request"].get("model", "4VL"))

    def frozen_a(self, sn, model="4VL"):
        # Join immutable job requests: no rewriting old tasks or schema migration.
        with self.connect() as db:
            for row in db.execute("SELECT s.*, j.request FROM a_selections s JOIN jobs j ON j.id=s.job_id WHERE s.sn=? ORDER BY s.id DESC", (sn,)):
                value = dict(row)
                if parse_json(value.pop("request")).get("model", "4VL") == model:
                    return value
        return None

    def frozen_jobs(self):
        with self.connect() as db:
            latest = {}
            for row in db.execute("SELECT s.sn, s.job_id, j.request FROM a_selections s JOIN jobs j ON j.id=s.job_id ORDER BY s.id DESC"):
                key = (row["sn"], parse_json(row["request"]).get("model", "4VL"))
                latest.setdefault(key, row["job_id"])
            return set(latest.values())
