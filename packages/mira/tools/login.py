"""Sign in to mira.pro in a real browser and export the token JSON.

Opens https://mira.pro/signin in a Camoufox window (one pinned fingerprint and
one persistent profile per account), waits for the page to report a session,
then writes the same shape of token file the invite toolkit's export_tokens.py
produces:

    {email, exported_at, user_id, name, plan, email_verified,
     access_token, refresh_token, session_cookie, cookies,
     invite_bound, invite_code, onboard_credits, byo_credits, ok}

That file is what `node tools/import.mjs <token.json> <dataDir>` and the
plugin's own `importMany()` read.

    python tools/login.py                       # headed, default proxy
    python tools/login.py --email a@b.com
    python tools/login.py --headless 1 --timeout 300
    python tools/login.py --proxy ""            # no proxy

Exit codes: 0 exported, 3 timed out / window closed, 4 browser missing.
The last line of stdout is `RESULT {json}` with `ok`, `path`, `user_id`,
`email`, `plan` — that is what tools/login.mjs parses.
"""
from __future__ import annotations

import argparse
import base64
import contextlib
import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.parse import unquote, urlparse

CAMOUFOX_HOME = os.environ.get("CAMOUFOX_HOME", "")
DEFAULT_PROXY = os.environ.get("MIRA_LOGIN_PROXY", "")
SIGNIN_URL = os.environ.get("MIRA_SIGNIN_URL", "https://mira.pro/signin")
HOME = Path(os.environ.get("USERPROFILE") or Path.home())
OUT_DIR = HOME / ".mirasim" / "logins"
PROFILES = Path(os.environ.get("MIRA_PROFILES") or (HOME / ".mirasim" / "browser-profiles"))

USER_ID_RE = re.compile(r"^usr_[0-9a-f]{8,}$")


def log(msg: str) -> None:
    print(msg, flush=True)


def jwt_payload(value: str) -> dict | None:
    """Decode a JWT's payload without verifying it — only used to tell the
    access cookie from the refresh cookie."""
    if not value or value.count(".") != 2:
        return None
    body = value.split(".")[1]
    pad = "=" * (-len(body) % 4)
    try:
        raw = base64.urlsafe_b64decode(body + pad)
        data = json.loads(raw)
    except Exception:  # noqa: BLE001
        return None
    return data if isinstance(data, dict) else None


def pick_tokens(cookies: dict[str, str]) -> tuple[str, str]:
    """The two JWT cookies are the access and refresh tokens. The access one
    expires first, so sort by `exp`; anything that is not a JWT with a
    `usr_…` subject is not a token."""
    found: list[tuple[int, str]] = []
    for name, value in cookies.items():
        data = jwt_payload(value)
        if not data:
            continue
        sub = str(data.get("sub") or "")
        if not USER_ID_RE.match(sub):
            continue
        exp = data.get("exp")
        found.append((int(exp) if isinstance(exp, (int, float)) else 0, value))
    found.sort()
    if not found:
        return "", ""
    access = found[0][1]
    refresh = found[-1][1] if len(found) > 1 else ""
    return access, refresh


ME_JS = """async () => {
  try {
    const r = await fetch('/api/auth/me', {credentials: 'include'});
    const b = await r.text();
    return {s: r.status, b};
  } catch (e) { return {s: 0, b: String(e)}; }
}"""

REF_JS = """async () => {
  try {
    const r = await fetch('/api/invite/ref', {credentials: 'include'});
    const b = await r.text();
    return {s: r.status, b};
  } catch (e) { return {s: 0, b: String(e)}; }
}"""


def account_name(email: str | None) -> str:
    if not email:
        return "mira_login"
    local = email.split("@")[0].lower()
    safe = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in local)
    return f"mira_{safe}"[:48]


def harvest(ctx, page) -> dict:
    me_res = page.evaluate(ME_JS)
    me: dict = {}
    if me_res.get("s") == 200:
        try:
            me = json.loads(me_res["b"])
        except Exception:  # noqa: BLE001
            me = {}

    ref: dict = {}
    ref_res = page.evaluate(REF_JS)
    if ref_res.get("s") == 200:
        try:
            ref = json.loads(ref_res["b"])
        except Exception:  # noqa: BLE001
            ref = {}

    cookies = {c["name"]: c["value"] for c in ctx.cookies() if "mira.pro" in (c.get("domain") or "")}
    access, refresh = pick_tokens(cookies)
    invite = ref.get("invite") or {}

    rec = {
        "email": me.get("email") or None,
        "exported_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "status_me": me_res.get("s"),
        "user_id": me.get("id"),
        "name": me.get("name"),
        "plan": me.get("plan"),
        "email_verified": me.get("email_verified"),
        "access_token": access,
        "refresh_token": refresh,
        "session_cookie": cookies.get("msim_s"),
        "cookies": cookies,
        "invite_bound": bool(invite),
        "invite_code": invite.get("code"),
        "onboard_credits": invite.get("onboardCredits"),
        "byo_credits": invite.get("byoCredits"),
        "source": "browser-login",
    }
    rec["ok"] = bool(access or refresh)
    return rec


