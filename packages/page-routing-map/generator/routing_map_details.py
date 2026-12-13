"""Build the routing details from an explicit subset of Magpie Web's data."""

from datetime import date, datetime, time, timedelta
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from render_routing_map import routing_data
from routing_provider_status import provider_statuses, timestamp


EMAIL = re.compile(r"[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}")
MATCH_FIELDS = ("tokens", "images", "effort", "agents", "intent", "compact", "folders", "exceptFolders", "where")
PRICE_FIELDS = ("input", "output", "cache_read", "cache_write", "cache_write_1h")
DENY_ALL_ACCOUNTS = object()


def pick(row, *fields):
    return {field: row[field] for field in fields if field in row and row[field] is not None}


def display_name(value):
    return EMAIL.sub("〔账户〕", value) if isinstance(value, str) else value


def scope_labels(selectors, account_groups):
    labels = []
    for selector in selectors:
        group_id = selector.lstrip("!")
        if group_id.startswith("@"):
            group = account_groups.get(group_id[1:].casefold(), {})
            label = "排除账户组" if selector.startswith("!") else "账户组"
            labels.append(f"{label} {display_name(group['name'])}" if group.get("name") else label)
            continue
        provider, slash, ref = selector.rpartition("/")
        if slash:
            labels.append(f"{provider} · " + ("排除指定账户" if ref.startswith("!") else "仅放行指定账户"))
    return list(dict.fromkeys(labels))


def account_scope(selectors, groups):
    included, excluded = {}, {}
    for selector in selectors:
        negate_group = selector.startswith("!@")
        group_id = selector.removeprefix("!") if negate_group else selector
        entries = [selector]
        if group_id.startswith("@"):
            group = groups.get(group_id[1:].casefold())
            if group is None or (not negate_group and not group.get("accounts")):
                return DENY_ALL_ACCOUNTS
            entries = group.get("accounts") or []
        for entry in entries:
            provider, _, account = entry.casefold().rpartition("/")
            if not provider or not account:
                continue
            bucket = excluded if negate_group or account.startswith("!") else included
            bucket.setdefault(provider, set()).add(account.removeprefix("!"))
    return included, excluded


def held_models(patterns, scope):
    if scope is DENY_ALL_ACCOUNTS or patterns == ["-"]:
        return ["-"]
    models = list(patterns)
    for provider in scope[0]:
        if not any(pattern.casefold() == "all" or pattern.casefold().startswith((provider + "/", "re:"))
                   or "*" in pattern.rpartition("/")[0] for pattern in patterns):
            models.append(provider + "/*")
    return models


def accounts_admit(scopes, model, provider=None, pin=None):
    if DENY_ALL_ACCOUNTS in scopes:
        return False
    pieces = model.casefold().split("/")
    prefixes = {"/".join(pieces[:index]) for index in range(1, len(pieces))}
    if provider:
        prefixes.add(provider.casefold())
    for prefix in prefixes:
        includes = [included[prefix] for included, _ in scopes if prefix in included]
        excludes = {item for _, excluded in scopes for item in excluded.get(prefix, ())}
        if pin and prefix == (provider or pieces[0]).casefold():
            includes.append({pin.rsplit("/", 1)[-1].casefold()})
        if includes and not set.intersection(*includes) - excludes:
            return False
    return True


def admits(patterns, value):
    if not value:
        return False
    for pattern in patterns:
        if pattern[:3].casefold() == "re:":
            try:
                expression = re.compile(pattern[3:].strip(), re.IGNORECASE)
                if pattern[3:].strip() and not value.casefold().startswith("group/") and (
                    expression.search(value) or expression.search(value.partition("/")[2])
                ):
                    return True
            except re.error:
                continue
        else:
            glob = ".*".join(re.escape(part) for part in pattern.split("*"))
            if pattern.casefold() == "all" or re.fullmatch(glob, value, re.IGNORECASE | re.DOTALL):
                return True
    return not patterns


def group_references(group):
    primary = group.get("ref") or f"group/{group['id']}"
    return primary, {primary, f"group/{group['id']}", *(f"group/{old}" for old in group.get("former") or [])}


