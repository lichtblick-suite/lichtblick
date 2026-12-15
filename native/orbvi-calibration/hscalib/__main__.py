import argparse

from .server import serve
from .worker import work

parser = argparse.ArgumentParser(description="hscalib 真实离线求解工作台")
commands = parser.add_subparsers(dest="command", required=True)
web = commands.add_parser("serve")
web.add_argument("--config", help="工具配置 JSON（命令参数数组，不使用 shell）")
web.add_argument("--port", type=int, default=8850)
web.add_argument("--host", default="127.0.0.1", help="监听地址；局域网访问时填写本机实际 IP")
web.add_argument("--no-worker", action="store_true", help="由 systemd 单独管理 worker 时使用")
worker = commands.add_parser("worker")
worker.add_argument("--once", action="store_true")
for command in (web, worker):
    command.add_argument("--data", default=".local/data")
args = parser.parse_args()
if args.command == "serve":
    serve(args.data, args.config, args.port, not args.no_worker, args.host)
else:
    work(args.data, args.once)
