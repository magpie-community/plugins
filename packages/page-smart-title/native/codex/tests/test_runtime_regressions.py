import importlib.util
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "hooks"))
import codex_state

SPEC = importlib.util.spec_from_file_location("runtime_stop_hook", ROOT / "hooks" / "on-stop.py")
stop_hook = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(stop_hook)


class RuntimeRegressions(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="smart-title-runtime-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def make_db(self, home, filename, title):
        home.mkdir(exist_ok=True)
        connection = sqlite3.connect(home / filename)
        try:
            if title is not None:
                connection.execute("CREATE TABLE threads (id TEXT, name TEXT)")
                connection.execute("INSERT INTO threads VALUES (?, ?)", ("chat", title))
                connection.commit()
        finally:
            connection.close()

    def test_versioned_state_db_uses_current_home_and_numeric_order(self):
        home = self.root / "配置 # home"
        self.make_db(home, "state_9.sqlite", "older")
        self.make_db(home, "state_10.sqlite", "newer")
        with patch.dict(os.environ, {"CODEX_HOME": str(home)}):
            self.assertEqual(codex_state.explicit_name("chat"), "newer")
        other = self.root / "another home"
        self.make_db(other, "state_10.sqlite", "other")
        with patch.dict(os.environ, {"CODEX_HOME": str(other)}):
            self.assertEqual(codex_state.explicit_name("chat"), "other")

    def test_index_fallback_accepts_expanded_home(self):
        with patch("pathlib.Path.home", return_value=self.root), patch.dict(os.environ, {
            "CODEX_HOME": "~/index home",
            "HOME": str(self.root),
            "USERPROFILE": str(self.root),
        }):
            home = self.root / "index home"
            self.make_db(home, "state_11.sqlite", "stale pre-upgrade title")
            self.make_db(home, "state_12.sqlite", None)
            index = [{"id": "chat", "thread_name": "older"}, ["chat"], {
                "id": "chat", "thread_name": "latest",
            }]
            (home / "session_index.jsonl").write_text(
                "\n".join(json.dumps(row) for row in index), encoding="utf-8",
            )
            self.assertEqual(codex_state.explicit_name("chat"), "latest")

    def test_write_lock_uses_installation_directory(self):
        with patch.object(stop_hook, "VAR", self.root / "other" / "var"):
            self.assertEqual(
                stop_hook.write_lock_path("chat"),
                self.root / "other" / "var" / "locks" / "chat.lock",
            )

    def test_wait_seconds_rejects_invalid_values(self):
        config_path = self.root / "config.json"
        with patch.object(stop_hook, "CONFIG", config_path):
            for invalid in ("35", None, True, -1, float("inf"), float("nan")):
                with self.subTest(invalid=invalid):
                    config_path.write_text(json.dumps({"first_turn_wait_sec": invalid}), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "first_turn_wait_sec"):
                        stop_hook.config()
            for valid in (0, 0.25, 35):
                with self.subTest(valid=valid):
                    config_path.write_text(json.dumps({"first_turn_wait_sec": valid}), encoding="utf-8")
                    self.assertEqual(stop_hook.config()["first_turn_wait_sec"], valid)
