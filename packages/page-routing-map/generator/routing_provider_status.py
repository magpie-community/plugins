"""Summarize Magpie's Provider and quota snapshots without exporting credentials."""

from datetime import datetime
import re


AUTH_ERROR = re.compile(r"\b401\b|\b(?:invalid|expired|revoked) (?:api )?key\b|\b(?:api )?key (?:has )?(?:expired|revoked)\b", re.I)
WINDOW_NAMES = {"5 hours": "5 小时", "7 days": "7 天", "Month": "月度"}


def timestamp(value):
    if not isinstance(value, str):
        return None
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return result if result.tzinfo is not None else None


def is_future_or_unspecified(value, now):
    end = timestamp(value)
    return end is None or end > now


def status(state, label, until=None):
    return {"state": state, "label": label, "until": until}


def held_accounts(keys, now):
    return [rest for key in keys if (rest := key.get("rest")) and is_future_or_unspecified(rest.get("until"), now)]


def blocks_quota(window):
    used = window.get("used")
    remaining = window.get("remaining")
    return (type(used) in (int, float) and used >= 100) or (
        type(remaining) in (int, float) and remaining <= 0
    )


def quota_status(provider, quotas, now):
    accounts = provider.get("keyList") or []
    enabled = [key for key in accounts if key.get("on") is not False]
    if provider.get("off") or (accounts and not enabled):
        return status("paused", "已停用")

    rests = held_accounts(enabled, now)
    all_held = bool(enabled) and len(rests) == len(enabled)
    auth_errors = [q["error"] for q in quotas if AUTH_ERROR.search(str(q.get("error", "")))]
    refused = bool(quotas) and len(auth_errors) == len(quotas) and len(enabled) <= 1
    if refused or (all_held and all(r.get("why") == "auth" for r in rests)):
        expired = any(re.search(r"\bexpired\b", str(message), re.I) for message in auth_errors)
        return status("invalid", "Key 已过期" if expired else "凭据失效")
    if provider.get("ready") is False:
        return status("invalid", "未就绪")
    if all_held and all(r.get("why") == "suspended" for r in rests):
        return status("paused", "上游暂停")

    windows = [
        window for quota in quotas if not quota.get("error") for window in quota.get("windows") or []
        if is_future_or_unspecified(window.get("resetsAt"), now)
        and any(type(window.get(field)) in (int, float) for field in ("used", "remaining"))
    ]
    blocked = [w for w in windows if blocks_quota(w)]
    if blocked:
        window = max(blocked, key=lambda w: timestamp(w.get("resetsAt")) or now)
        name = WINDOW_NAMES.get(window.get("name"))
        label = "部分额度窗口已满" if len(enabled) > 1 else f"{name + '额度' if name else '额度'}已满"
        return status("quota", label, window.get("resetsAt") if len(enabled) <= 1 else None)

    limited = [r for r in rests if r.get("why") in ("credit", "quota") and not r.get("rate")]
    if limited:
        entire = len(limited) == len(enabled)
        credit = all(r.get("why") == "credit" for r in limited)
        label = ("" if entire else "部分账户") + ("余额耗尽" if credit else "额度已满")
        return status("quota", label)
    if windows and not any(q.get("error") for q in quotas):
        return status("valid", "额度未满")
    return status("valid", "额度未报告")


def provider_statuses(providers, quotas, now):
    quota_by_provider = {}
    for quota in quotas:
        quota_by_provider.setdefault(quota.get("provider"), []).append(quota)
    return {
        provider["id"]: quota_status(provider, quota_by_provider.get(provider["id"], []), now)
        for provider in providers
    }
