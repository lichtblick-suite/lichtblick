"""Read-only diagnosis of MCAP chunk/DataEnd CRCs; never repairs or approves a recording.

Uses Python's independent CRC implementation. SDK schema, completion and stream checks
remain authoritative. Output goes to stdout; the supplied recording is opened read-only.
"""

import argparse
import hashlib
import json
import os
import struct
import zlib
from pathlib import Path

MAGIC = b"\x89MCAP0\r\n"
BLOCK_BYTES = 1024 * 1024


def inspect(path):
    result = {"path": str(Path(path).resolve()), "scope": "chunk_and_data_end_crc_only",
              "chunks": 0, "errors": [], "unchecked_compression": [], "data_end": None}
    digest = hashlib.sha256()
    stream_crc = 0
    with Path(path).open("rb") as source:
        before = os.fstat(source.fileno())
        result["size_bytes"] = before.st_size

        def read(size):
            nonlocal stream_crc
            data = source.read(size)
            digest.update(data)
            stream_crc = zlib.crc32(data, stream_crc)
            if len(data) != size:
                raise ValueError(f"Truncated MCAP at byte {source.tell()}")
            return data

        def skip(size, *, chunk_crc=False):
            crc = 0
            while size:
                part = read(min(size, BLOCK_BYTES))
                if chunk_crc:
                    crc = zlib.crc32(part, crc)
                size -= len(part)
            return crc

        try:
            if read(len(MAGIC)) != MAGIC:
                raise ValueError("Invalid MCAP magic")
            while source.tell() < before.st_size - len(MAGIC):
                offset, preceding_crc = source.tell(), stream_crc
                opcode, length = struct.unpack("<BQ", read(9))
                if length > before.st_size - len(MAGIC) - source.tell():
                    raise ValueError(f"Record at byte {offset} exceeds file bounds")
                if opcode == 6:
                    if length < 40:
                        raise ValueError(f"Chunk at byte {offset} is too short")
                    _, _, size, stored = struct.unpack("<QQQI", read(28))
                    compression_size = struct.unpack("<I", read(4))[0]
                    if compression_size > length - 40 or compression_size > 1024:
                        raise ValueError(f"Invalid chunk compression header at byte {offset}")
                    compression = read(compression_size)
                    payload_size = struct.unpack("<Q", read(8))[0]
                    if payload_size != length - 40 - compression_size:
                        raise ValueError(f"Invalid chunk payload length at byte {offset}")
                    actual = skip(payload_size, chunk_crc=True)
                    result["chunks"] += 1
                    if compression:
                        result["unchecked_compression"].append({"offset": offset,
                            "compression": compression.decode("ascii", errors="replace")})
                    else:
                        if size != payload_size:
                            result["errors"].append({"offset": offset, "error": "chunk_size_mismatch"})
                        if stored and actual != stored:
                            result["errors"].append({"offset": offset, "error": "chunk_crc_mismatch",
                                "chunk": result["chunks"], "stored_crc32": f"{stored:08x}",
                                "computed_crc32": f"{actual:08x}", "payload_bytes": payload_size})
                elif opcode == 15:
                    if length != 4 or result["data_end"] is not None:
                        raise ValueError(f"Invalid DataEnd at byte {offset}")
                    stored = struct.unpack("<I", read(4))[0]
                    result["data_end"] = {"offset": offset, "stored_crc32": f"{stored:08x}",
                                          "computed_crc32": f"{preceding_crc:08x}"}
                    if stored and stored != preceding_crc:
                        result["errors"].append({"offset": offset, "error": "data_crc_mismatch"})
                else:
                    skip(length)
            if read(len(MAGIC)) != MAGIC:
                raise ValueError("Invalid trailing MCAP magic")
            if not result["chunks"] or result["data_end"] is None:
                raise ValueError("Missing MCAP chunks or DataEnd")
        except ValueError as error:
            result["errors"].append({"error": str(error)})
            # Hash every remaining original byte even when parsing cannot continue.
            for block in iter(lambda: source.read(BLOCK_BYTES), b""):
                digest.update(block)
        after = os.fstat(source.fileno())
        fields = ("st_dev", "st_ino", "st_size", "st_mtime_ns", "st_ctime_ns")
        if any(getattr(before, key) != getattr(after, key) for key in fields):
            result["errors"].append({"error": "Recording changed during inspection; digest is not stable"})
    result["sha256"] = digest.hexdigest()
    result["status"] = ("failed" if result["errors"] else "not_fully_checked"
                        if result["unchecked_compression"] else "checks_passed")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recording", type=Path)
    args = parser.parse_args()
    try:
        result = inspect(args.recording)
    except OSError as error:
        parser.exit(2, str(error) + "\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] == "checks_passed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
