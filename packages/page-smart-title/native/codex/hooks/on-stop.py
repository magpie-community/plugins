#!/usr/bin/env python3
"""codex-smart-title: 在每轮 Stop 后从只读临时分支评估并动态维护会话标题与进度状态。"""

import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
import uuid
from contextlib import ExitStack
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from codex_rpc import AppServer, DEFAULT_RPC_TIMEOUT, RpcDisconnected, RpcError
from title_runtime import BusyError, atomic_json, detach_options, file_lock, session_key

BASE = Path(__file__).resolve().parent.parent
VAR = BASE / "var"
STATE = VAR / "state"
LOG = VAR / "log.jsonl"
FLAG = VAR / "ENABLED"
CONFIG = BASE / "config.json"

DEFAULTS = {
    # Keep previously installed, explicitly customized model configurations working.
    # The installer supplies generation=local for all new installations.
    "generation": "model",
    "local_policy": None,
    "every": 5,
    "first_turn": True,
    "allow_existing_titles": False,
    "first_turn_wait_sec": 35,
    "review_delay_sec": 1.5,
    "title_model": None,
    "title_effort": "low",
    "max_title_chars": 40,
    "statuses": ["进行中", "待验证", "已完成", "持续优化"],
    "categories": ["需求", "BUG", "排查", "调研", "优化", "SQL", "运维"],
    "custom_prompt": None,
}
TITLE_TIMEOUT = 120
WRITE_LOCK_TIMEOUT = 40
LOG_MAX_BYTES = 1024 * 1024
NEW_THREAD_WINDOW = 120


def config():
    cfg = dict(DEFAULTS)
    try:
        with open(CONFIG, encoding="utf-8-sig") as fh:
            data = json.load(fh)
    except FileNotFoundError:
        return cfg
    if not isinstance(data, dict):
        raise ValueError("config.json 必须是对象")
    for k in DEFAULTS:
        if k in data:
            cfg[k] = data[k]
    if cfg["generation"] not in ("local", "model"):
        raise ValueError("generation 必须是 local 或 model")
    if cfg["generation"] == "local":
        for key, value in (("every", 1), ("first_turn_wait_sec", 2), ("review_delay_sec", 0.3)):
            if key not in data:
                cfg[key] = value
    policy = cfg["local_policy"]
    if policy is not None and (not isinstance(policy, str) or not Path(policy).is_absolute()):
        raise ValueError("local_policy 必须是绝对路径或 null")
    if type(cfg["every"]) is not int or cfg["every"] < 0:
        raise ValueError("every 必须是非负整数")
    for key in ("first_turn", "allow_existing_titles"):
        if type(cfg[key]) is not bool:
            raise ValueError(f"{key} 必须是布尔值")
    for key in ("first_turn_wait_sec", "review_delay_sec"):
        value = cfg[key]
        if type(value) not in (int, float) or not 0 <= value < math.inf:
            raise ValueError(f"{key} 必须是有限的非负数字")
    if type(cfg["max_title_chars"]) is not int or not 10 <= cfg["max_title_chars"] <= 200:
        raise ValueError("max_title_chars 必须是 10–200 之间的整数")
    for key in ("title_model", "title_effort", "custom_prompt"):
        value = cfg[key]
        if value is not None and (not isinstance(value, str) or not value.strip()):
            raise ValueError(f"{key} 必须是非空字符串或 null")
    for key in ("statuses", "categories"):
        values = cfg[key]
        if (not isinstance(values, list) or not values or
                any(not isinstance(v, str) or not v.isprintable() or
                    not re.fullmatch(r"[^\s()、-]{1,24}", v) for v in values)):
            raise ValueError(f"{key} 必须是非空标签列表，标签不能包含空格、括号、顿号或连字符")
    return cfg