def _proxy_dict(url: str | None) -> dict | None:
    """'http://u:p@host:port' / 'socks5://host:port' -> Camoufox proxy dict."""
    if not url:
        return None
    raw = url if "://" in url else f"http://{url}"
    u = urlparse(raw)
    if not u.hostname or not u.port:
        raise ValueError(f"bad proxy url: {url}")
    out = {"server": f"{u.scheme or 'http'}://{u.hostname}:{u.port}"}
    if u.username:
        out["username"] = unquote(u.username)
    if u.password:
        out["password"] = unquote(u.password)
    return out


def _plain_profile(account: str, proxy: str | None, headless: bool):
    """Camoufox with one persistent profile per account, nothing else.

    A pinned identity per account (what a launcher of your own would do) is
    better — mira.pro then sees the same device every time — but a plain
    persistent profile already keeps the cookies and the user agent stable,
    which is all the sign-in needs.
    """
    from camoufox.sync_api import Camoufox  # noqa: PLC0415

    PROFILES.mkdir(parents=True, exist_ok=True)
    opts: dict = {
        "persistent_context": True,
        "user_data_dir": str(PROFILES / account),
        "headless": headless,
        "humanize": True,
        "no_viewport": True,
        "locale": ["en-US"],
    }
    px = _proxy_dict(proxy)
    if px:
        opts["proxy"] = px
    return Camoufox(**opts)


@contextlib.contextmanager
def open_profile(account: str, proxy: str | None = None, headless: bool = False):
    """Open the account's browser profile.

    `CAMOUFOX_HOME` wins when it holds a `browser.py` with `open_profile` —
    that is a launcher of your own, with a pinned fingerprint per account.
    Without it this falls back to plain Camoufox on the same profile dir.
    """
    if CAMOUFOX_HOME:
        sys.path.insert(0, CAMOUFOX_HOME)
        try:
            from browser import open_profile as local  # noqa: PLC0415
        except Exception:  # noqa: BLE001
            pass
        else:
            with local(account, proxy=proxy, headless=headless) as ctx:
                yield ctx
            return
    with _plain_profile(account, proxy, headless) as ctx:
        yield ctx


def run(email: str | None, proxy: str | None, headless: bool, timeout: float) -> tuple[dict, int]:
    acct = account_name(email)
    log(f"profile: {acct}  proxy: {proxy or '(direct)'}  headless: {headless}")
    log(f"opening {SIGNIN_URL}")

    with open_profile(acct, proxy=proxy or None, headless=headless) as ctx:
        page = ctx.new_page()
        try:
            page.goto(SIGNIN_URL, wait_until="domcontentloaded", timeout=90000)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"could not open the sign-in page: {exc}"}, 3

        deadline = time.time() + timeout
        status = 0
        last_note = time.time()
        while time.time() < deadline:
            time.sleep(2)
            try:
                if page.is_closed():
                    return {"ok": False, "error": "the window was closed before the sign-in finished"}, 3
                res = page.evaluate(ME_JS)
            except Exception as exc:  # noqa: BLE001
                text = str(exc)
                # The sign-in page navigates itself (a client-side redirect off
                # /signin, or the post-login bounce), and evaluating across that
                # navigation kills the execution context. Not a failure.
                if "Execution context was destroyed" in text or "navigat" in text.lower():
                    continue
                if "has been closed" in text or "Target closed" in text:
                    return {"ok": False, "error": "the window was closed before the sign-in finished"}, 3
                return {"ok": False, "error": f"the page went away: {text}"}, 3
            status = res.get("s") or 0
            if status == 200:
                break
            if time.time() - last_note > 30:
                last_note = time.time()
                left = int(deadline - time.time())
                log(f"waiting for the sign-in… ({left}s left, /api/auth/me -> {status})")
        else:
            return {"ok": False, "error": f"no session after {int(timeout)}s"}, 3

        rec = harvest(ctx, page)
        if not rec["ok"]:
            return {"ok": False, "error": "signed in, but the page holds no access or refresh token"}, 3

        OUT_DIR.mkdir(parents=True, exist_ok=True)
        stem = rec.get("user_id") or "last"
        path = OUT_DIR / f"{stem}.json"
        path.write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
        (OUT_DIR / "last.json").write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
        return {
            "ok": True,
            "path": str(path),
            "user_id": rec.get("user_id"),
            "email": rec.get("email"),
            "name": rec.get("name"),
            "plan": rec.get("plan"),
            "access_len": len(rec.get("access_token") or ""),
            "refresh_len": len(rec.get("refresh_token") or ""),
        }, 0


def main() -> int:
    ap = argparse.ArgumentParser(prog="login")
    ap.add_argument("--email", default=None, help="hint for the profile name; not sent anywhere")
    ap.add_argument("--proxy", default=DEFAULT_PROXY, help='proxy URL, "" for direct')
    ap.add_argument("--headless", type=int, default=0)
    ap.add_argument("--timeout", type=float, default=900.0)
    args = ap.parse_args()

    try:
        result, code = run(args.email, args.proxy, bool(args.headless), args.timeout)
    except KeyboardInterrupt:
        result, code = {"ok": False, "error": "cancelled"}, 130
    except Exception as exc:  # noqa: BLE001
        # A missing browser, a dead proxy, a profile locked by another run —
        # all of it has to reach login.mjs as one JSON line, not a traceback.
        result, code = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}, 4
    print("RESULT " + json.dumps(result, ensure_ascii=False), flush=True)
    return code


if __name__ == "__main__":
    raise SystemExit(main())
