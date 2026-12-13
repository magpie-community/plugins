from contextlib import contextmanager
from datetime import date
from errno import EACCES, EAGAIN
import fcntl
import json
import os
import re
from pathlib import Path
import stat
import subprocess
import sys

from collect_routing_map import EXIT_CODES, KEY_ENV, collect, gateway_origin, valid_admin_key


PACKAGE_ROOT = Path(__file__).resolve().parents[1]
GATEWAY_ENV = "MAGPIE_ROUTING_MAP_GATEWAY_URL"
SNAPSHOT = "routing-snapshot.json"
PENDING = ".routing-snapshot.pending"
LOCK = ".routing-snapshot.lock"
MAX_SNAPSHOT = 32 * 1024 * 1024
UNCONFIGURED, UNAVAILABLE, MISSING, BUSY = 2, 4, 5, 6
INVALID_RANGE, UNSUPPORTED_RANGE = 7, 8
RANGE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}\.\.[0-9]{4}-[0-9]{2}-[0-9]{2}")
NO_FOLLOW = os.O_NOFOLLOW | os.O_NONBLOCK


def private_mode(info, expected):
    return info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == expected


@contextmanager
def private_directory(path, create):
    if (not path.is_absolute() or path.is_relative_to(PACKAGE_ROOT)
            or path.resolve().is_relative_to(PACKAGE_ROOT)):
        raise ValueError
    if create:
        path.mkdir(mode=0o700, parents=True, exist_ok=True)
    directory = os.open(path, os.O_RDONLY | os.O_DIRECTORY | NO_FOLLOW)
    try:
        if not private_mode(os.fstat(directory), 0o700):
            raise ValueError
        yield directory
    finally:
        os.close(directory)


def private_file(directory, name, flags=os.O_RDONLY, mode="rb"):
    fd = os.open(name, flags | NO_FOLLOW, 0o600, dir_fd=directory)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or not private_mode(info, 0o600) or info.st_nlink > 1:
            raise ValueError
        return os.fdopen(fd, mode)
    except BaseException:
        os.close(fd)
        raise


def check_file(directory, name):
    try:
        with private_file(directory, name):
            return True
    except FileNotFoundError:
        return False


def verify_envelope(result):
    if result.keys() != {"schemaVersion", "status", "source", "capabilities", "snapshot"}:
        raise ValueError
    source, snapshot = result["source"], result["snapshot"]
    if (type(result["schemaVersion"]) is not int or result["schemaVersion"] != 1
            or source.keys() != {"kind", "version", "timezone", "collectedAt"} or source["kind"] != "magpie"
            or result["status"] not in ("ok", "empty") or result["capabilities"]["topology"]["status"] != result["status"]
            or not all(isinstance(snapshot[field], list) for field in ("keys", "groups"))
            or not all(isinstance(snapshot[field], dict) for field in ("models", "providers", "usage", "details", "keyDetails"))
            or not isinstance(snapshot["captured"], str) or source["collectedAt"] != snapshot["captured"]):
        raise ValueError


def read_snapshot(directory):
    with private_file(directory, SNAPSHOT) as stream:
        data = stream.read(MAX_SNAPSHOT + 1)
    if len(data) > MAX_SNAPSHOT:
        raise ValueError
    verify_envelope(json.loads(data.decode("utf-8")))
    return data


def change_snapshot(directory, action, origin, key, runtime):
    with private_file(directory, LOCK, os.O_RDWR | os.O_CREAT, "r+b") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            if error.errno in (EACCES, EAGAIN):
                return BUSY, None
            raise

        present = check_file(directory, SNAPSHOT)
        if check_file(directory, PENDING):
            os.unlink(PENDING, dir_fd=directory)
        if action == "clear":
            if present:
                os.unlink(SNAPSHOT, dir_fd=directory)
            return 0, None

        result = collect(origin, key)
        status = EXIT_CODES[result["status"]]
        if status:
            return status, None
        verify_envelope(result)
        data = json.dumps(result, allow_nan=False, separators=(",", ":")).encode() + b"\n"
        if len(data) > MAX_SNAPSHOT:
            raise ValueError
        env = {name: value for name, value in os.environ.items() if name not in (KEY_ENV, GATEWAY_ENV)}
        subprocess.run(
            [runtime, str(PACKAGE_ROOT / "service" / "validate-snapshot.cjs")],
            input=data, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            check=True, timeout=5, env=env,
        )
        with private_file(directory, PENDING, os.O_WRONLY | os.O_CREAT | os.O_EXCL, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(PENDING, SNAPSHOT, src_dir_fd=directory, dst_dir_fd=directory)
        return 0, data


def range_snapshot(origin, key, period):
    if not RANGE.fullmatch(period):
        return INVALID_RANGE, None
    start, end = period.split("..")
    try:
        if date.fromisoformat(start) > date.fromisoformat(end):
            return INVALID_RANGE, None
    except ValueError:
        return INVALID_RANGE, None

    result = collect(origin, key, (period,))
    status = EXIT_CODES[result["status"]]
    if status:
        return status, None
    outcome = result["capabilities"]["usage"]["periods"][period]
    if outcome not in ("available", "empty"):
        return {"unsupported": UNSUPPORTED_RANGE, "unauthorized": EXIT_CODES["unauthorized"]}.get(outcome, UNAVAILABLE), None
    verify_envelope(result)
    data = json.dumps(result, allow_nan=False, separators=(",", ":")).encode() + b"\n"
    return (0, data) if len(data) <= MAX_SNAPSHOT else (UNAVAILABLE, None)


def run(action, path, arg):
    origin, key = None, None
    if action in ("refresh", "range"):
        origin = gateway_origin(os.environ.get(GATEWAY_ENV))
        key = os.environ.get(KEY_ENV)
        if not origin or not valid_admin_key(key):
            return UNCONFIGURED, None
    if action == "range":
        return range_snapshot(origin, key, arg)
    try:
        with private_directory(path, create=action == "refresh") as directory:
            if action == "read":
                return 0, read_snapshot(directory)
            return change_snapshot(directory, action, origin, key, arg)
    except FileNotFoundError:
        if action == "read":
            return MISSING, None
        if action == "clear":
            return 0, None
        raise


def main():
    if len(sys.argv) < 3:
        return UNAVAILABLE
    action, directory, *args = sys.argv[1:]
    if (action not in ("read", "refresh", "clear", "range") or not os.path.isabs(directory)
            or len(args) != (1 if action in ("refresh", "range") else 0)
            or action == "refresh" and not os.path.isabs(args[0])):
        return UNAVAILABLE
    os.umask(0o077)
    try:
        status, data = run(action, Path(directory), args[0] if args else None)
        if data is not None:
            with os.fdopen(os.dup(1), "wb") as output:
                output.write(data)
        return status
    except (Exception, KeyboardInterrupt):
        return UNAVAILABLE


if __name__ == "__main__":
    sys.exit(main())
