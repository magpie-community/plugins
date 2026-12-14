#!/usr/bin/env python3
"""Install or unregister this Hook without replacing other Hook registrations."""

import argparse
import copy
import json
import os
import re
import shlex
import sys
import tempfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NAME = "codex-smart-title"
HOOK_FILES = (
    "on-stop.py", "codex_rpc.py", "codex_state.py", "title_runtime.py",
    "codex_desktop.py", "desktop_title.mjs", "local_title.mjs",
)
EVENT_TIMEOUTS = {"UserPromptSubmit": 2, "Stop": 15}


def read_object(path):
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object: %s" % path.name)
    return value


def atomic_write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix="." + path.name + "-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def owns_hook(hook, script_path):
    if hook.get("type") != "command" or hook.get("statusMessage") != NAME:
        return False
    expected = str(script_path).replace("\\", "/")
    commands = [hook.get("command", ""), hook.get("commandWindows", "")]
    for command in commands:
        if not isinstance(command, str):
            continue
        # PowerShell doubles embedded apostrophes in literal single-quoted paths.
        match = re.fullmatch(r"& '(?:[^']|'')+'(?: -3)? -B '((?:[^']|'')+)'", command)
        if match:
            path = match[1].replace("''", "'").replace("\\", "/")
            if os.path.normcase(path) == os.path.normcase(expected):
                return True
            continue
        try:
            arguments = shlex.split(command, posix=os.name != "nt")
        except ValueError:
            continue
        for argument in arguments:
            normalized = argument.strip('"').replace("\\", "/")
            if os.name == "nt":
                if normalized.casefold() == expected.casefold():
                    return True
            elif normalized == expected:
                return True
    return False


def merge_hooks(existing, install_root, uninstall=False):
    result = copy.deepcopy(existing)
    events = result.setdefault("hooks", {})
    if not isinstance(events, dict):
        raise ValueError("hooks must be a JSON object")
    script = install_root / "hooks" / "on-stop.py"
    # Codex runs commandWindows in PowerShell. A quoted path needs the call operator.
    windows_python = "& '" + sys.executable.replace("'", "''") + "'" if os.name == "nt" else "& 'py' -3"
    windows_command = windows_python + " -B '" + str(script).replace("'", "''") + "'"
    command = windows_command if os.name == "nt" else "python3 -B " + shlex.quote(str(script))
    for event, timeout in EVENT_TIMEOUTS.items():
        groups = events.get(event, [])
        if not isinstance(groups, list):
            raise ValueError("%s must contain a list of Hook groups" % event)
        retained = []
        for group in groups:
            if not isinstance(group, dict) or not isinstance(group.get("hooks"), list):
                raise ValueError("Invalid Hook group in %s" % event)
            if any(not isinstance(hook, dict) for hook in group["hooks"]):
                raise ValueError("Invalid Hook entry in %s" % event)
            remaining = [hook for hook in group["hooks"] if not owns_hook(hook, script)]
            if remaining:
                retained.append({**group, "hooks": remaining})
        if not uninstall:
            retained.append({"hooks": [{
                "type": "command", "command": command,
                "commandWindows": windows_command,
                "timeout": timeout, "statusMessage": NAME,
            }]})
        if retained:
            events[event] = retained
        elif event in events:
            del events[event]
    return result


def manage(codex_home, *, source_root=ROOT, install_root=None, dry_run=False, uninstall=False):
    codex_home = Path(codex_home).expanduser().resolve()
    source_root = Path(source_root).resolve()
    install_root = (Path(install_root).expanduser().resolve() if install_root is not None
                    else codex_home / "smart-title")
    hooks_path = codex_home / "hooks.json"
    original = hooks_path.read_bytes() if hooks_path.exists() else None
    existing = read_object(hooks_path) if original is not None else {}
    merged = merge_hooks(existing, install_root, uninstall)
    new_hooks = (json.dumps(merged, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    needs_update = merged != existing

    payloads = {}
    if not uninstall:
        for name in HOOK_FILES:
            payloads[install_root / "hooks" / name] = (source_root / "hooks" / name).read_bytes()
        policy = Path("magpie-smart-title") / "title-policy.mjs"
        payloads[install_root / policy] = (source_root.parent.parent / "title-policy.mjs").read_bytes()
        read_object(source_root / "config.example.json")
        config_path = install_root / "config.json"
        if config_path.exists():
            read_object(config_path)
        else:
            payloads[config_path] = (source_root / "config.example.json").read_bytes()

    summary = {
        "action": "uninstall" if uninstall else "install",
        "codex_home": str(codex_home), "install_root": str(install_root),
        "hooks_changed": needs_update, "dry_run": dry_run,
        "runtime_files": len(HOOK_FILES) + 1 if not uninstall else 0,
    }
    if dry_run:
        return summary

    # Abort rather than overwrite another program's intervening configuration edit.
    current = hooks_path.read_bytes() if hooks_path.exists() else None
    if current != original:
        raise ValueError("hooks.json changed while preparing; rerun the installer")
    if needs_update and original is not None:
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        atomic_write(install_root / "var" / "backups" / ("hooks-" + stamp + ".json"), original)
    for path, content in payloads.items():
        if not path.exists() or path.read_bytes() != content:
            atomic_write(path, content)
    if needs_update:
        atomic_write(hooks_path, new_hooks)
    enabled = install_root / "var" / "ENABLED"
    if uninstall:
        enabled.unlink(missing_ok=True)
    elif not enabled.exists():
        atomic_write(enabled, b"")
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--codex-home", default=os.environ.get("CODEX_HOME") or str(Path.home() / ".codex"))
    parser.add_argument("--install-root", help="Directory for scripts, settings and state. Use the same path to uninstall.")
    parser.add_argument("--dry-run", action="store_true", help="Show the plan without writing files")
    parser.add_argument("--uninstall", action="store_true", help="Unregister this Hook and disable it; retain local data")
    args = parser.parse_args()
    try:
        summary = manage(args.codex_home, install_root=args.install_root,
                         dry_run=args.dry_run, uninstall=args.uninstall)
    except (OSError, ValueError) as exc:
        parser.exit(1, "Installation failed: %s\n" % exc)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if not args.dry_run:
        print("Reload Hooks in Codex and review/trust the changed registrations.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