def build_prompt(cfg, current):
    if isinstance(cfg.get("custom_prompt"), str) and cfg["custom_prompt"].strip():
        base_prompt = cfg["custom_prompt"].strip()
    else:
        statuses = "、".join(cfg.get("statuses") or DEFAULTS["statuses"])
        categories = "、".join(cfg.get("categories") or DEFAULTS["categories"])
        base_prompt = (
            "请根据上面用户与助手的实际对话内容，生成或更新一个简洁、规范的中文会话标题（绝不要把本条起名指令本身当成对话主题）。\n"
            "严格遵守以下规则：\n"
            f"1. 必须使用简体中文（保留必要的技术词如 Worker、SQL、Codex、echarts 等），总长度控制在 10-{min(28, cfg['max_title_chars'])} 个字符以内。\n"
            f"2. 固定格式：(<状态>) <类型>-<简短标题>；如果属于常规问答或杂项没有明显分类，可省略类型前缀写成：(<状态>) <简短标题>。\n"
            f"3. <状态> 必须从以下枚举中选一个：{statuses}。\n"
            "   - 进行中：任务刚提出、正在排查/讨论/修改代码、或尚未收尾。\n"
            "   - 待验证：代码/方案已给出，但用户还未确认测试或验证通过。\n"
            "   - 已完成：用户明确表示已解决/验证通过/搞定，或纯调研/问答/SQL编写等一次性任务已完整闭环。\n"
            "   - 持续优化：多阶段持续打磨、长期迭代优化类任务。\n"
            f"4. <类型> 必须从以下枚举中选一个：{categories}，也可以完全省略类型和连字符。\n"
            "5. 状态流转规则：即使任务主题没变，只要进度状态发生变化（例如从 进行中 变为 待验证 或 已完成），或者当前标题不符合上述中文规范（例如是英文或无状态前缀），必须输出更新后的新标题。\n"
            "6. 如果当前标题已经符合上述格式，且状态与主题都依然准确，则原样返回当前标题。\n"
            "7. 禁止调用任何工具，禁止输出任何解释或多余文字，仅输出严格单行：TITLE: <标题>"
        )
    return base_prompt + "\n\n当前标题 (JSON):\n" + json.dumps(current, ensure_ascii=False)


def is_active():
    return Path(FLAG).exists()


def active_job(st, job_id):
    job = st["write_job"]
    if (job and job["id"] == job_id
            and not st["disabled"] and is_active() and config()["every"] > 0):
        return job
    return None


def log(*, event, sid=None, why=None, channel=None, **_):
    """Keep diagnostics bounded. Never serialize user text, raw RPC errors or IDs."""
    try:
        record = {"event": event, "at": time.strftime("%Y-%m-%dT%H:%M:%S")}
        if sid:
            record["session_hash"] = hashlib.sha256(sid.encode()).hexdigest()[:16]
        if channel in ("desktop", "app-server"):
            record["channel"] = channel
        if isinstance(why, Exception):
            record["why"] = type(why).__name__
        elif why in ("renamed before fork", "renamed before write", "invalid fork title", "existing title"):
            record["why"] = why
        line = (json.dumps(record, separators=(",", ":")) + "\n").encode("utf-8")
        with file_lock(LOG.with_suffix(".lock"), timeout=0):
            if LOG.exists() and LOG.stat().st_size + len(line) > LOG_MAX_BYTES:
                os.replace(LOG, LOG.with_name(LOG.name + ".1"))
            with LOG.open("ab") as fh:
                fh.write(line)
    except (BusyError, OSError):
        pass


def state_path(session_id):
    return Path(STATE) / (session_key(session_id) + ".json")


def state_lock(session_id):
    return file_lock(state_path(session_id).with_suffix(".lock"), timeout=0.75)


def write_lock_path(session_id):
    return VAR / "locks" / (session_key(session_id) + ".lock")


def load_state(session_id):
    defaults = {
        "version": 2,
        "turns": 0,
        "seen_turn_id": None,
        "recent_turn_ids": [],
        "initial_name": None,
        "observed_at": None,
        "initial_seen_at": None,
        "protected": False,
        "awaiting_initial_name": False,
        "last_written": "",
        "last_channel": None,
        "unconfirmed_name": None,
        "disabled": False,
        "write_job": None,
    }
    try:
        with state_path(session_id).open(encoding="utf-8") as fh:
            data = json.load(fh)
    except FileNotFoundError:
        return defaults
    if not isinstance(data, dict):
        raise ValueError("state 必须是对象")
    loaded_version = data.get("version", 1)
    defaults.update(data)
    # v1 会把 Codex 自动生成的首轮标题当成人工改名并永久禁用。
    # 仅迁移尚未真正写入过标题的旧状态，避免破坏用户显式停用。
    if loaded_version < 2:
        if (defaults["disabled"]
                and defaults["turns"] == 0
                and not defaults["last_written"]
                and defaults["write_job"] is None):
            defaults["disabled"] = False
        defaults["version"] = 2
    return defaults


