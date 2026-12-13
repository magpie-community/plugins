"""Project Magpie topology records into the routing map schema."""

from fnmatch import fnmatchcase

from routing_provider_status import timestamp


WEEKDAYS = dict(zip(("mon", "tue", "wed", "thu", "fri", "sat", "sun"), "一二三四五六日"))


def account_rules(selectors):
    labels = []
    for selector in selectors:
        if selector == "all":
            continue
        provider, slash, account = selector.rpartition("/")
        if selector.startswith(("@", "!@")) or not slash:
            labels.append("设有账户组规则")
        elif account.startswith("!"):
            labels.append(f"排除指定 {provider} 账户")
        else:
            labels.append(f"仅放行指定 {provider} 账户")
    return list(dict.fromkeys(labels))


def allowed_providers(selectors):
    providers = set()
    for selector in selectors:
        provider, slash, account = selector.rpartition("/")
        if not slash or provider.startswith(("@", "!")) or "*" in provider:
            return []
        if not account.startswith("!"):
            providers.add(provider)
    return sorted(providers)


def pause_schedules(rules):
    schedules = {}
    for rule in rules:
        timing = rule.get("time") or {}
        if not (rule.get("pause") and timing.get("from") and timing.get("to")):
            continue
        schedules.setdefault(rule.get("use"), []).append(time_window(timing))
    return schedules


def time_window(timing):
    days = timing.get("days") or []
    label = "周一至周五" if days == ["mon", "tue", "wed", "thu", "fri"] else (
        "、".join(f"周{WEEKDAYS.get(day, day)}" for day in days) or "每天"
    )
    return f"{label} {timing['from']}–{timing['to']} {timing.get('zone', '')}".strip()


def describe_rule(rule):
    models = [target for target in [rule.get("use"), *(rule.get("more") or [])] if target]
    action = ("暂停 " if rule.get("pause") else "优先 ") + " → ".join(models)
    if rule.get("useEffort"):
        action += f"（推理 {rule['useEffort']}）"
    conditions = []
    if (timing := rule.get("time")) and timing.get("from") and timing.get("to"):
        conditions.append(time_window(timing))
    if rule.get("tokens"):
        conditions.append(f"至少 {rule['tokens']} tokens")
    if rule.get("images"):
        conditions.append("含图片")
    if rule.get("effort"):
        conditions.append(f"请求推理档位 {rule['effort']}")
    if rule.get("intent"):
        conditions.append(f"意图为 {rule['intent']}")
    if rule.get("compact"):
        conditions.append("压缩会话")
    for field, label in (("agents", "客户端"), ("folders", "目录"), ("exceptFolders", "排除目录")):
        if rule.get(field):
            conditions.append(label + " " + "、".join(rule[field]))
    for test in rule.get("where") or []:
        conditions.append(" ".join(str(test[field]) for field in ("field", "op", "value") if field in test))
    return {"action": action, "conditions": " · ".join(filter(None, conditions))}


def model_card(item, label, provider):
    return {
        "provider": provider, "name": label, "context": item.get("context"),
        "efforts": item.get("efforts") or [], "images": item.get("images") is True,
        "free": item.get("free") is True, "billing": item.get("billing"),
    }


def key_lifecycle(key, issuers, now):
    expiry = timestamp(key.get("expires"))
    if expiry and expiry.year == 1:  # Go's zero time denotes no expiry.
        expiry = None
    if key.get("off"):
        return "disabled", expiry
    if expiry and expiry <= now:
        return "expired", expiry
    if issuer_id := key.get("issuer"):
        issuer = issuers.get(issuer_id)
        issuer_expiry = timestamp(issuer.get("expires")) if issuer else None
        if issuer_expiry and issuer_expiry.year != 1:
            expiry = min(expiry, issuer_expiry) if expiry else issuer_expiry
        if not issuer or issuer.get("off") or not issuer.get("hasCredential", bool(issuer.get("secret") or issuer.get("masked"))):
            return "issuer-disabled", expiry
        if expiry and expiry <= now:
            return "expired", expiry
    return "active", expiry


def routing_data(api, keys, settings, now):
    groups = []
    models = {}
    providers = {}
    for item in api["models"]:
        provider = item.get("provider")
        if provider:
            providers[provider] = item.get("providerName") or provider
            models[item["id"]] = model_card(item, item.get("name") or item["id"], provider)
    published = set(models)

    for group in api["groups"]:
        ref = group.get("ref") or f"group/{group['id']}"
        rules = group.get("rules") or []
        schedules = pause_schedules(rules)
        entries = {item["id"]: item for item in group.get("memberInfo") or []}
        members = []
        for target in group.get("members") or []:
            info = entries.get(target, {})
            model = info.get("of") or target
            provider = info.get("provider")
            if provider:
                providers.setdefault(provider, info.get("name") or provider)
                card = models.setdefault(model, model_card(info, info.get("model") or model, provider))
                card["billing"] = card["billing"] or info.get("billing")
                card["free"] = card["free"] or info.get("free") is True
            members.append({
                "target": target, "model": model, "effort": info.get("effort"),
                "paused": schedules.get(target, []),
            })
        groups.append({
            "id": ref, "name": group.get("name") or group["id"], "routing": group.get("routing"),
            "affinity": group.get("affinity"), "levels": group.get("levels") or [],
            "firstToken": group.get("firstToken"), "members": members, "note": group.get("note"),
            "ruleCount": len(rules), "rules": [describe_rule(rule) for rule in rules],
            "disabled": bool(group.get("disabled")), "former": group.get("former") or [],
        })

    group_ids = [group["id"] for group in groups]
    key_views = {}
    key_details = {}
    issuers = {key["id"]: key for key in keys if key.get("id")}
    for key in keys:
        if key.get("readOnly") or key.get("browser") or key.get("access") == "read-only":
            continue
        state, expiry = key_lifecycle(key, issuers, now)
        grants = tuple(dict.fromkeys(key.get("models") or ()))
        selectors = key.get("accounts") or []
        accounts = account_rules(selectors)
        common = (frozenset(grants), frozenset(selectors))
        view = key_views.setdefault(common, {
            "names": [], "accounts": accounts, "providers": allowed_providers(selectors), "groups": [], "models": [],
        })
        view["names"].append(key["name"])
        key_ref = "key/" + key["id"]
        view.setdefault("refs", []).append(key_ref)
        key_details[key_ref] = {
            "maxConcurrency": key.get("maxConcurrency"), "mcpDisabled": key.get("mcp") == ["-"],
            "allModels": not grants or "all" in grants,
            "state": state, "expires": expiry.isoformat() if expiry else None,
        }
        if not grants or "all" in grants:
            view["groups"] = group_ids
            view["models"] = sorted(published)
            continue
        for grant in grants:
            options = group_ids if grant.startswith("group/") else sorted(published)
            field = "groups" if grant.startswith("group/") else "models"
            matches = [target for target in options if target == grant or ("*" in grant and fnmatchcase(target, grant))]
            view[field] = list(dict.fromkeys(view[field] + (matches or [grant])))

    for model, record in models.items():
        record["published"] = model in published
    return {
        "captured": now.isoformat(timespec="seconds"),
        "keys": sorted(key_views.values(), key=lambda view: -len(view["names"])),
        "groups": groups, "models": models, "providers": providers,
        "vision": settings.get("vision"), "keyDetails": key_details,
    }