def key_scope(snapshot, raw_groups, keys, account_groups):
    groups = {row.get("ref") or f"group/{row['id']}": row for row in raw_groups}
    group_aliases = dict(group_references(group) for group in raw_groups)
    aliases_to_group = {alias.casefold(): ref for ref, aliases in group_aliases.items() for alias in aliases}
    available = {ref.casefold(): ref for ref, model in snapshot["models"].items() if model["published"]}

    def group_members(ref, seen):
        group = groups[ref]
        scope = account_scope(group.get("accounts") or [], {})
        info = {member["id"]: member for member in group.get("memberInfo") or []}
        for target in group.get("members") or []:
            member = info.get(target, {})
            model = member.get("of") or target
            nested = aliases_to_group.get(model.casefold())
            if nested:
                if nested not in seen:
                    for nested_member, scopes in group_members(nested, seen | {nested}):
                        yield nested_member, [scope, *scopes]
            else:
                yield (model, member.get("provider") or model.partition("/")[0], member.get("_accountPin")), [scope]

    members_by_group = {ref: list(group_members(ref, {ref})) for ref in groups}
    views = []
    for current in snapshot["keys"]:
        for index, ref in enumerate(current["refs"]):
            key = keys[ref.removeprefix("key/")]
            parent = keys.get(key.get("issuer"))
            if parent and (parent.get("readOnly") or parent.get("browser") or parent.get("access") == "read-only"):
                continue

            policies = [
                (item.get("models") or [], account_scope(item.get("accounts") or [], account_groups))
                for item in (key, parent) if item
            ]
            if key.get("issuer") and not parent:
                policies.append((["-"], DENY_ALL_ACCOUNTS))
            scopes = [scope for _, scope in policies]
            grants = [held_models(patterns, scope) for patterns, scope in policies]
            explicit = (
                model for patterns, _ in policies for model in patterns
                if "/" in model and "*" not in model and model.casefold() not in aliases_to_group
                and not model.casefold().startswith(("re:", "group/", "auto/"))
            )
            candidates = dict.fromkeys([*available.values(), *(available.get(model.casefold(), model) for model in explicit)])
            models = [model for model in candidates if all(admits(patterns, model) for patterns in grants)
                      and accounts_admit(scopes, model)]
            selected_providers = {snapshot["models"].get(model, {}).get("provider") or model.partition("/")[0]
                                  for model in models}
            group_refs = []
            for group_ref, group in groups.items():
                holders = group.get("keys") or []
                if (holders or group.get("keyRestricted")) and not {key["id"], key.get("issuer")}.intersection(holders):
                    continue
                members = members_by_group[group_ref]
                allowed = [(model, provider) for (model, provider, pin), group_scopes in members
                           if accounts_admit([*scopes, *group_scopes], model, provider, pin)]
                if members and not allowed:
                    continue
                aliases = group_aliases[group_ref]
                model_inferred = group_ref.startswith("auto/") or all(not patterns for patterns, _ in policies)
                named = all(any(admits(patterns, alias) for alias in aliases) for patterns in grants)
                inferred = model_inferred and allowed and len(allowed) == len(members) and all(
                    admits(patterns, model) for patterns in grants for model, _ in allowed
                )
                if DENY_ALL_ACCOUNTS not in scopes and (named or inferred):
                    group_refs.append(group_ref)
                    selected_providers.update(provider for _, provider in allowed)

            has_account_rules = any(scope is DENY_ALL_ACCOUNTS or any(scope) for scope in scopes)
            views.append({
                "names": [current["names"][index]], "refs": [ref], "accounts": current["accounts"],
                "providers": sorted(selected_providers) if has_account_rules else [], "groups": group_refs, "models": models,
            })
            detail = snapshot["keyDetails"][ref]
            detail["noWhitelist"] = not policies[0][0]
            detail["allModels"] = all(not patterns or "all" in patterns for patterns in grants)
            if parent:
                caps = [value for item in (key, parent) if (value := item.get("maxConcurrency"))]
                detail["maxConcurrency"] = min(caps) if caps else None
                detail["mcpDisabled"] = detail.get("mcpDisabled", False) or parent.get("mcp") == ["-"]
    snapshot["keys"] = views