def save_state(session_id, data):
    atomic_json(state_path(session_id), data)


def local_name(session_id):
    from codex_state import explicit_name
    return explicit_name(session_id)


def derive_local(cfg, prompt, reply="", previous=None):
    """Run the same bounded, redacting title policy as the Magpie page."""
    node = os.environ.get("CODEX_MCP_NODE_PATH") or shutil.which("node")
    if not node:
        raise RpcError("Node.js is required for local titles")
    args = [node, str(Path(__file__).with_name("local_title.mjs"))]
    if cfg["local_policy"]:
        args.append(cfg["local_policy"])
    data = {
        "userText": prompt[:1800] if isinstance(prompt, str) else "",
        "assistantText": reply[:12000] if isinstance(reply, str) else "",
        "previous": previous, "maxTitleChars": cfg["max_title_chars"],
    }
    kwargs = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
    result = subprocess.run(args, input=json.dumps(data).encode("utf-8"),
                            capture_output=True, timeout=1.25, check=True, **kwargs)
    item = json.loads(result.stdout)
    if item is None:
        return None
    if not isinstance(item, dict) or any(not isinstance(item.get(k), str)
                                         for k in ("title", "topic", "category", "status")):
        raise ValueError("Invalid local title")
    if not item["title"].isprintable() or not item["title"].strip():
        return None
    return {key: item[key][:cfg["max_title_chars"]] for key in ("title", "topic", "category", "status")}


def remember_local_prompt(sid, turn, prompt, cfg):
    # Only store the short, redacted topic across Submit and Stop, not the prompt.
    if not isinstance(prompt, str) or not prompt.strip():
        return
    state = load_state(sid)
    if state["disabled"] or (state["protected"] and not cfg["allow_existing_titles"]):
        return
    draft = derive_local(cfg, prompt, previous=state.get("local_topic"))
    with state_lock(sid):
        state = load_state(sid)
        if state["disabled"] or not is_active() or (turn and turn in state["recent_turn_ids"]):
            return
        state["local_prompt"] = None
        if draft:
            state["local_prompt"] = {"turn": turn, "topic": draft["topic"], "category": draft["category"],
                                     "confirmed": draft["status"] == "已完成"}
        save_state(sid, state)


def local_result(state, turn, payload, cfg):
    """A reply is classified against its own Submit, never a newer turn's prompt."""
    draft = state.get("local_prompt")
    reply = payload.get("last_assistant_message")
    prompt = payload.get("prompt") or payload.get("last_user_message")
    if isinstance(prompt, str) and prompt.strip():
        return derive_local(cfg, prompt, reply, state.get("local_topic"))
    if not draft or (draft.get("turn") and draft["turn"] != turn):
        return None
    # The policy preserves the provided topic for an empty or confirmation-only turn.
    return derive_local(cfg, "已解决" if draft["confirmed"] else "", reply, draft)


def extract_title(message, current=None, max_chars=40, *, cfg=None):
    cfg = cfg or DEFAULTS
    if not isinstance(message, str):
        return ""
    match = re.fullmatch(r"TITLE[ \t]*[:：][ \t]*(.+)", message.strip())
    if not match or not match[1].isprintable():
        return ""
    title = re.sub(r" +", " ", match[1])[:max_chars].rstrip()
    if cfg["custom_prompt"]:
        return title if any(ch.isalnum() for ch in title) else ""
    parts = re.fullmatch(r"\(([^()]+)\) (.+)", title)
    if not parts or parts[1] not in cfg["statuses"]:
        return ""
    label, sep, topic = parts[2].partition("-")
    if sep and label not in cfg["categories"]:
        return ""
    if not sep:
        topic = label
    return title if re.search(r"[\u3400-\u9fff]", topic) else ""


def spawn_writer(session_id, job_id):
    child = subprocess.Popen(
        [sys.executable, "-B", str(Path(__file__).resolve()), "--write"],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        **detach_options(),
    )
    try:
        child.stdin.write(json.dumps({"session_id": session_id, "job_id": job_id}).encode("utf-8"))
    finally:
        child.stdin.close()


