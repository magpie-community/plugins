import unittest
from datetime import datetime, timezone

from routing_provider_status import quota_status


NOW = datetime(2026, 12, 11, 8, tzinfo=timezone.utc)
PROVIDER = {"ready": True, "keyList": [{"on": True}]}


class ProviderStatusTest(unittest.TestCase):
    def test_expired_key_is_invalid_while_full_quota_stays_valid(self):
        expired = [{"error": "401 Unauthorized: This API key has expired"}]
        quota = [{"windows": [{"name": "7 days", "used": 100, "resetsAt": "2026-12-14T15:26:55Z"}]}]
        self.assertEqual(quota_status(PROVIDER, expired, NOW)["state"], "invalid")
        self.assertEqual(quota_status(PROVIDER, quota, NOW)["state"], "quota")

    def test_past_quota_window_does_not_mark_provider_full(self):
        quota = [{"windows": [
            {"name": "5 hours", "used": 100, "resetsAt": "2026-12-11T05:26:55Z"},
            {"name": "7 days", "used": 20, "resetsAt": "2026-12-14T15:26:55Z"},
        ]}]
        self.assertEqual(quota_status(PROVIDER, quota, NOW)["label"], "额度未满")

    def test_disabling_catalog_fetch_does_not_pause_provider(self):
        self.assertEqual(quota_status(PROVIDER | {"listOff": True}, [], NOW)["state"], "valid")
        self.assertEqual(quota_status(PROVIDER | {"off": True}, [], NOW)["state"], "paused")
        self.assertEqual(quota_status({"keyList": [{"on": False}]}, [], NOW)["state"], "paused")

    def test_credit_hold_is_a_quota_state_even_with_http_403(self):
        rest = {"why": "credit", "status": 403, "until": "2026-12-11T09:28:42Z"}
        provider = PROVIDER | {"keyList": [{"on": True, "rest": rest}]}
        self.assertEqual(quota_status(provider, [], NOW)["label"], "余额耗尽")
        self.assertEqual(quota_status(provider, [], NOW)["state"], "quota")

    def test_failed_check_or_one_invalid_account_does_not_hide_provider(self):
        expired = [{"error": "401 Unauthorized: This API key has expired"}]
        accounts = PROVIDER | {"keyList": [{"on": True}, {"on": True}]}
        self.assertEqual(quota_status(accounts, expired, NOW)["state"], "valid")
        self.assertEqual(quota_status(PROVIDER, [{"error": "502 Proxy error"}], NOW)["state"], "valid")


if __name__ == "__main__":
    unittest.main()
