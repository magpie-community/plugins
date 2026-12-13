import json
import os
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
import sys
from threading import Thread
from unittest import TestCase


ROOT = Path(__file__).resolve().parents[1]
COMMAND = [sys.executable, str(ROOT / "generator" / "collect_routing_map.py")]
KEY_ENV = "MAGPIE_ROUTING_MAP_ADMIN_KEY"
TOKEN = "synthetic-admin-secret"
ADMIN = "/v1/magpie/admin/"
QUOTAS = "/v1/magpie/quotas?kept=1&holds=0"
USAGE = "/v1/magpie/usage?period="
SINCE = "2026-11-21T00:00:00+01:00"
EMPTY_USAGE = {"callerKeys": [], "models": [], "since": SINCE}


@contextmanager
def gateway(responses):
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            requests.append((self.command, self.path, self.headers.get("Authorization")))
            status, payload = responses.get(self.path, (404, {}))
            self.send_response(status)
            if 300 <= status < 400:
                self.send_header("Location", payload)
                self.end_headers()
            else:
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(payload).encode())

        def log_message(self, *_args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", requests
        finally:
            server.shutdown()
            worker.join()


def run(*arguments, token=TOKEN, env=None):
    environment = os.environ.copy()
    environment.pop(KEY_ENV, None)
    if token is not None:
        environment[KEY_ENV] = token
    environment.update(env or {})
    return subprocess.run([*COMMAND, *arguments], text=True, capture_output=True, timeout=10, env=environment)


def empty_gateway(admin_key=True):
    return {
        ADMIN + "routing-groups": (200, {"groups": [], "models": [], "clock": {"offset": 0}}),
        ADMIN + "gateway-keys": (200, {"accountGroups": [], "keys": [
            {"id": "bootstrap-identity", "name": "Collector", "masked": "masked-bootstrap"},
        ] if admin_key else []}),
        ADMIN + "providers": (200, {"providers": []}),
        "/": (200, {"name": "magpie", "version": "0.1.6199"}),
        QUOTAS: (200, {"object": "list", "data": []}),
        **{USAGE + period: (200, EMPTY_USAGE) for period in ("today", "7d", "30d")},
    }


class CollectRoutingMapTest(TestCase):
    def result(self, process, code, state):
        self.assertEqual(process.returncode, code, process.stderr)
        self.assertEqual(process.stderr, "")
        result = json.loads(process.stdout)
        self.assertEqual(result["schemaVersion"], 1)
        self.assertEqual(result["status"], state)
        self.assertEqual(result["capabilities"]["topology"]["status"], state)
        return result

    def test_projects_topology_and_separate_aggregate_usage(self):
        responses = empty_gateway()
        accounts = ["plain/private-fingerprint", "relay/north/private-remote-account"]
        responses[ADMIN + "routing-groups"] = (200, {
            "clock": {"zone": "Europe/Paris", "offset": 3600},
            "groups": [
                {"id": "team", "ref": "group/project", "name": "Project account@example.org",
                 "former": ["previous"], "keys": ["native-parent-id"], "routing": "order",
                 "members": ["plain/atlas#private-fingerprint", "plain/atlas#another-key-id", "group/auto-atlas"],
                 "off": ["plain/atlas#another-key-id"], "weights": {"plain/atlas#private-fingerprint": 3},
                 "rules": [{"pause": True, "use": "plain/atlas#private-fingerprint",
                            "where": [{"field": "header", "op": "eq", "value": "matcher-secret"}]}],
                 "memberInfo": [
                     {"id": "plain/atlas#private-fingerprint", "of": "plain/atlas", "provider": "plain",
                      "account": accounts[0]},
                     {"id": "plain/atlas#another-key-id", "of": "plain/atlas", "provider": "plain"},
                     {"id": "group/auto-atlas", "group": True},
                 ]},
                {"id": "auto-atlas", "ref": "auto/atlas", "name": "Atlas", "auto": True,
                 "members": ["plain/atlas", "other/atlas"],
                 "memberInfo": [
                     {"id": "plain/atlas", "of": "plain/atlas", "provider": "plain"},
                     {"id": "other/atlas", "of": "other/atlas", "provider": "other"},
                 ]},
                {"id": "stale-holder", "ref": "group/stale-holder", "keys": ["removed-key-id"], "members": []},
            ],
            "models": [
                {"id": "plain/atlas", "name": "Atlas", "provider": "plain", "providerName": "Plain"},
                {"id": "other/atlas", "name": "Atlas", "provider": "other"},
                {"id": "relay/north/chat", "name": "Chat", "provider": "relay"},
            ],
        })
        responses[ADMIN + "gateway-keys"] = (200, {
            "keys": [
                {"id": "native-parent-id", "name": "Sponsor", "masked": "masked-parent-secret",
                 "expires": "2099-01-01T00:00:00Z", "maxConcurrency": 3, "mcp": ["-"],
                 "models": ["group/previous", "plain/*"], "accounts": ["@private-account-group-id"],
                 "limit": {"period": "account", "account": accounts[0], "accountWindow": "Weekly", "usedPct": 60}},
                {"id": "native-child-id", "issuer": "native-parent-id", "name": "Editor account@example.org",
                 "secret": "body-secret", "maxConcurrency": 5,
                 "models": ["group/project", "plain/atlas", "other/atlas", "relay/north/chat", "plain/off-catalogue"],
                 "accounts": ["plain/private-fingerprint", "relay/north/!another-key-id"]},
                {"id": "native-auto-id", "name": "Discover", "models": ["plain/atlas", "other/atlas"]},
                {"id": "native-excluded-id", "name": "Disjoint", "issuer": "native-parent-id",
                 "models": ["plain/atlas"], "accounts": ["plain/another-key-id"]},
                {"id": "native-missing-issuer-id", "name": "Missing issuer", "issuer": "removed-key-id"},
                {"id": "native-missing-scope-id", "name": "Missing account group",
                 "accounts": ["@removed-account-group-id"]},
            ],
            "accountGroups": [{"id": "private-account-group-id", "name": "Team account@example.org",
                               "accounts": accounts}],
        })
        responses[ADMIN + "providers"] = (200, {"providers": [
            {"id": "plain", "name": "Plain", "billingKind": "plan", "keyList": [
                {"id": "private-fingerprint", "on": True, "masked": "masked-provider-secret",
                 "rest": {"key": "another-key-id"}}],
             "headers": {"Authorization": "provider-header-secret"},
             "models": [{"id": "atlas", "output": 100}, {"id": "off-catalogue", "output": 50}]},
            {"id": "other", "name": "The Other Provider", "billingKind": "payg"},
            {"id": "relay", "billingKind": "mixed"},
            {"id": "idle", "name": "No Models Configured", "ready": False},
        ]})
        responses[QUOTAS] = (200, {"data": [
            {"provider": "plain", "user": "account@example.org", "windows": [{"name": "7 days", "used": 36}]},
        ]})
        responses[USAGE + "today"] = (200, {
            "since": SINCE, "path": "/private/request-ledger",
            "callerKeys": [{"id": "native-child-id", "callerKeyId": "native-child-id",
                            "calls": 2, "input": 44, "output": 6}],
            "models": [
                {"id": "plain/atlas @ https://private-host.invalid", "provider": "plain",
                 "model": "atlas", "calls": 1, "input": 20, "output": 4, "providerKeyId": "private-fingerprint"},
                {"id": "plain/auto → atlas", "provider": "plain", "model": "atlas",
                 "calls": 1, "input": 24, "output": 2},
            ],
        })

        with gateway(responses) as (url, requests):
            process = run("--gateway-url", url)
        data = self.result(process, 0, "ok")
        snap = data["snapshot"]
        self.assertEqual(data["source"]["version"], "0.1.6199")
        self.assertEqual(data["source"]["timezone"], "Europe/Paris")
        self.assertEqual(data["source"]["collectedAt"], snap["captured"])
        self.assertEqual(data["capabilities"]["quotas"]["status"], "available")
        self.assertEqual(data["capabilities"]["groupUsage"]["status"], "unsupported")
        self.assertEqual(set(requests), {("GET", path, f"Bearer {TOKEN}") for path in responses})
        self.assertEqual(len(requests), len(responses))
        for secret in (TOKEN, "body-secret", "masked-parent-secret", "masked-provider-secret",
                       "native-parent-id", "native-auto-id", "native-child-id", "provider-header-secret",
                       "account@example.org", "private-fingerprint", "private-remote-account", "another-key-id",
                       "removed-key-id", "removed-account-group-id", "private-account-group-id", "matcher-secret",
                       "private-host.invalid", "private/request-ledger"):
            self.assertNotIn(secret, process.stdout)

        keys = {row["names"][0].partition(" 〔")[0]: row for row in snap["keys"]}
        editor = keys["Editor"]
        [editor_ref] = editor["refs"]
        self.assertEqual(editor["groups"], ["group/project"])
        self.assertEqual(set(editor["models"]), {"plain/atlas", "plain/off-catalogue", "relay/north/chat"})
        self.assertEqual(keys["Discover"]["groups"], ["auto/atlas"])
        self.assertEqual(keys["Disjoint"]["models"], [])
        self.assertEqual(keys["Missing issuer"]["models"], [])
        self.assertEqual(keys["Missing account group"]["models"], [])
        self.assertEqual(snap["keyDetails"][keys["Missing issuer"]["refs"][0]]["state"], "issuer-disabled")
        self.assertEqual(snap["keyDetails"][editor_ref]["maxConcurrency"], 3)
        self.assertTrue(snap["keyDetails"][editor_ref]["mcpDisabled"])
        self.assertEqual(snap["keyDetails"][editor_ref]["expires"], "2099-01-01T00:00:00+00:00")
        holder = snap["details"]["key"][editor_ref]["issuer"]
        self.assertEqual(holder["ref"], keys["Sponsor"]["refs"][0])
        self.assertEqual(holder["budgets"][0]["limit"], {"accountWindow": "Weekly", "period": "account", "usedPct": 60})

        project = snap["details"]["group"]["group/project"]
        first, other, nested = project["members"]
        self.assertEqual(first["ref"], "plain/atlas")
        self.assertEqual(first["weight"], 3)
        self.assertTrue(other["disabled"])
        self.assertNotEqual(first["target"], other["target"])
        self.assertEqual(nested["target"], "group/auto-atlas")
        self.assertEqual(nested["ref"], "auto/atlas")
        self.assertEqual(snap["details"]["group"]["auto/atlas"]["id"], "auto-atlas")
        self.assertEqual(snap["providers"]["idle"], "No Models Configured")
        self.assertEqual(snap["details"]["model"]["plain/off-catalogue"]["output"], 50)
        self.assertEqual(snap["details"]["provider"]["plain"]["quota"][0]["windows"][0]["used"], 36)

        self.assertEqual(snap["usage"]["today"], {
            "since": SINCE, "keys": {editor_ref: {"calls": 2, "tokens": 50}},
            "models": {"plain/atlas": {"calls": 2, "tokens": 50}},
        })

    def test_optional_reads_degrade_independently(self):
        responses = empty_gateway()
        responses[QUOTAS] = (403, {"error": "quota-private-response"})
        responses[USAGE + "today"] = (200, {
            **EMPTY_USAGE, "callerKeys": [{"id": "bad", "callerKeyId": ["unhashable"]}],
        })
        responses[USAGE + "30d"] = (503, {"error": "usage-private-response"})
        with gateway(responses) as (url, _):
            process = run("--gateway-url", url)
        data = self.result(process, 0, "empty")
        self.assertEqual(data["capabilities"]["quotas"]["status"], "unauthorized")
        self.assertEqual(data["capabilities"]["usage"], {
            "status": "partial", "periods": {"today": "unavailable", "7d": "empty", "30d": "unavailable"},
        })
        self.assertEqual(list(data["snapshot"]["usage"]), ["7d"])
        self.assertNotIn("private-response", process.stdout)

    def test_empty_topology_is_distinct_from_required_read_failures(self):
        with gateway(empty_gateway()) as (url, _):
            result = self.result(run("--gateway-url", url), 0, "empty")
        self.assertEqual(result["snapshot"]["groups"], [])
        self.assertEqual(result["snapshot"]["keys"][0]["names"], ["Collector"])
        self.assertIsNone(result["source"]["timezone"])
        self.assertEqual(result["capabilities"]["quotas"]["status"], "empty")

        for http_status, payload, state, exit_code in (
            (401, {"error": "server-detail"}, "unauthorized", 3),
            (403, {"error": "server-detail"}, "unauthorized", 3),
            (503, {"error": "server-detail"}, "unavailable", 4),
            (200, {"groups": {}, "models": []}, "unavailable", 4),
            (200, {"groups": [], "models": []}, "empty", 0),
        ):
            with self.subTest(http_status=http_status, payload=payload):
                responses = empty_gateway()
                responses[ADMIN + "routing-groups"] = (http_status, payload)
                with gateway(responses) as (url, _):
                    process = run("--gateway-url", url)
                result = self.result(process, exit_code, state)
                if exit_code:
                    self.assertIsNone(result["snapshot"])
                    self.assertNotIn("server-detail", process.stdout)

    def test_ignores_proxies_and_refuses_redirects(self):
        with gateway(empty_gateway()) as (url, requests):
            self.result(run("--gateway-url", url, env={
                "HTTP_PROXY": "http://127.0.0.1:1", "http_proxy": "http://127.0.0.1:1",
                "NO_PROXY": "", "no_proxy": "",
            }), 0, "empty")
            self.assertTrue(requests)
        with gateway(empty_gateway()) as (other, other_requests):
            responses = {ADMIN + "routing-groups": (302, other + "/")}
            with gateway(responses) as (url, requests):
                result = self.result(run("--gateway-url", url), 4, "unavailable")
                self.assertIsNone(result["snapshot"])
            self.assertEqual(requests, [("GET", ADMIN + "routing-groups", f"Bearer {TOKEN}")])
            self.assertEqual(other_requests, [])

    def test_unconfigured_and_offline_demo(self):
        with gateway(empty_gateway()) as (url, requests):
            self.result(run(), 2, "unconfigured")
            self.result(run("--gateway-url", url, token=None), 2, "unconfigured")
            self.result(run("--gateway-url", url, token="invalid\nkey"), 2, "unconfigured")
            self.result(run("--gateway-url", url + "/web"), 2, "unconfigured")
            self.result(run("--gateway-url", "http://example.org:8080"), 2, "unconfigured")
            self.result(run("--gateway-url", url.replace("://", "://user:password@")), 2, "unconfigured")
            first = run("--demo")
            second = run("--demo", token=None)
            self.assertEqual(first.stdout, second.stdout)
            self.assertEqual(requests, [])
        result = self.result(first, 0, "ok")
        self.assertEqual(result["source"]["kind"], "demo")
        packaged = (ROOT / "page" / "demo-data.js").read_text(encoding="utf-8")
        packaged = packaged.split("const routingMapDemo = ", 1)[1].split(";\nconst routingMapLabels =", 1)[0]
        self.assertEqual(result["snapshot"], json.loads(packaged))