def finish_write(sid, job_id, **changes):
    with state_lock(sid):
        st = load_state(sid)
        if st["write_job"] and st["write_job"]["id"] == job_id:
            st.update(write_job=None, **changes)
            save_state(sid, st)


def record_commit(sid, job_id, **changes):
    """The writer lock serializes commits even when a newer review is queued."""
    with state_lock(sid):
        st = load_state(sid)
        st.update(changes)
        if st["write_job"] and st["write_job"]["id"] == job_id:
            st["write_job"] = None
        save_state(sid, st)


def queue_review(st, turn, model):
    job = {
        "kind": "review",
        "id": uuid.uuid4().hex,
        "turn_id": turn,
        "model": model if isinstance(model, str) and model else None,
        "started": False,
    }
    st["write_job"] = job
    return job["id"]


def accept_source_name(st, current):
    if st["unconfirmed_name"] is not None:
        if current == st["unconfirmed_name"]:
            st.update(last_written=current, awaiting_initial_name=False)
        st["unconfirmed_name"] = None
    if st["awaiting_initial_name"]:
        st["initial_name"] = current
        if current:
            st["initial_seen_at"] = time.time()
        st["awaiting_initial_name"] = False
    if current == (st["last_written"] or st["initial_name"]):
        return True
    st.update(disabled=True, write_job=None)
    return False


def protect_existing_title(st, source, current, cfg):
    """Trust automatic naming only for a thread observed at creation.

    A local index hit is evidence of a name, not evidence of who set it.
    thread/read supplies Unix seconds (some clients use milliseconds).
    """
    if not current or st["last_written"] or cfg["allow_existing_titles"]:
        return False
    created = source.get("createdAt")
    observed = st["observed_at"]
    if type(created) in (int, float) and type(observed) in (int, float):
        if created >= 1_000_000_000_000:
            created /= 1000
        first_seen = st.get("initial_seen_at") or time.time()
        if (int(FLAG.stat().st_mtime) <= created <= observed + 1
                and max(observed, first_seen) - created <= NEW_THREAD_WINDOW):
            return False
    # A later explicit opt-in can adopt this name, unlike a detected rename.
    st.update(protected=True, write_job=None, initial_name=current, awaiting_initial_name=False)
    return True


def capture_initial_name(sid):
    current = local_name(sid)
    if current is not None:
        with state_lock(sid):
            st = load_state(sid)
            if st["awaiting_initial_name"] and not st["disabled"]:
                st.update(initial_name=current, initial_seen_at=time.time(), awaiting_initial_name=False)
                save_state(sid, st)


def observe_submit(sid, prompt):
    path = state_path(sid)
    if not isinstance(prompt, str) or not any(
            c.isprintable() and not c.isspace() for c in prompt):
        return

    # State is replaced atomically. Most submissions need neither a database
    # lookup nor a lock; authoritative rename checks run before fork and write.
    if path.exists():
        if load_state(sid)["awaiting_initial_name"]:
            capture_initial_name(sid)
        return

    observed_at = time.time()
    current = local_name(sid)
    with state_lock(sid):
        if path.exists() or not is_active():
            return
        st = load_state(sid)
        st.update(initial_name=current, observed_at=observed_at, awaiting_initial_name=not current,
                  initial_seen_at=observed_at if current else None)
        save_state(sid, st)


def read_for_write(connections, server, source):
    deadline = server.reset_deadline(DEFAULT_RPC_TIMEOUT)
    for attempt in range(2):
        try:
            return server, server.read_name(source["id"])
        except RpcDisconnected:
            timeout = deadline - time.monotonic()
            if attempt or timeout <= 0:
                raise
            server = connections.enter_context(AppServer(timeout=timeout))


def wait_for_codex_initial_name(sid, job_id, wait_sec):
    """首轮 Codex 内置异步起名可能延迟 20-30 秒落盘，先礼让等待其落盘后再覆盖，避免被反手覆写。"""
    if wait_sec <= 0:
        return
    deadline = time.monotonic() + wait_sec
    while (remaining := deadline - time.monotonic()) > 0:
        if local_name(sid):
            time.sleep(min(0.5, remaining))
            return
        with state_lock(sid):
            if active_job(load_state(sid), job_id) is None:
                return
        time.sleep(min(1.0, remaining))


