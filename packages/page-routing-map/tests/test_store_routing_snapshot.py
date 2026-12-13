import json
import os
from pathlib import Path
import shutil
import signal
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from unittest import TestCase, skipUnless

from test_collect_routing_map import ADMIN, KEY_ENV, ROOT, TOKEN, USAGE, empty_gateway, gateway


GATEWAY_ENV = "MAGPIE_ROUTING_MAP_GATEWAY_URL"
SCRIPT = str(ROOT / "generator" / "store_routing_snapshot.py")
COMMAND = [sys.executable, "-B", SCRIPT]
RUNTIME = shutil.which("node") or shutil.which("bun")


def store_env(origin, token):
    env = os.environ.copy()
    for name, value in ((GATEWAY_ENV, origin), (KEY_ENV, token)):
        if value is None:
            env.pop(name, None)
        else:
            env[name] = value
    return env


def topology(label):
    responses = empty_gateway()
    responses[ADMIN + "routing-groups"] = (200, {
        "groups": [{"id": "team", "name": label, "members": ["plain/atlas"]}],
        "models": [{"id": "plain/atlas", "name": "Atlas", "provider": "plain"}],
    })
    return responses


@skipUnless(RUNTIME, "Node.js or Bun is required to validate stored graphs")
class StoreRoutingSnapshotTest(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.data = self.root / "share" / "magpie" / "routing-map"
        self.file = self.data / "routing-snapshot.json"

    def store(self, action, origin=None, token=TOKEN, data=None, period=None):
        args = [RUNTIME] if action == "refresh" else [period] if action == "range" else []
        return subprocess.run([*COMMAND, action, str(data or self.data), *args], env=store_env(origin, token),
                              capture_output=True, timeout=10)

    def outcome(self, result, status, output=b""):
        self.assertEqual(result.stderr, b"")
        self.assertEqual(result.returncode, status)
        if output is not None:
            self.assertEqual(result.stdout, output)
        return result.stdout

    def test_refresh_projects_private_envelope_and_clear_is_idempotent(self):
        self.outcome(self.store("read", token=None), 5)
        self.outcome(self.store("clear", token=None), 0)
        self.outcome(self.store("refresh"), 2)
        self.assertFalse(self.data.exists())

        raw_secret = "raw-gateway-key-marker"
        provider_marker = "masked-provider-token-marker"
        responses = topology(f"Team {TOKEN}")
        responses[ADMIN + "routing-groups"][1]["groups"][0]["note"] = f"note {raw_secret} / {provider_marker}"
        responses[ADMIN + "gateway-keys"][1]["keys"][0]["secret"] = raw_secret
        responses[ADMIN + "providers"] = (200, {"providers": [
            {"id": "plain", "name": "Provider", "keyList": [{"id": "raw-fingerprint", "masked": provider_marker}]},
        ]})
        responses["/"] = (200, {"name": "magpie", "version": f"1.0 + {TOKEN} fixture@example.org"})
        responses[USAGE + "today"][1]["request"] = {"content": "raw-request-body-marker"}
        responses[ADMIN + "providers"][1]["rawResponse"] = {"data": "raw-upstream-marker"}
        with gateway(responses) as (origin, requests):
            data = self.outcome(self.store("refresh", origin), 0, output=None)
        parsed = json.loads(data)
        self.assertEqual(parsed["schemaVersion"], 1)
        self.assertEqual(parsed["source"]["kind"], "magpie")
        self.assertEqual(parsed["status"], "ok")
        self.assertTrue(parsed["snapshot"]["groups"][0]["name"].startswith("Team "))
        self.assertEqual(parsed["snapshot"]["groups"][0]["id"], "group/team")
        self.assertEqual(parsed["snapshot"]["groups"][0]["members"][0]["model"], "plain/atlas")
        self.assertEqual(parsed["snapshot"]["keys"][0]["groups"], ["group/team"])
        for marker in (TOKEN, raw_secret, provider_marker, "raw-fingerprint", "bootstrap-identity",
                       "fixture@example.org", "raw-request-body-marker", "raw-upstream-marker"):
            self.assertNotIn(marker.encode(), data)
        self.assertTrue(all(method == "GET" for method, _, _ in requests))
        self.assertEqual(self.file.read_bytes(), data)
        for directory in (self.data, self.data.parent, self.data.parent.parent):
            self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(self.file.stat().st_mode), 0o600)
        self.outcome(self.store("read", token=None), 0, output=data)
        self.outcome(self.store("clear", token=None), 0)
        self.outcome(self.store("clear", token=None), 0)
        self.outcome(self.store("read", token=None), 5)

    def test_custom_range_is_read_only_and_requires_the_requested_period(self):
        responses = topology("Current")
        period = "2026-11-13..2026-11-13"
        usage_path = USAGE + period
        responses[usage_path] = (200, {
            "period": period,
            "since": "2026-11-13T00:00:00+01:00",
            "callerKeys": [{"id": "bootstrap-identity", "callerKeyId": "bootstrap-identity",
                            "calls": 3, "input": 40, "output": 10}],
            "models": [],
        })
        with gateway(responses) as (origin, requests):
            stored = self.outcome(self.store("refresh", origin), 0, output=None)
            requests.clear()
            result = self.outcome(self.store("range", origin, period=period), 0, output=None)
            usage = json.loads(result)["snapshot"]["usage"]
            self.assertEqual(list(usage), [period])
            self.assertEqual(list(usage[period]["keys"].values()), [{"calls": 3, "tokens": 50}])
            self.assertNotIn(b"bootstrap-identity", result)
            self.assertEqual([path for _, path, _ in requests if path.startswith(USAGE)], [usage_path])
            self.assertTrue(all(method == "GET" and auth == f"Bearer {TOKEN}" for method, _, auth in requests))
            self.assertEqual(self.file.read_bytes(), stored)

            responses[usage_path][1]["period"] = "30d"
            self.outcome(self.store("range", origin, period=period), 8)
            self.assertEqual(self.file.read_bytes(), stored)
            requests.clear()
            for invalid in ("2026-11-13..2026-11-12", "2026-02-30..2026-03-01"):
                self.outcome(self.store("range", origin, period=invalid), 7)
            self.assertEqual(requests, [])

    def test_collection_errors_preserve_the_saved_snapshot(self):
        responses = topology("Previous")
        with gateway(responses) as (origin, _):
            previous = self.outcome(self.store("refresh", origin), 0, output=None)
        cases = (
            (3, (403, {"error": "private-upstream-detail"})),
            (4, (503, {"error": "private-upstream-detail"})),
            (4, (200, {"groups": {}, "models": []})),
            (4, (200, {"groups": [{"id": TOKEN}], "models": []})),
            (4, (200, {"groups": [{"id": "team", "levels": "high"}], "models": []})),
        )
        for status, response in cases:
            with self.subTest(status=status, response=response):
                responses[ADMIN + "routing-groups"] = response
                with gateway(responses) as (origin, _):
                    self.outcome(self.store("refresh", origin), status)
                self.outcome(self.store("read"), 0, previous)
        self.outcome(self.store("refresh", token=None), 2)
        self.outcome(self.store("read"), 0, previous)

    def test_rejects_nonprivate_paths_and_invalid_files(self):
        self.outcome(self.store("read", data=ROOT), 4)
        self.outcome(self.store("clear", data=Path("relative")), 4)
        package_alias = self.root / "package-alias"
        package_alias.symlink_to(ROOT, target_is_directory=True)
        self.outcome(self.store("read", data=package_alias / "snapshot-data"), 4)
        outside = self.root / "kept"
        outside.write_text("private-file-sentinel", encoding="utf-8")
        outside.chmod(0o600)
        self.data.mkdir(mode=0o700, parents=True)
        alias = self.root / "dir-symlink"
        alias.symlink_to(self.data, target_is_directory=True)
        self.outcome(self.store("read", data=alias), 4)
        self.outcome(self.store("clear", data=alias), 4)
        self.data.chmod(0o755)
        self.outcome(self.store("read"), 4)
        self.outcome(self.store("clear"), 4)
        self.data.chmod(0o700)
        self.file.symlink_to(outside)
        self.outcome(self.store("read"), 4)
        self.outcome(self.store("clear"), 4)
        with gateway(empty_gateway()) as (origin, requests):
            self.outcome(self.store("refresh", origin), 4)
        self.assertEqual(requests, [])
        self.assertEqual(outside.read_text(encoding="utf-8"), "private-file-sentinel")
        self.file.unlink()
        os.link(outside, self.file)
        self.outcome(self.store("clear"), 4)
        self.assertEqual(self.file.read_bytes(), outside.read_bytes())
        self.file.unlink()
        os.mkfifo(self.file, 0o600)
        self.outcome(self.store("read"), 4)
        self.outcome(self.store("clear"), 4)
        self.file.unlink()
        self.file.write_text('{"schemaVersion":1,"source":{"kind":"demo"}}', encoding="utf-8")
        self.file.chmod(0o644)
        self.outcome(self.store("clear"), 4)
        self.file.chmod(0o600)
        self.outcome(self.store("read"), 4)
        with self.file.open("wb") as stream:
            stream.truncate(32 * 1024 * 1024 + 1)
        self.outcome(self.store("read"), 4)

    def test_interrupted_writer_keeps_old_data_and_releases_the_lock(self):
        hook = """
import os, pathlib, runpy, signal, sys
marker, script = sys.argv[1:3]
sys.argv = sys.argv[2:]
sys.path.insert(0, str(pathlib.Path(script).parent))
sync = os.fsync
def stop_before_replace(fd):
    sync(fd)
    pathlib.Path(marker).touch()
    os.kill(os.getpid(), signal.SIGSTOP)
os.fsync = stop_before_replace
runpy.run_path(script, run_name='__main__')
"""
        with gateway(topology("Previous")) as (origin, _):
            previous = self.outcome(self.store("refresh", origin), 0, output=None)
        with gateway(topology("Replacement")) as (origin, _):
            marker = self.root / "ready-to-replace"
            with subprocess.Popen([sys.executable, "-B", "-c", hook, str(marker), SCRIPT, "refresh", str(self.data), RUNTIME],
                                  env=store_env(origin, TOKEN), stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
                try:
                    deadline = monotonic() + 10
                    while not marker.exists() and child.poll() is None and monotonic() < deadline:
                        sleep(0.01)
                    self.assertTrue(marker.exists())
                    self.outcome(self.store("read"), 0, previous)
                    self.outcome(self.store("refresh", origin), 6)
                    self.outcome(self.store("clear"), 6)
                finally:
                    child.kill()
                    stdout, stderr = child.communicate(timeout=10)
            self.assertEqual(child.returncode, -signal.SIGKILL)
            self.assertEqual((stdout, stderr), (b"", b""))
            self.outcome(self.store("read"), 0, previous)
            new = self.outcome(self.store("refresh", origin), 0, output=None)
        self.assertEqual(json.loads(new)["snapshot"]["groups"][0]["name"], "Replacement")
        self.outcome(self.store("read"), 0, new)
