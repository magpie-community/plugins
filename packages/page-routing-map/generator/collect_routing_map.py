"""Collect a routing-map snapshot from an explicit Magpie gateway or the offline demo."""

import sys

if __name__ == "__main__":
    sys.dont_write_bytecode = True

import argparse
from datetime import datetime, timezone
from http.client import HTTPException
import ipaddress
import json
import os
import re
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from build_demo import demo_snapshot
from routing_map_details import display_name, group_references, project_snapshot
from routing_provider_status import timestamp


ADMIN = "/v1/magpie/admin/"
QUOTAS = "/v1/magpie/quotas?kept=1&holds=0"
USAGE = "/v1/magpie/usage?period="
PERIODS = ("today", "7d", "30d")
KEY_ENV = "MAGPIE_ROUTING_MAP_ADMIN_KEY"
TIMEOUT = 5
MAX_RESPONSE = 32 * 1024 * 1024
EXIT_CODES = {"ok": 0, "empty": 0, "unconfigured": 2, "unauthorized": 3, "unavailable": 4}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class ReadFailed(Exception):
    pass


def gateway_origin(value):
    if not value or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in value):
        return None
    try:
        url = urlsplit(value)
        host, port = url.hostname, url.port
    except ValueError:
        return None
    if (url.scheme not in ("http", "https") or not host or port == 0
            or url.username is not None or url.path not in ("", "/")
            or any(char in value for char in ("?", "#", "\\", "%"))):
        return None
    if url.scheme == "http" and host != "localhost":
        try:
            if not ipaddress.ip_address(host).is_loopback:
                return None
        except ValueError:
            return None
    bracketed_host = f"[{host}]" if ":" in host else host
    return f"{url.scheme}://{bracketed_host}" + (f":{port}" if port is not None else "")


def valid_admin_key(key):
    return bool(key) and all(33 <= ord(char) <= 126 for char in key)


def json_object(opener, origin, path, key):
    request = Request(origin + path, method="GET",
                      headers={"Accept": "application/json", "Authorization": f"Bearer {key}"})
    try:
        with opener.open(request, timeout=TIMEOUT) as response:
            data = response.read(MAX_RESPONSE + 1)
            if len(data) > MAX_RESPONSE:
                raise ReadFailed("unavailable")
            payload = json.loads(data)
    except HTTPError as error:
        error.close()
        raise ReadFailed("unauthorized" if error.code in (401, 403) else "unavailable") from None
    except (OSError, HTTPException, ValueError, RecursionError):
        raise ReadFailed("unavailable") from None
    if not isinstance(payload, dict) or "error" in payload:
        raise ReadFailed("unavailable")
    return payload


def rows(data, field, *text_fields, nullable=False):
    value = data.get(field)
    if value is None and nullable:
        return []
    if not isinstance(value, list) or any(
        not isinstance(row, dict) or any(not isinstance(row.get(name), str) or not row[name]
                                         for name in text_fields)
        for row in value
    ):
        raise ValueError
    return value


def text_array(row, field):
    value = row.get(field)
    if value is None:
        return []
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise ValueError
    return value


def project_group(raw, refs, group_aliases):
    group = dict(raw)
    members = text_array(group, "members")
    member_info = rows(group, "memberInfo", "id", nullable=True)
    info = {row["id"]: row for row in member_info}
    targets = dict.fromkeys([*members, *(row["id"] for row in member_info), *text_array(group, "off")])
    rules = rows(group, "rules", nullable=True)
    for rule in rules:
        use = rule.get("use")
        if use:
            targets[use] = None
        targets.update(dict.fromkeys(text_array(rule, "more")))
    if picked := group.get("picked"):
        targets[picked] = None
    weights = group.get("weights") or {}
    if isinstance(weights, dict):
        targets.update(dict.fromkeys(weights))
    names = {
        target: f"{target.partition('#')[0]}#{index}" if "#" in target else target
        for index, target in enumerate(targets, start=1)
    }

    def project_rule(rule):
        out = {**rule, "more": [names[target] for target in text_array(rule, "more")]}
        if use := rule.get("use"):
            out["use"] = names[use]
        for field in ("folders", "exceptFolders"):
            if rule.get(field):
                out[field] = ["〔目录〕"]
        if rule.get("where"):
            out["where"] = [
                {field: match[field] for field in ("field", "op") if field in match}
                for match in rows(rule, "where")
            ]
        return out

    group["keyRestricted"] = bool(text_array(group, "keys"))
    group["keys"] = [refs[key_id] for key_id in text_array(group, "keys") if key_id in refs]
    group["members"] = [names[target] for target in members]
    group["memberInfo"] = []
    for target in dict.fromkeys([*members, *info]):
        member = info.get(target, {})
        model, _, account = target.partition("#")
        model = member.get("of") or model
        group["memberInfo"].append({
            **member, "id": names[target], "of": group_aliases.get(model.casefold(), model),
            "_accountPin": member.get("account") or account or None,
        })
    group["off"] = [names[target] for target in text_array(group, "off")]
    if picked:
        group["picked"] = names[picked]
    if isinstance(weights, dict):
        group["weights"] = {names[target]: weight for target, weight in weights.items()}
    group["rules"] = [project_rule(rule) for rule in rules]
    text_array(group, "accounts")
    return group