def write_title(connections, server, source, target, job_id):
    sid = source["id"]
    expected = source.get("name") or None
    with state_lock(sid):
        if not active_job(load_state(sid), job_id):
            return
    server, current = read_for_write(connections, server, source)
    from codex_desktop import available as desktop_available
    with state_lock(sid):
        st = load_state(sid)
        pending = active_job(st, job_id)
        if not pending:
            return
        late_initial = expected is None and not st["last_written"] and bool(current)
        if late_initial and protect_existing_title(st, source, current, config()):
            save_state(sid, st)
            log(event="skip", why="existing title", sid=sid)
            return
        if current != expected and not late_initial:
            # A manual rename applies to every queued review for this session.
            st.update(disabled=True, write_job=None, unconfirmed_name=None)
            save_state(sid, st)
            log(event="disabled", why="renamed before write", sid=sid)
            return
        if late_initial:
            st.update(initial_name=current, initial_seen_at=time.time(), awaiting_initial_name=False)
        changing = target != current
        refresh = not changing and desktop_available() and st["last_channel"] != "desktop"
        if changing:
            st["unconfirmed_name"] = target
        if changing or late_initial:
            save_state(sid, st)

    if changing or refresh:
        # Preserve the intent if the connection drops after Codex stores the name.
        channel = server.set_name(sid, target, pending.get("turn_id"))
        record_commit(sid, job_id, last_written=target, last_channel=channel, unconfirmed_name=None)
        log(event="named" if changing else "refreshed", sid=sid, channel=channel)
    else:
        finish_write(sid, job_id)
        log(event="unchanged", sid=sid)


def generate_for_job(server, sid, pending, cfg):
    job_id = pending["id"]

    def still_needed():
        with state_lock(sid):
            return active_job(load_state(sid), job_id) is not None

    # Wait for any already-started mutation before taking the title snapshot.
    with file_lock(write_lock_path(sid), timeout=WRITE_LOCK_TIMEOUT):
        if not still_needed():
            return None
        source = server.read_thread(sid)
        origin = source.get("source")
        if (source.get("ephemeral") or origin in ("subAgent", "sub_agent", "subagent")
                or isinstance(origin, dict) and any(key in origin for key in ("subAgent", "sub_agent", "subagent"))):
            log(event="skip", sid=sid)
            return None
        current = source.get("name") or None
        with state_lock(sid):
            st = load_state(sid)
            if not active_job(st, job_id):
                return None
            updating_baseline = st["awaiting_initial_name"] or st["unconfirmed_name"] is not None
            if not accept_source_name(st, current):
                save_state(sid, st)
                log(event="disabled", why="renamed before fork", sid=sid)
                return None
            if protect_existing_title(st, source, current, cfg):
                save_state(sid, st)
                log(event="skip", why="existing title", sid=sid)
                return None
            if updating_baseline:
                save_state(sid, st)

    if cfg["generation"] == "local" or "local_title" in pending:
        title = pending.get("local_title")
        return (source, title) if title else None

    prompt = build_prompt(cfg, current)
    model = cfg.get("title_model") or pending.get("model")
    effort = cfg.get("title_effort")
    reply = server.generate_title(
        source,
        pending["turn_id"],
        model,
        prompt,
        still_needed=still_needed,
        effort=effort,
    )
    if reply is None:
        return None
    title = extract_title(reply, current, max_chars=cfg["max_title_chars"], cfg=cfg)
    if not title:
        log(event="skip", why="invalid fork title", sid=sid)
        return None
    return source, title


def run_writer(job):
    cfg = config()
    if not is_active() or not cfg["every"]:
        return
    sid = session_key(job["session_id"])
    job_id = job["job_id"]
    time.sleep(cfg["review_delay_sec"])
    with state_lock(sid):
        st = load_state(sid)
        pending = active_job(st, job_id)
        if not pending or pending.get("started"):
            return
        pending["started"] = True
        save_state(sid, st)

    with ExitStack() as connections:
        try:
            server = connections.enter_context(AppServer(timeout=TITLE_TIMEOUT))
            result = generate_for_job(server, sid, pending, cfg)
        except (BusyError, OSError, RpcError) as exc:
            log(event="fail", why=exc, sid=sid)
            result = None
        if result is None:
            finish_write(sid, job_id)
            return
        source, title = result
        if (source.get("name") or None) is None:
            with state_lock(sid):
                had_written = bool(load_state(sid)["last_written"])
            if not had_written:
                wait_for_codex_initial_name(sid, job_id, cfg.get("first_turn_wait_sec", 35))
        try:
            with file_lock(write_lock_path(sid), timeout=WRITE_LOCK_TIMEOUT):
                write_title(connections, server, source, title, job_id)
        except (BusyError, OSError, RpcError) as exc:
            log(event="fail", why=exc, sid=sid)
        finally:
            finish_write(sid, job_id)