def budget_rows(key):
    configured = [entry for entry in [key.get("limit"), *(key.get("moreLimits") or [])] if isinstance(entry, dict)]
    readings = key.get("usedAll") or ([key["used"]] if key.get("used") else [])
    return [{
        "limit": pick(limit, "period", "tokens", "cost", "since", "hours", "days", "models", "accountWindow", "usedPct"),
        "used": pick((readings[index] or {}) if index < len(readings) else {}, "tokens", "cost", "reset", "start"),
    } for index, limit in enumerate(configured)]


def key_details(keys, account_groups):
    result = {}
    for key in keys.values():
        parent = keys.get(key.get("issuer"))
        result["key/" + key["id"]] = {
            **pick(key, "expires", "maxConcurrency", "readOnly", "browser", "issues", "quotas", "routing", "mcp"),
            "models": key.get("models") or [],
            "accounts": scope_labels(key.get("accounts") or [], account_groups),
            "aliases": key.get("aliases") or {},
            "budgets": budget_rows(key),
            "issuer": {
                "ref": "key/" + parent["id"], "name": display_name(parent.get("name")),
                "models": parent.get("models") or [],
                "accounts": scope_labels(parent.get("accounts") or [], account_groups),
                "budgets": budget_rows(parent),
                **pick(parent, "expires", "off", "maxConcurrency", "mcp"),
            } if parent else None,
        }
    return result


def next_pause(rule, zone, now):
    timing = rule.get("time")
    if not rule.get("pause") or not timing or not (timing.get("zone") or zone) or any(
        rule.get(field) for field in MATCH_FIELDS
    ):
        return None
    try:
        timezone = ZoneInfo(timing.get("zone") or zone)
        start = time.fromisoformat(timing["from"])
    except (KeyError, ValueError, ZoneInfoNotFoundError):
        return None
    local_now = now.astimezone(timezone)
    days = timing.get("days") or []
    for offset in range(8):
        day = date.fromordinal(local_now.date().toordinal() + offset)
        if days and ("mon", "tue", "wed", "thu", "fri", "sat", "sun")[day.weekday()] not in days:
            continue
        beginning = datetime.combine(day, start, timezone)
        if beginning > local_now:
            return beginning.isoformat()
    return None


def group_details(api, captured):
    result = {}
    for group in api["groups"]:
        ref = group.get("ref") or f"group/{group['id']}"
        members = {item["id"]: item for item in group.get("memberInfo") or []}
        disabled = set(group.get("off") or [])
        weights = group.get("weights") or {}
        result[ref] = {
            **pick(group, "id", "disabled", "ready", "routedAt", "template", "hidden", "offers", "firstToken",
                   "patience", "sink", "noSink", "picked"),
            "patterns": [pattern["pattern"] for pattern in group.get("patterns") or []],
            "defaults": pick(api.get("defaults") or {}, "firstToken", "patience", "sink"),
            "zone": (api.get("clock") or {}).get("zone"),
            "members": [
                {"target": ref, "ref": members.get(ref, {}).get("of") or ref,
                 "weight": weights.get(ref) if isinstance(weights, dict) else None,
                 "disabled": ref in disabled, **pick(members.get(ref, {}), "ready", "effort", "providerOff")}
                for ref in group.get("members") or []
            ],
            "nextPauses": [
                {"target": rule["use"], "at": upcoming} for rule in group.get("rules") or []
                if rule.get("use") and (upcoming := next_pause(rule, (api.get("clock") or {}).get("zone"), captured))
            ],
        }
    return result


def quota_rows(quotas, provider_id):
    return [
        {
            **pick(quota, "kind", "plan", "until", "renew", "readAt", "asOf", "readDeferred", "lastServedAt", "balance"),
            "balanceParts": [pick(part, "label", "text", "expires") for part in quota.get("balanceSplit") or [] if not part.get("error")],
            "hasError": bool(quota.get("error") or quota.get("readError")),
            "windows": [pick(window, "name", "used", "remaining", "resetsAt", "runsOutAt", "unlimited", "display",
                             "runsOut", "unit", "pool", "lane", "text", "balance") for window in quota.get("windows") or []],
        }
        for quota in quotas if quota.get("provider") == provider_id
    ]


