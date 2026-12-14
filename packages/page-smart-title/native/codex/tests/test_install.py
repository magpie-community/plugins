import copy
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("smart_title_install", ROOT / "scripts" / "install.py")
installer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(installer)


class InstallTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.home = Path(self.temporary.name) / "配置 directory"

    def write_registration(self, value):
        self.home.mkdir(parents=True, exist_ok=True)
        path = self.home / "hooks.json"
        path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        return path

    def other_registration(self):
        return {
            "description": "Existing user configuration",
            "custom_field": {"keep": True},
            "hooks": {
                "Stop": [{"matcher": "example", "hooks": [{
                    "type": "command", "command": "other-hook", "statusMessage": "other",
                }]}],
                "SessionStart": [{"hooks": [{"type": "command", "command": "start-hook"}]}],
            },
        }

    def test_dry_run_does_not_create_home(self):
        result = installer.manage(self.home, dry_run=True)
        self.assertTrue(result["dry_run"])
        self.assertFalse(self.home.exists())

    def test_custom_runtime_includes_local_policy_and_accepts_utf8_submit(self):
        target = self.home.parent / "standalone runtime"
        installer.manage(self.home, install_root=target)
        self.assertFalse((self.home / "smart-title").exists())
        self.assertEqual(installer.read_object(target / "config.json")["generation"], "local")
        self.assertEqual((target / "magpie-smart-title" / "title-policy.mjs").read_bytes(),
                         (ROOT.parent.parent / "title-policy.mjs").read_bytes())
        event = {"hook_event_name": "UserPromptSubmit", "session_id": "demo", "prompt": "修复登录失败"}
        subprocess.run([sys.executable, "-B", str(target / "hooks" / "on-stop.py")],
                       input=json.dumps(event, ensure_ascii=False).encode("utf-8"),
                       env={**os.environ, "CODEX_HOME": str(self.home), "PYTHONIOENCODING": "ascii"},
                       capture_output=True, check=True, timeout=5)
        state = installer.read_object(target / "var" / "state" / "demo.json")
        self.assertEqual(state["local_prompt"]["topic"], "修复登录失败")
        installer.manage(self.home, install_root=target, uninstall=True)
        self.assertEqual(installer.read_object(self.home / "hooks.json")["hooks"], {})

    def test_first_install_and_repeat_are_idempotent(self):
        installer.manage(self.home)
        registry_path = self.home / "hooks.json"
        first = registry_path.read_bytes()
        second = installer.manage(self.home)
        self.assertFalse(second["hooks_changed"])
        self.assertEqual(first, registry_path.read_bytes())
        registry = installer.read_object(registry_path)
        for event in installer.EVENT_TIMEOUTS:
            self.assertEqual(len(registry["hooks"][event]), 1)
            entry = registry["hooks"][event][0]["hooks"][0]
            launcher = "& '" + sys.executable.replace("'", "''") + "'" if os.name == "nt" else "& 'py' -3"
            self.assertTrue(entry["commandWindows"].startswith(launcher + " -B '"))
            self.assertIn(str(self.home / "smart-title" / "hooks" / "on-stop.py"), entry["command"])
        for name in installer.HOOK_FILES:
            self.assertEqual((ROOT / "hooks" / name).read_bytes(),
                             (self.home / "smart-title" / "hooks" / name).read_bytes())
        self.assertTrue((self.home / "smart-title" / "var" / "ENABLED").exists())

    @unittest.skipUnless(os.name == "nt", "Windows PowerShell hook invocation")
    def test_windows_command_runs_with_no_python_launcher_on_path(self):
        install_root = self.home / "smart-$title's folder"
        script = install_root / "hooks" / "on-stop.py"
        script.parent.mkdir(parents=True)
        script.write_text("print('hook-started')", encoding="utf-8")
        command = installer.merge_hooks({}, install_root)["hooks"]["Stop"][0]["hooks"][0]["commandWindows"]
        self.assertTrue(installer.owns_hook({"type": "command", "statusMessage": installer.NAME,
                                             "commandWindows": command}, script))
        shell = Path(os.environ["SystemRoot"]) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"
        result = subprocess.run(
            [str(shell), "-NoProfile", "-NonInteractive", "-Command", command],
            env={**os.environ, "PATH": str(self.home)},
            capture_output=True, text=True, check=True,
        )
        self.assertEqual(result.stdout.strip(), "hook-started")

    def test_previous_windows_launcher_is_recognized(self):
        install_root = self.home / "smart-title"
        script = install_root / "hooks" / "on-stop.py"
        legacy = {"type": "command", "commandWindows": f'py -3 -B "{script}"',
                  "statusMessage": installer.NAME}
        self.assertTrue(installer.owns_hook(legacy, script))

    def test_existing_hooks_are_preserved_and_backed_up_exactly(self):
        before = self.other_registration()
        registry_path = self.write_registration(before)
        original = registry_path.read_bytes()
        installer.manage(self.home)
        after = installer.read_object(registry_path)
        self.assertEqual(after["custom_field"], before["custom_field"])
        self.assertEqual(after["description"], before["description"])
        self.assertEqual(after["hooks"]["Stop"][0], before["hooks"]["Stop"][0])
        self.assertEqual(after["hooks"]["SessionStart"], before["hooks"]["SessionStart"])
        backups = list((self.home / "smart-title" / "var" / "backups").glob("*.json"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_bytes(), original)

    def test_repeat_preserves_custom_config_and_runtime_data(self):
        installer.manage(self.home)
        config = self.home / "smart-title" / "config.json"
        custom = b'{"every": 2, "custom_prompt": "A private local prompt"}\n'
        config.write_bytes(custom)
        state = self.home / "smart-title" / "var" / "state" / "test-chat.json"
        state.parent.mkdir(parents=True)
        state.write_text('{"disabled": true}', encoding="utf-8")
        installer.manage(self.home)
        self.assertEqual(config.read_bytes(), custom)
        self.assertEqual(state.read_text(encoding="utf-8"), '{"disabled": true}')

    def test_bad_registration_is_not_replaced(self):
        self.home.mkdir(parents=True)
        path = self.home / "hooks.json"
        path.write_text("not JSON", encoding="utf-8")
        with self.assertRaises(ValueError):
            installer.manage(self.home)
        self.assertEqual(path.read_text(encoding="utf-8"), "not JSON")
        self.assertFalse((self.home / "smart-title").exists())

    def test_bad_group_is_not_replaced(self):
        path = self.write_registration({"hooks": {"Stop": [{"hooks": "invalid"}]}})
        original = path.read_bytes()
        with self.assertRaises(ValueError):
            installer.manage(self.home)
        self.assertEqual(path.read_bytes(), original)
        self.assertFalse((self.home / "smart-title").exists())

    def test_bad_local_config_aborts_before_registry_change(self):
        path = self.write_registration(self.other_registration())
        original = path.read_bytes()
        config = self.home / "smart-title" / "config.json"
        config.parent.mkdir(parents=True)
        config.write_text("[]", encoding="utf-8")
        with self.assertRaises(ValueError):
            installer.manage(self.home)
        self.assertEqual(path.read_bytes(), original)
        self.assertFalse((config.parent / "hooks").exists())

    def test_uninstall_only_removes_owned_entries_and_retains_data(self):
        before = self.other_registration()
        self.write_registration(before)
        installer.manage(self.home)
        installer.manage(self.home, uninstall=True)
        after = installer.read_object(self.home / "hooks.json")
        self.assertEqual(after, before)
        self.assertFalse((self.home / "smart-title" / "var" / "ENABLED").exists())
        self.assertTrue((self.home / "smart-title" / "config.json").exists())
        self.assertTrue((self.home / "smart-title" / "hooks" / "on-stop.py").exists())

    def test_mixed_group_metadata_and_similar_paths_are_preserved(self):
        install_root = self.home / "smart-title"
        owned = installer.merge_hooks({}, install_root)["hooks"]["Stop"][0]["hooks"][0]
        similar = copy.deepcopy(owned)
        similar["command"] = similar["command"].replace("on-stop.py", "on-stop.py.extra")
        similar["commandWindows"] = similar["commandWindows"].replace("on-stop.py", "on-stop.py.extra")
        before = {"hooks": {"Stop": [{"matcher": "kept", "hooks": [owned, similar]}]}}
        after = installer.merge_hooks(before, install_root)
        self.assertEqual(after["hooks"]["Stop"][0], {"matcher": "kept", "hooks": [similar]})
        self.assertEqual(before["hooks"]["Stop"][0]["hooks"][0], owned)

    def test_utf8_bom_registration_is_supported(self):
        self.home.mkdir(parents=True)
        path = self.home / "hooks.json"
        path.write_text(json.dumps(self.other_registration()), encoding="utf-8-sig")
        installer.manage(self.home)
        self.assertIn("SessionStart", installer.read_object(path)["hooks"])


if __name__ == "__main__":
    unittest.main()
