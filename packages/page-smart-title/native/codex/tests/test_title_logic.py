import importlib.util
import io
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "hooks"))
SPEC = importlib.util.spec_from_file_location("smart_title_hook", ROOT / "hooks" / "on-stop.py")
hook = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(hook)
from codex_desktop import DesktopTitleError
from codex_rpc import AppServer, RpcDisconnected, RpcError


class TitleLogicTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        for field, value in {
            "VAR": self.root, "STATE": self.root / "state", "LOG": self.root / "log.jsonl",
            "FLAG": self.root / "ENABLED", "CONFIG": self.root / "config.json",
        }.items():
            context = patch.object(hook, field, value)
            context.start()
            self.addCleanup(context.stop)
        context = patch.dict(os.environ, {"CODEX_HOME": str(self.root / "codex"), "CODEX_APP_TOOLS_PIPE_PATH": ""})
        context.start()
        self.addCleanup(context.stop)
        hook.FLAG.touch()

    def test_initial_automatic_name_is_a_baseline(self):
        with patch.object(hook, "local_name", return_value="Codex 自动名称"):
            hook.observe_submit("test-chat", "用户提出一个任务")
        state = hook.load_state("test-chat")
        self.assertEqual(state["initial_name"], "Codex 自动名称")
        self.assertFalse(state["disabled"])
        self.assertTrue(hook.accept_source_name(state, "Codex 自动名称"))

    def test_late_initial_name_is_accepted_before_first_write(self):
        with patch.object(hook, "local_name", return_value=None):
            hook.observe_submit("test-chat", "用户提出一个任务")
        state = hook.load_state("test-chat")
        self.assertTrue(state["awaiting_initial_name"])
        self.assertTrue(hook.accept_source_name(state, "延迟生成的默认名称"))
        self.assertFalse(state["disabled"])

    def test_manual_rename_disables_maintenance(self):
        state = hook.load_state("test-chat")
        state.update(initial_name="原始名称", last_written="(进行中) 原始任务", write_job={"id": "old-job"})
        self.assertFalse(hook.accept_source_name(state, "用户自定义名称"))
        self.assertTrue(state["disabled"])
        self.assertIsNone(state["write_job"])

    def test_safe_legacy_migration_reactivates_only_never_written_state(self):
        path = hook.state_path("test-chat")
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({"version": 1, "disabled": True, "turns": 0}), encoding="utf-8")
        self.assertFalse(hook.load_state("test-chat")["disabled"])
        path.write_text(json.dumps({"version": 1, "disabled": True, "turns": 2, "last_written": "已写过"}), encoding="utf-8")
        self.assertTrue(hook.load_state("test-chat")["disabled"])

    def test_stop_with_no_transcript_path_still_queues_and_deduplicates(self):
        payload = {"session_id": "test-chat", "turn_id": "test-turn", "hook_event_name": "Stop", "transcript_path": None}
        with patch.object(hook, "spawn_writer") as writer:
            hook.handle(payload, hook.config())
            hook.handle(payload, hook.config())
        writer.assert_called_once()
        self.assertEqual(hook.load_state("test-chat")["turns"], 1)

    def test_stop_persists_latest_review_while_a_write_is_locked(self):
        sid = "test-chat"
        cfg = dict(hook.config(), every=1)
        with patch.object(hook, "spawn_writer") as writer:
            hook.handle({"session_id": sid, "turn_id": "first"}, cfg)
            with hook.file_lock(hook.write_lock_path(sid)):
                hook.handle({"session_id": sid, "turn_id": "second"}, cfg)

        state = hook.load_state(sid)
        self.assertEqual(state["turns"], 2)
        self.assertEqual(state["write_job"]["turn_id"], "second")
        self.assertEqual(writer.call_count, 2)

    def test_write_completion_keeps_the_newer_pending_review(self):
        sid = "test-chat"
        st = hook.load_state(sid)
        previous = hook.queue_review(st, "first", None)
        hook.save_state(sid, st)
        server = Mock()
        server.read_name.return_value = None

        def commit(*args):
            hook.handle({"session_id": sid, "turn_id": "second"}, hook.config())
            return "app-server"

        server.set_name.side_effect = commit
        with patch.object(hook, "spawn_writer"):
            hook.write_title(None, server, {"id": sid}, "测试标题", previous)

        state = hook.load_state(sid)
        self.assertEqual(state["write_job"]["turn_id"], "second")
        self.assertEqual(state["last_written"], "测试标题")

    def test_new_review_replaces_writer_before_it_can_mutate(self):
        sid = "test-chat"
        st = hook.load_state(sid)
        previous = hook.queue_review(st, "first", None)
        hook.save_state(sid, st)
        server = Mock()

        def wait_for_read(*args):
            hook.handle({"session_id": sid, "turn_id": "second"}, hook.config())
            return server, None

        with patch.object(hook, "spawn_writer"), patch.object(hook, "read_for_write", side_effect=wait_for_read):
            hook.write_title(None, server, {"id": sid}, "过期标题", previous)

        server.set_name.assert_not_called()
        self.assertEqual(hook.load_state(sid)["write_job"]["turn_id"], "second")

    def test_disconnect_keeps_the_title_intent_for_reconciliation(self):
        sid = "test-chat"
        st = hook.load_state(sid)
        job_id = hook.queue_review(st, "first", None)
        hook.save_state(sid, st)
        server = Mock()
        server.read_name.return_value = None
        server.set_name.side_effect = RpcDisconnected("connection lost after write")

        with self.assertRaises(RpcDisconnected):
            hook.write_title(None, server, {"id": sid}, "已在服务端保存", job_id)

        st = hook.load_state(sid)
        self.assertEqual(st["unconfirmed_name"], "已在服务端保存")
        self.assertTrue(hook.accept_source_name(st, "已在服务端保存"))
        self.assertEqual(st["last_written"], "已在服务端保存")

    def test_failed_writer_spawn_can_retry_without_counting_twice(self):
        payload = {"session_id": "test-chat", "turn_id": "first"}
        with patch.object(hook, "spawn_writer", side_effect=[OSError("spawn failed"), None]) as spawn:
            with self.assertRaises(OSError):
                hook.handle(payload, hook.config())
            hook.handle(payload, hook.config())
            hook.handle(payload, hook.config())

        self.assertEqual(spawn.call_count, 2)
        self.assertEqual(hook.load_state("test-chat")["turns"], 1)

    def test_superseded_inference_interrupts_only_the_ephemeral_title_turn(self):
        server = AppServer()
        server.reset_deadline()
        server._fork_at_turn = Mock(return_value=("fork", {"type": "readOnly"}))
        server.call = Mock(side_effect=[{"turn": {"id": "title-turn"}}, {}, {}])
        still_needed = Mock(side_effect=[True, True, False])
        self.assertIsNone(server.generate_title(
            {"id": "source"}, "source-turn", None, "prompt", still_needed=still_needed,
        ))
        self.assertIn(call("turn/interrupt", {"threadId": "fork", "turnId": "title-turn"}, timeout=1),
                      server.call.call_args_list)

    def test_submit_without_turn_id_captures_baseline(self):
        with patch.object(hook, "local_name", return_value="原始名称"):
            hook.handle({"session_id": "test-chat", "hook_event_name": "UserPromptSubmit",
                         "prompt": "继续修改"}, hook.config())
        self.assertEqual(hook.load_state("test-chat")["initial_name"], "原始名称")

    def test_title_format_and_control_characters(self):
        self.assertEqual(hook.extract_title("TITLE: (进行中) BUG-接口排查"), "(进行中) BUG-接口排查")
        self.assertEqual(hook.extract_title("只有解释，没有标题前缀"), "")
        self.assertEqual(hook.extract_title("TITLE: bad\tcontrol"), "")
        self.assertEqual(hook.extract_title("TITLE: (进行中) " + "字" * 50), "(进行中) " + "字" * 34)
        for invalid in ["TITLE: Hello", "TITLE: (完成了) 修复错误", "TITLE: (已完成) 未知-修复错误",
                        "TITLE: (进行中) BUG-Error", "TITLE: (进行中) 分析\u202e代码",
                        "说明\nTITLE: (进行中) 修复错误", "TITLE: (已完成) 修复错误\nTITLE: (已完成) 测试成功"]:
            with self.subTest(invalid=invalid):
                self.assertEqual(hook.extract_title(invalid), "")
        custom = dict(hook.config(), custom_prompt="TITLE: english")
        self.assertEqual(hook.extract_title("TITLE: Test build", cfg=custom), "Test build")
        self.assertEqual(hook.extract_title("TITLE: Test\u202ebuild", cfg=custom), "")
        labels = dict(hook.config(), statuses=["待办"], categories=["文档"])
        self.assertEqual(hook.extract_title("TITLE: (待办) 文档-编写指南", cfg=labels), "(待办) 文档-编写指南")

    def test_default_frequency_replays_and_known_baseline(self):
        with patch.object(hook, "local_name", return_value="初始标题") as local, \
                patch.object(hook, "spawn_writer") as writer:
            for turn in [1, 2, 1, 3, 4, 5, 6, 5, 7, 8, 9, 10]:
                payload = {"session_id": "thread", "turn_id": str(turn), "prompt": "任务"}
                hook.handle(dict(payload, hook_event_name="UserPromptSubmit"), hook.config())
                hook.handle(payload, hook.config())
        local.assert_called_once()
        self.assertEqual(writer.call_count, 3)
        self.assertEqual(hook.load_state("thread")["turns"], 10)

    def test_local_titles_write_through_rpc_without_inference_and_respect_manual_renames(self):
        hook.CONFIG.write_text('{"generation":"local","review_delay_sec":0,"first_turn_wait_sec":0}',
                               encoding="utf-8")
        cfg = hook.config()
        self.assertEqual(cfg["every"], 1)
        server = Mock()
        server.read_thread.return_value = {"id": "chat", "name": "默认名称", "createdAt": time.time()}
        server.read_name.return_value = "默认名称"
        server.set_name.return_value = "desktop"

        def run(turn, prompt, reply):
            payload = {"session_id": "chat", "turn_id": turn}
            with patch.object(hook, "local_name", return_value="默认名称"), \
                    patch.object(hook, "spawn_writer") as launch, patch.object(hook, "AppServer") as factory:
                factory.return_value.__enter__.return_value = server
                hook.handle(dict(payload, hook_event_name="UserPromptSubmit", prompt=prompt), cfg)
                hook.handle(dict(payload, hook_event_name="Stop", last_assistant_message=reply), cfg)
                launch.assert_called_once()
                hook.run_writer({"session_id": "chat", "job_id": launch.call_args.args[1]})
                server.generate_title.assert_not_called()

        run("one", "帮我修复登录失败 token=hidden-value", "已修复，仍需测试。reply-private")
        name = server.set_name.call_args.args[1]
        self.assertTrue(name.startswith("(待验证) BUG-修复登录失败"), name)
        self.assertNotIn("hidden-value", name)
        state = hook.state_path("chat").read_text(encoding="utf-8")
        self.assertNotIn("hidden-value", state)
        self.assertNotIn("reply-private", state)
        server.read_thread.return_value["name"] = server.read_name.return_value = name
        run("two", "已解决", "收到")
        server.set_name.assert_called_with("chat", name.replace("待验证", "已完成"), "two")
        server.read_thread.return_value["name"] = "我的标题"
        run("three", "新增快捷登录", "已完成")
        self.assertEqual(server.set_name.call_count, 2)
        self.assertTrue(hook.load_state("chat")["disabled"])

    def test_local_prompt_is_not_reused_by_another_turn_or_a_duplicate_stop(self):
        cfg = dict(hook.config(), generation="local", every=1)
        with patch.object(hook, "spawn_writer") as launch:
            hook.handle({"hook_event_name": "UserPromptSubmit", "session_id": "chat",
                         "turn_id": "later", "prompt": "优化搜索性能"}, cfg)
            hook.handle({"session_id": "chat", "turn_id": "earlier"}, cfg)
            launch.assert_not_called()
            for _ in range(2):
                hook.handle({"session_id": "chat", "turn_id": "later", "last_assistant_message": "测试通过"}, cfg)
            launch.assert_called_once()
        self.assertEqual(hook.load_state("chat")["write_job"]["local_title"], "(已完成) 优化-搜索性能")

    def test_local_direct_input_accepts_absolute_policy_and_skips_subagent_calls(self):
        policy = ROOT.parent.parent / "title-policy.mjs"
        cfg = dict(hook.config(), generation="local", local_policy=str(policy))
        payload = {"session_id": "direct", "turn_id": "t", "prompt": "检查登录页", "last_assistant_message": "测试通过"}
        with patch.object(hook, "spawn_writer") as launch:
            hook.handle(dict(payload, agent_id="child"), cfg)
            launch.assert_not_called()
            hook.handle(payload, cfg)
            launch.assert_called_once()
        self.assertEqual(hook.load_state("direct")["write_job"]["local_title"], "(已完成) 检查登录页")

    def test_disabled_and_subagents_do_not_touch_disk(self):
        with patch.object(hook, "spawn_writer") as writer:
            for event in ("Stop", "UserPromptSubmit"):
                payload = {"session_id": "chat", "turn_id": "t", "hook_event_name": event, "prompt": "hi"}
                hook.handle(payload, dict(hook.config(), every=0))
                hook.handle(dict(payload, agent_id="child"), hook.config())
                hook.handle(dict(payload, parent_thread_id="parent"), hook.config())
            writer.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [hook.FLAG])

    def test_stop_emits_neutral_json_even_when_paused(self):
        hook.CONFIG.write_text('{"every":0}', encoding="utf-8")
        payload = json.dumps({"hook_event_name": "Stop", "session_id": "chat", "turn_id": "t"})
        with patch.object(sys, "stdin", io.StringIO(payload)), patch.object(sys, "stdout", io.StringIO()) as out:
            self.assertEqual(hook.main(), 0)
            self.assertEqual(json.loads(out.getvalue()), {})
        self.assertFalse(hook.LOG.exists())
        self.assertFalse(hook.STATE.exists())

    def test_child_thread_cannot_trigger_another_fork(self):
        for sid, metadata in [("child", {"source": {"subAgent": {"thread_spawn": {}}}}),
                              ("temporary", {"ephemeral": True})]:
            with self.subTest(sid=sid), patch.object(hook, "spawn_writer"):
                hook.handle({"session_id": sid, "turn_id": "turn"}, hook.config())
                server = Mock()
                server.read_thread.return_value = {"id": sid, **metadata}
                pending = hook.load_state(sid)["write_job"]
                self.assertIsNone(hook.generate_for_job(server, sid, pending, hook.config()))
                server.generate_title.assert_not_called()

    def test_existing_name_guard_before_inference(self):
        now = int(time.time())
        for sid, created_at, allow, wanted in [
                ("before-install", now - 10, False, False),
                ("unknown", None, False, False),
                ("fresh", now, False, True),
                ("fresh-ms", now * 1000, False, True),
                ("opt-in", now - 3600, True, True)]:
            with self.subTest(sid=sid), patch.object(hook, "local_name", return_value="已命名"), \
                    patch.object(hook, "spawn_writer"):
                cfg = dict(hook.config(), allow_existing_titles=allow)
                hook.observe_submit(sid, "测试任务")
                hook.handle({"session_id": sid, "turn_id": "turn"}, cfg)
                server = Mock()
                server.read_thread.return_value = {"id": sid, "name": "已命名", "createdAt": created_at}
                server.generate_title.return_value = "TITLE: (进行中) 需求-开发新功能"
                pending = hook.load_state(sid)["write_job"]
                result = hook.generate_for_job(server, sid, pending, cfg)
                self.assertEqual(bool(result), wanted)
                self.assertEqual(server.generate_title.called, wanted)
                if not wanted:
                    with patch.object(hook, "spawn_writer") as writer:
                        hook.handle({"session_id": sid, "turn_id": "next"}, dict(cfg, every=1))
                        writer.assert_not_called()
                        hook.handle({"session_id": sid, "turn_id": "later"}, dict(cfg, every=1, allow_existing_titles=True))
                        writer.assert_called_once()

    def test_first_manual_rename_wins_even_if_adoption_is_allowed(self):
        for stage in ("before-fork", "before-write"):
            with self.subTest(stage=stage), patch.object(hook, "local_name", return_value="原始名称"), \
                    patch.object(hook, "spawn_writer"):
                cfg = dict(hook.config(), allow_existing_titles=True)
                hook.observe_submit(stage, "任务")
                hook.handle({"session_id": stage, "turn_id": "turn"}, cfg)
                server = Mock()
                server.read_thread.return_value = {
                    "id": stage, "name": "我的标题" if stage == "before-fork" else "原始名称",
                    "createdAt": int(time.time()),
                }
                server.read_name.return_value = "我的标题"
                server.generate_title.return_value = "TITLE: (进行中) 需求-开发新功能"
                pending = hook.load_state(stage)["write_job"]
                result = hook.generate_for_job(server, stage, pending, cfg)
                if stage == "before-write":
                    self.assertIsNotNone(result)
                    hook.write_title(None, server, *result, pending["id"])
                else:
                    server.generate_title.assert_not_called()
                server.set_name.assert_not_called()
                self.assertTrue(hook.load_state(stage)["disabled"])

    def test_window_is_based_on_first_prompt_not_completion(self):
        now = time.time()
        os.utime(hook.FLAG, (now - 3600, now - 3600))
        for age, expected in [(600, True), (10, False)]:
            state = hook.load_state("window")
            state.update(observed_at=now - 1800, initial_seen_at=now - 1800)
            thread = {"createdAt": state["observed_at"] - age}
            self.assertEqual(hook.protect_existing_title(state, thread, "标题", hook.config()), expected)

    def test_late_name_on_old_session_cannot_be_overwritten(self):
        sid = "old"
        st = hook.load_state(sid)
        job_id = hook.queue_review(st, "turn", None)
        hook.save_state(sid, st)
        server = Mock()
        server.read_name.return_value = "我的手工标题"
        hook.write_title(None, server, {"id": sid, "createdAt": 1}, "新标题", job_id)
        server.set_name.assert_not_called()

    def test_name_first_seen_long_after_creation_is_protected(self):
        now = time.time()
        os.utime(hook.FLAG, (now - 3600, now - 3600))
        state = hook.load_state("late")
        state.update(observed_at=now - 1800, awaiting_initial_name=True)
        hook.accept_source_name(state, "我的手动标题")
        self.assertTrue(hook.protect_existing_title(
            state, {"createdAt": now - 1801}, "我的手动标题", hook.config()))

    def test_second_turn_during_merge_window_retargets_the_scheduled_worker(self):
        with patch.object(hook, "spawn_writer") as writer:
            hook.handle({"session_id": "fast", "turn_id": "one"}, hook.config())
            hook.handle({"session_id": "fast", "turn_id": "two", "model": "new-model"}, hook.config())
        st = hook.load_state("fast")
        writer.assert_called_once_with("fast", st["write_job"]["id"])
        self.assertEqual(st["write_job"]["turn_id"], "two")
        self.assertEqual(st["write_job"]["model"], "new-model")
        self.assertEqual(st["turns"], 2)

    def test_logs_rotate_without_private_text_or_ids(self):
        with patch.object(hook, "LOG_MAX_BYTES", 512):
            for _ in range(35):
                hook.log(event="named", sid="secret-id", title="secret-title", prev="secret-old",
                         turn_id="secret-turn", why="secret-why", channel="desktop")
        for path in [hook.LOG, self.root / "log.jsonl.1"]:
            self.assertLessEqual(path.stat().st_size, 512)
            text = path.read_text(encoding="utf-8")
            self.assertNotIn("secret", text)
            self.assertEqual(json.loads(text.splitlines()[0])["channel"], "desktop")

    def test_config_rejects_invalid_values(self):
        for name, value in [("every", -1), ("max_title_chars", 1), ("statuses", [""]),
                            ("categories", "BUG"), ("custom_prompt", []), ("title_model", 1),
                            ("allow_existing_titles", "no"), ("title_effort", False),
                            ("generation", "unknown"), ("local_policy", "../untrusted.mjs")]:
            with self.subTest(key=name):
                hook.CONFIG.write_text(json.dumps({name: value}), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, name):
                    hook.config()

    def test_cli_routing_uses_standard_name_rpc(self):
        server = AppServer()
        server.call = Mock()
        self.assertEqual(server.set_name("test-chat", "测试标题"), "app-server")
        server.call.assert_called_once_with("thread/name/set", {"threadId": "test-chat", "name": "测试标题"})

    def test_desktop_failure_does_not_silently_write_through_cli(self):
        server = AppServer()
        server.call = Mock()
        with patch.dict(os.environ, {"CODEX_APP_TOOLS_PIPE_PATH": "test-pipe"}), \
                patch("codex_desktop.set_title", side_effect=DesktopTitleError("disconnected")):
            with self.assertRaises(RpcError):
                server.set_name("test-chat", "测试标题")
        server.call.assert_not_called()


if __name__ == "__main__":
    unittest.main()
