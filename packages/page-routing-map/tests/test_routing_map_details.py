from datetime import datetime, timezone
from unittest import TestCase

from render_routing_map import key_lifecycle
from routing_map_details import add_activity, budget_rows, group_details, key_scope, next_pause, quota_rows


class RoutingMapDetailsTest(TestCase):
    def test_auto_group_uses_its_native_id_for_navigation(self):
        api = {"groups": [{"id": "auto-my-model", "ref": "auto/my-model"}]}
        details = group_details(api, datetime(2026, 12, 11, tzinfo=timezone.utc))
        self.assertEqual(details["auto/my-model"]["id"], "auto-my-model")

    def test_issued_key_uses_issuer_expiry_and_account_scope(self):
        parent = {"id": "parent", "masked": "hidden", "expires": "2027-01-01T00:00:00Z",
                  "models": ["kimi/*"], "accounts": ["@restricted"]}
        child = {"id": "child", "issuer": "parent", "expires": "2027-02-01T00:00:00Z"}
        keys = {key["id"]: key for key in (parent, child)}
        state, expiry = key_lifecycle(child, keys, datetime(2026, 12, 15, tzinfo=timezone.utc))
        self.assertEqual((state, expiry.isoformat()), ("active", "2027-01-01T00:00:00+00:00"))
        snapshot = {
            "keys": [{"names": ["child"], "refs": ["key/child"], "models": [], "accounts": []}],
            "models": {ref: {"published": True} for ref in ("kimi/coding", "deepseek/flash")},
            "keyDetails": {"key/child": {}},
        }
        account_groups = {"restricted": {"accounts": ["kimi/test@example.org"]}}
        key_scope(snapshot, [], keys, account_groups)
        self.assertEqual(snapshot["keys"][0]["models"], ["kimi/coding"])
        self.assertEqual(snapshot["keys"][0]["providers"], ["kimi"])
        self.assertTrue(snapshot["keyDetails"]["key/child"]["noWhitelist"])
        self.assertNotIn("test@example.org", str(snapshot))

    def test_pure_calendar_pause_and_conditional_pause(self):
        captured = datetime(2026, 12, 11, 12, tzinfo=timezone.utc)
        rule = {"pause": True, "time": {"from": "16:00", "to": "17:00", "days": ["fri"]}}
        self.assertEqual(next_pause(rule, "Asia/Shanghai", captured), "2026-12-18T16:00:00+08:00")
        self.assertIsNone(next_pause({**rule, "agents": ["codex"]}, "Asia/Shanghai", captured))

    def test_quota_preserves_window_reset_and_credit_expiry_separately(self):
        readout = quota_rows([{
            "provider": "example", "user": "account@example.org", "balance": "$2",
            "balanceSplit": [{"text": "$2", "expires": "2027-01-01T00:00:00Z"}],
            "windows": [{"name": "7d", "used": 100, "resetsAt": "2026-12-14T00:00:00Z"}],
        }], "example")[0]
        self.assertEqual(readout["balanceParts"][0]["expires"], "2027-01-01T00:00:00Z")
        self.assertEqual(readout["windows"][0]["resetsAt"], "2026-12-14T00:00:00Z")
        self.assertNotIn("user", readout)

    def test_activity_excludes_handed_on_attempts_and_failed_success(self):
        active = {kind: {} for kind in ("key", "group", "provider", "model")}
        row = {"caller_key_id": "caller", "provider": "example", "model": "foo", "handed_on": "false"}
        first, last = (datetime(2026, 12, day, tzinfo=timezone.utc) for day in (2, 3))
        add_activity(active, {**row, "handed_on": "true", "status": "429"}, "group/bar", first)
        self.assertFalse(active["provider"])
        add_activity(active, {**row, "status": "200"}, "group/bar", first)
        add_activity(active, {**row, "status": "500", "error": "true"}, "group/bar", last)
        self.assertEqual(active["model"]["example/foo"], {"first": first, "success": first, "last": last})

    def test_key_budget_uses_native_window_names(self):
        [budget] = budget_rows({"limit": {"period": "days", "days": 7, "tokens": 100},
                                "used": {"tokens": 15, "start": "2026-12-11T00:00:00Z", "reset": "2026-12-18T00:00:00Z"}})
        self.assertEqual(budget["used"]["reset"], "2026-12-18T00:00:00Z")
