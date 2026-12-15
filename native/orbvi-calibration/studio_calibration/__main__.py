# SPDX-License-Identifier: MPL-2.0
"""CLI entrypoint for the standalone ORBVI Studio 4VL calibration service."""

import argparse
import os
from pathlib import Path

from .server import serve


def main() -> None:
    parser = argparse.ArgumentParser(description="ORBVI Studio standalone 4VL calibration service")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("ORBVI_CALIBRATION_PORT", "8858")),
    )
    parser.add_argument(
        "--data",
        default=os.environ.get("ORBVI_CALIBRATION_DATA", str(Path.home() / ".orbvi-studio-calibration")),
    )
    parser.add_argument(
        "--config",
        default=os.environ.get("ORBVI_CALIBRATION_CONFIG") or None,
    )
    parser.add_argument("--no-worker", action="store_true")
    args = parser.parse_args()
    serve(args.data, args.config, host=args.host, port=args.port, auto_worker=not args.no_worker)


if __name__ == "__main__":
    main()