def topology(api, key_data, provider_data):
    groups = rows(api, "groups", "id")
    refs_by_group = dict(group_references(group) for group in groups)
    group_aliases = {alias.casefold(): ref for ref, aliases in refs_by_group.items() for alias in aliases}
    rows(api, "models", "id", "provider")
    raw_keys = rows(key_data, "keys", "id", "name")
    account_groups = rows(key_data, "accountGroups", "id")
    providers = rows(provider_data, "providers", "id")
    refs = {row["id"]: str(index) for index, row in enumerate(raw_keys, start=1)}
    keys = []
    for row in raw_keys:
        text_array(row, "models")
        text_array(row, "accounts")
        key = {field: value for field, value in row.items() if field not in ("secret", "masked", "issuer")}
        key.update(id=refs[row["id"]], hasCredential=bool(row.get("secret") or row.get("masked")))
        if row.get("issuer"):
            key["issuer"] = refs.get(row["issuer"], "missing")
        keys.append(key)
    for account in account_groups:
        text_array(account, "accounts")
    for provider in providers:
        rows(provider, "models", "id", nullable=True)
        rows(provider, "keyList", nullable=True)
    clock = api.get("clock")
    if clock is not None and (not isinstance(clock, dict)
                              or clock.get("zone") is not None and not isinstance(clock["zone"], str)):
        raise ValueError
    return ({**api, "groups": [project_group(group, refs, group_aliases) for group in groups]},
            {"keys": keys, "accountGroups": account_groups}, providers, refs)


def quota_data(payload):
    data = rows(payload, "data", "provider")
    for quota in data:
        rows(quota, "windows", nullable=True)
        rows(quota, "balanceSplit", nullable=True)
    return data


def usage_bucket(payload, key_refs, model_refs):
    since = payload.get("since")
    if timestamp(since) is None:
        raise ValueError
    bucket = {"since": since, "keys": {}, "models": {}}
    for field, source, ref_for in (
        ("keys", "callerKeys", lambda row: key_refs.get(row.get("callerKeyId"))),
        ("models", "models", lambda row: f"{row.get('provider', '')}/{row.get('model', '')}"),
    ):
        for row in rows(payload, source, "id"):
            ref = ref_for(row)
            if not ref or (field == "models" and ref not in model_refs):
                continue
            calls, input_tokens, output_tokens = (row.get(name) for name in ("calls", "input", "output"))
            if any(type(value) is not int or value < 0 for value in (calls, input_tokens, output_tokens)):
                raise ValueError
            totals = bucket[field].setdefault(ref, {"calls": 0, "tokens": 0})
            totals["calls"] += calls
            totals["tokens"] += input_tokens + output_tokens
    return bucket


def scrub_labels(value):
    if isinstance(value, dict):
        return {display_name(key): scrub_labels(item) for key, item in value.items()}
    if isinstance(value, list):
        return [scrub_labels(item) for item in value]
    return display_name(value)


def credential_pattern(key, key_data, providers):
    values = {key}
    for row in [*key_data["keys"], *(row for provider in providers for row in provider.get("keyList") or [])]:
        if isinstance(secret := row.get("secret"), str) and secret:
            values.add(secret)
        if isinstance(masked := row.get("masked"), str) and masked.strip("…•*"):
            values.add(masked)
    ordered = sorted(values, key=lambda value: (-len(value), value))
    return re.compile("|".join(map(re.escape, ordered)))


def contains_credential(value, credentials):
    if isinstance(value, dict):
        return any(credentials.search(key) or contains_credential(item, credentials) for key, item in value.items())
    if isinstance(value, list):
        return any(contains_credential(item, credentials) for item in value)
    return isinstance(value, str) and credentials.search(value) is not None


def redact_credentials(snapshot, credentials):
    def scrub(text):
        return credentials.sub("〔隐去〕", text) if isinstance(text, str) else text

    for group in snapshot["groups"]:
        for field in ("name", "note"):
            group[field] = scrub(group[field])
    for key in snapshot["keys"]:
        key["names"] = [scrub(name) for name in key["names"]]
    for detail in snapshot["details"]["key"].values():
        if issuer := detail.get("issuer"):
            issuer["name"] = scrub(issuer["name"])
    for model in snapshot["models"].values():
        model["name"] = scrub(model["name"])
    snapshot["providers"] = {ref: scrub(name) for ref, name in snapshot["providers"].items()}


