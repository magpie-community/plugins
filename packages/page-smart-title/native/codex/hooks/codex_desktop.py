"""Update the running Desktop's title store through its bundled app-tools bridge."""

import json
import os
import shutil
import subprocess
from pathlib import Path


class DesktopTitleError(RuntimeError):
    pass


def available():
    return bool(os.environ.get("CODEX_APP_TOOLS_PIPE_PATH", "").strip())


def set_title(thread_id, title, turn_id=None):
    node = os.environ.get("CODEX_MCP_NODE_PATH") or shutil.which("node")
    if not node:
        raise DesktopTitleError("Desktop title bridge cannot find Node.js")
    kwargs = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
    try:
        result = subprocess.run(
            [node, str(Path(__file__).with_name("desktop_title.mjs"))],
            input=json.dumps({"threadId": thread_id, "title": title, "turnId": turn_id}, ensure_ascii=False),
            capture_output=True, text=True, encoding="utf-8", timeout=10, **kwargs,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise DesktopTitleError("Desktop title bridge failed: %s" % exc) from exc
    try:
        reply = json.loads(result.stdout)
    except (ValueError, TypeError) as exc:
        raise DesktopTitleError("Desktop title bridge returned an invalid response") from exc
    if result.returncode != 0 or not isinstance(reply, dict) or reply.get("ok") is not True:
        detail = reply.get("error", "title was not confirmed") if isinstance(reply, dict) else "invalid response"
        raise DesktopTitleError("Desktop title bridge: %s" % str(detail)[:300])
    return "desktop"