def providers_and_models(providers, quotas, api, snapshot, retired):
    provider_details = {}
    model_details = {}
    known_models = {row["id"]: row for row in api["models"]}
    targets = set(snapshot["models"]) | {ref for key in snapshot["keys"] for ref in key["models"]}
    for provider in providers:
        pid = provider["id"]
        provider_details[pid] = {
            **pick(provider, "off", "ready", "fetched", "billing", "billingKind", "routing", "affinity",
                   "maxConcurrency", "noModels", "unlisted", "fallback"),
            "accounts": [
                {**pick(account, "on", "active", "paused", "weight", "usageCap"),
                 "rest": pick(account.get("rest") or {}, "why", "until", "rate", "model")}
                for account in provider.get("keyList") or []
            ],
            "quota": quota_rows(quotas, pid),
        }
        for model in provider.get("models") or []:
            ref = f"{pid}/{model['id']}"
            if ref not in targets:
                continue
            facts = pick(model, "vendor", "context", "output", "images", "imageSet", "ownImages", "inputs",
                         "efforts", "kept", "given", "on", "disabled", "free", "zero", "same", "merge", "listed")
            for source in ("price", "list"):
                if isinstance(model.get(source), dict):
                    facts[source] = pick(model[source], *PRICE_FIELDS)
            model_details[ref] = facts
    for ref in targets:
        record = snapshot["models"].get(ref, {})
        facts = model_details.setdefault(ref, {})
        catalogue = known_models.get(ref, {})
        facts.setdefault("billingSignal", "subscription" if facts.get("free") or catalogue.get("free") else
                         "zero" if facts.get("zero") or catalogue.get("zero") else "routing" if record.get("free") else None)
        facts["catalogued"] = bool(record.get("published"))
        if catalogue.get("imagesUnknown") and not facts.get("imageSet"):
            facts["imagesUnknown"] = True
        record["billingSignal"] = facts["billingSignal"]
        if seen := timestamp(retired.get(ref)):
            if timestamp(snapshot["captured"]) - timedelta(days=7) <= seen:
                facts["retiredObservedAt"] = seen.isoformat()
    return provider_details, model_details


def enrich(snapshot, api, keys_data, providers, quotas, retired):
    keys = {key["id"]: key for key in keys_data["keys"]}
    accounts = {group["id"].casefold(): group for group in keys_data.get("accountGroups") or []}
    key_scope(snapshot, api["groups"], keys, accounts)
    provider_details, models = providers_and_models(providers, quotas, api, snapshot, retired)
    snapshot["details"] = {
        "key": key_details(keys, accounts), "group": group_details(api, timestamp(snapshot["captured"])),
        "provider": provider_details, "model": models,
    }


def project_snapshot(api, keys_data, providers, quotas, captured, settings=None):
    snapshot = routing_data(api, keys_data["keys"], settings or {}, captured)
    enrich(snapshot, api, keys_data, providers, quotas, {})
    for provider in providers:
        snapshot["providers"].setdefault(provider["id"], provider.get("name") or provider["id"])
    snapshot["providerStatus"] = provider_statuses(providers, quotas, captured)
    snapshot["providerBilling"] = {row["id"]: row["billingKind"] for row in providers if row.get("billingKind")}
    snapshot["usageZone"] = (api.get("clock") or {}).get("zone") or None
    return snapshot


def add_activity(activity, row, group, at):
    if row["handed_on"] == "true":
        return
    provider = row.get("provider")
    model = row.get("model")
    key = row.get("caller_key_id")
    rejected = row.get("rejected") == "true"
    success = not rejected and row.get("error") != "true" and (row.get("status") or "").startswith("2")
    for kind, ref in (
        ("key", f"key/{key}" if key else None), ("group", group),
        ("provider", provider if not rejected else None), ("model", f"{provider}/{model}" if provider and model and not rejected else None),
    ):
        if ref:
            info = activity[kind].setdefault(ref, {})
            if "first" not in info or at < info["first"]:
                info["first"] = at
            if "last" not in info or at > info["last"]:
                info["last"] = at
            if success and ("success" not in info or at > info["success"]):
                info["success"] = at