def handle(payload, cfg):
    every = cfg["every"]
    event = payload.get("hook_event_name", "Stop")
    if (not every or event not in ("UserPromptSubmit", "Stop")
            or payload.get("agent_id") or payload.get("parent_thread_id")
            or payload.get("parent_session_id") or payload.get("is_subagent")):
        return
    sid = session_key(payload.get("session_id"))
    turn = payload.get("turn_id")
    if event == "UserPromptSubmit":
        observe_submit(sid, payload.get("prompt"))
        if cfg["generation"] == "local":
            remember_local_prompt(sid, turn, payload.get("prompt"), cfg)
        return
    if payload.get("stop_hook_active", False) is not False:
        return
    if not isinstance(turn, str) or not turn:
        return
    with state_lock(sid):
        st = load_state(sid)
        if st["disabled"] or (st["protected"] and not cfg["allow_existing_titles"]):
            return
        st["protected"] = False
        job_id = None
        observe = False
        if st["seen_turn_id"] == turn or turn in st["recent_turn_ids"]:
            pending = st["write_job"]
            if not pending or pending["turn_id"] != turn or pending.get("spawned", True):
                return
            job_id = pending["id"]
        else:
            local = None
            if cfg["generation"] == "local":
                local = local_result(st, turn, payload, cfg)
                if not local:
                    return
                st["local_topic"] = {"topic": local["topic"], "category": local["category"]}
                if (st.get("local_prompt") or {}).get("turn") in (None, turn):
                    st.pop("local_prompt", None)
            turns = st["turns"] + 1
            if turns == 1 and st["observed_at"] is None:
                st["observed_at"] = time.time()
            st.update(turns=turns, seen_turn_id=turn,
                      recent_turn_ids=[*st["recent_turn_ids"][-63:], turn])
            if turns == 1 and st["initial_name"] is None:
                st["awaiting_initial_name"] = True
            due = cfg["first_turn"] if turns == 1 else turns % every == 0
            if due and is_active():
                job_id = queue_review(st, turn, payload.get("model"))
                st["write_job"]["spawned"] = False
            elif st["write_job"] and not st["write_job"].get("started"):
                # Within the merge window, reuse the scheduled writer's ID.
                # A non-due Stop can improve the snapshot without another fork.
                pending = st["write_job"]
                model = payload.get("model")
                pending.update(turn_id=turn, model=model if isinstance(model, str) and model else None)
                if not pending.get("spawned", True):
                    job_id = pending["id"]
            else:
                observe = st["awaiting_initial_name"]
            if local and st["write_job"] and st["write_job"]["turn_id"] == turn:
                st["write_job"]["local_title"] = local["title"]
            save_state(sid, st)
    if job_id:
        log(event="queued", sid=sid)
        spawn_writer(sid, job_id)
        with state_lock(sid):
            st = load_state(sid)
            pending = st["write_job"]
            if pending and pending["id"] == job_id:
                pending["spawned"] = True
                save_state(sid, st)
    elif observe:
        capture_initial_name(sid)


def main():
    try:
        # Windows console code pages need not be UTF-8, but Hook pipes are.
        raw = getattr(sys.stdin, "buffer", sys.stdin).read()
        if not raw.strip():
            return 0
        payload = json.loads(raw)
        if not isinstance(payload, dict):
            return 0
        if "--write" in sys.argv:
            run_writer(payload)
        else:
            if payload.get("hook_event_name") == "Stop":
                # A successful Stop command emits JSON and never asks Codex
                # to continue the user's turn on behalf of the title writer.
                print("{}")
            if is_active():
                handle(payload, config())
    except Exception as exc:
        log(event="fail", why=exc)
    return 0


if __name__ == "__main__":
    sys.exit(main())