def envelope(status, kind, snapshot=None, *, version=None, quotas="not-collected",
             usage="not-collected", periods=None, group_usage="unsupported"):
    return {
        "schemaVersion": 1,
        "status": status,
        "source": {
            "kind": kind, "version": version,
            "timezone": snapshot["usageZone"] if snapshot else None,
            "collectedAt": snapshot["captured"] if snapshot else None,
        },
        "capabilities": {
            "topology": {"status": status},
            "quotas": {"status": quotas},
            "usage": {"status": usage, "periods": periods or {period: "not-collected" for period in PERIODS}},
            "groupUsage": {"status": group_usage},
        },
        "snapshot": snapshot,
    }


def collect(origin, key, requested_periods=PERIODS):
    if not origin or not valid_admin_key(key):
        return envelope("unconfigured", "magpie")

    opener = build_opener(ProxyHandler({}), NoRedirect())

    def read(path):
        return json_object(opener, origin, path, key)

    try:
        raw_topology = read(ADMIN + "routing-groups")
        raw_keys = read(ADMIN + "gateway-keys")
        api, key_data, providers, key_ids = topology(raw_topology, raw_keys, read(ADMIN + "providers"))
        credentials = credential_pattern(key, raw_keys, providers)
        snapshot = project_snapshot(api, key_data, providers, [], datetime.now(timezone.utc))
    except ReadFailed as error:
        return envelope(str(error), "magpie")
    except (AttributeError, KeyError, TypeError, ValueError, RecursionError):
        return envelope("unavailable", "magpie")

    version = None
    try:
        info = read("/")
        if info.get("name") == "magpie" and isinstance(info.get("version"), str):
            version = display_name(credentials.sub("〔隐去〕", info["version"]))
    except ReadFailed:
        pass

    try:
        quotas = quota_data(read(QUOTAS))
        snapshot = project_snapshot(api, key_data, providers, quotas, timestamp(snapshot["captured"])) if quotas else snapshot
        quotas_status = "available" if quotas else "empty"
    except ReadFailed as error:
        quotas_status = str(error)
    except (AttributeError, KeyError, TypeError, ValueError, RecursionError):
        quotas_status = "unavailable"

    key_refs = {key_id: f"key/{ref}" for key_id, ref in key_ids.items()
                if f"key/{ref}" in snapshot["keyDetails"]}
    model_refs = snapshot["details"]["model"].keys()
    periods = {}
    snapshot["usage"] = {}
    for period in requested_periods:
        try:
            payload = read(USAGE + period)
            if period not in PERIODS and payload.get("period") != period:
                periods[period] = "unsupported"
                continue
            bucket = usage_bucket(payload, key_refs, model_refs)
        except ReadFailed as error:
            periods[period] = str(error)
        except (AttributeError, TypeError, ValueError):
            periods[period] = "unavailable"
        else:
            periods[period] = "available" if bucket["keys"] or bucket["models"] else "empty"
            snapshot["usage"][period] = bucket

    outcomes = set(periods.values())
    if len(outcomes) == 1:
        usage_status = next(iter(outcomes))
    else:
        usage_status = "partial" if outcomes.intersection({"available", "empty"}) else "unavailable"
        if outcomes <= {"available", "empty"}:
            usage_status = "available"
    status = "ok" if api["groups"] or api["models"] or providers else "empty"
    redact_credentials(snapshot, credentials)
    snapshot = scrub_labels(snapshot)
    if contains_credential(snapshot, credentials) or contains_credential(version, credentials):
        return envelope("unavailable", "magpie")
    return envelope(status, "magpie", snapshot, version=version, quotas=quotas_status,
                    usage=usage_status, periods=periods)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--gateway-url", help=f"Magpie gateway origin; read the admin key from {KEY_ENV}")
    source.add_argument("--demo", action="store_true", help="Collect the bundled example without network access")
    args = parser.parse_args()
    if args.demo:
        snapshot = demo_snapshot()
        result = envelope("ok", "demo", snapshot, quotas="available", usage="partial",
                          periods={period: "available" if period in snapshot["usage"] else "not-collected"
                                   for period in PERIODS}, group_usage="available")
    else:
        result = collect(gateway_origin(args.gateway_url), os.environ.get(KEY_ENV))
    print(json.dumps(result, sort_keys=True, indent=2))
    return EXIT_CODES[result["status"]]


if __name__ == "__main__":
    sys.exit(main())
