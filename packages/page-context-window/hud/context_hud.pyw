#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Antigravity / Magpie 桌面边角迷你置顶胶囊 HUD（可选 Windows 伴生悬浮条）。

特性：
- 零第三方依赖，纯 Python 标准库 + Tkinter（GUI 懒加载，支持无头导入与 `--self-test`）。
- 直接尾部增量读取 Magpie 网关 `usage.jsonl` 与 Antigravity `transcript*.jsonl` / Hook `active_state.json`。
- 状态与位置文件统一存放在 `<MAGPIE_CONTEXT_STATE_DIR>`（默认 `~/.config/magpie/context-window`）。
- 区分短暂 IO/文件共享冲突（保留旧显示并自动重试）与已确认空快照（重置 HUD 状态）。
- 支持 64 位 Win32 API 安全签名、多显示器负坐标工作区钳位与智能前台跟随。
"""

from __future__ import annotations

import sys

sys.dont_write_bytecode = True

import atexit
import ctypes
from dataclasses import dataclass
import hashlib
import json
import math
import os
from pathlib import Path
import re
import time
from typing import Any

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{1,127}$")
TRANSCRIPT_NAMES = ("transcript_full.jsonl", "transcript.jsonl")
TAIL_BYTES = 512 * 1024
MAX_DATE_SEC = 8.64e12
LIMIT_PRESETS = [0, 128_000, 200_000, 500_000, 1_000_000, 2_000_000]

DEFAULT_CONFIG: dict[str, Any] = {
    "warn_ratio": 0.75,
    "comfort_tokens": 300_000,
    "model_limits": {
        "claude-sonnet-4-5-1m": 1_000_000,
        "claude-opus-4-1m": 1_000_000,
        "claude": 200_000,
        "gpt-5": 400_000,
        "gpt-4.1": 1_000_000,
        "gpt-4o": 128_000,
        "o3": 200_000,
        "o4": 200_000,
        "codex": 400_000,
        "gemini": 1_000_000,
        "deepseek": 128_000,
        "glm-4": 128_000,
        "glm-5": 200_000,
        "glm": 200_000,
        "kimi": 256_000,
        "qwen": 256_000,
        "default": 200_000,
    },
}

_MUTEX_HANDLE: Any = None
_WIN32_APIS: dict[str, Any] | None = None


@dataclass
class SnapshotResult:
    status: str  # "ok" | "empty" | "error"
    snapshot: dict[str, Any] | None = None
    error: str | None = None
    path: str = ""
    conversation_id: str = ""
    sig: tuple[Any, ...] | None = None


def _require_tk():
    import tkinter as tk  # noqa: PLC0415

    return tk


def is_valid_conv_id(conv_id: str) -> bool:
    if not isinstance(conv_id, str) or not conv_id:
        return False
    if ".." in conv_id or "/" in conv_id or "\\" in conv_id or "\x00" in conv_id:
        return False
    return bool(ID_RE.match(conv_id))


def resolve_home_dir() -> Path:
    for key in ("HOME", "USERPROFILE"):
        val = os.environ.get(key, "").strip()
        if val:
            return Path(val)
    return Path.home()


def get_magpie_config_dir() -> Path:
    override = os.environ.get("MAGPIE_CONFIG_DIR", "").strip()
    if override:
        return Path(override)
    return resolve_home_dir() / ".config" / "magpie"


def get_plugin_state_dir() -> Path:
    override = os.environ.get("MAGPIE_CONTEXT_STATE_DIR", "").strip()
    if override:
        return Path(override)
    return get_magpie_config_dir() / "context-window"


def get_pos_file() -> Path:
    return get_plugin_state_dir() / "hud_pos.json"


def get_pid_file() -> Path:
    return get_plugin_state_dir() / "hud.pid"


def get_usage_file() -> Path:
    return get_magpie_config_dir() / "usage.jsonl"


def get_antigravity_app_data_dir() -> Path:
    env = os.environ.get("ANTIGRAVITY_APP_DATA_DIR", "").strip()
    if env:
        return Path(env)
    home = resolve_home_dir()
    for product in ("antigravity", "antigravity-ide", "antigravity-cli"):
        cand = home / ".gemini" / product
        if (cand / "brain").is_dir():
            return cand
    return home / ".gemini" / "antigravity"


def get_brain_dir() -> Path:
    override = os.environ.get("ANTIGRAVITY_BRAIN_DIR", "").strip()
    if override:
        return Path(override)
    return get_antigravity_app_data_dir() / "brain"


def get_active_state_candidates() -> list[Path]:
    explicit = os.environ.get("ANTIGRAVITY_ACTIVE_STATE", "").strip()
    if explicit:
        return [Path(explicit)]
    candidates: list[Path] = []
    plugin_data = os.environ.get("PLUGIN_DATA", "").strip()
    if plugin_data:
        candidates.append(Path(plugin_data) / "active_state.json")
    candidates.append(
        get_antigravity_app_data_dir() / "plugin_data" / "context-window" / "active_state.json"
    )
    return candidates


def _is_valid_positive_number(val: Any) -> float | None:
    if isinstance(val, bool) or val is None or isinstance(val, (list, dict, tuple, set)):
        return None
    if isinstance(val, str) and not val.strip():
        return None
    try:
        num = float(val)
    except (TypeError, ValueError, OverflowError):
        return None
    if not math.isfinite(num) or num <= 0:
        return None
    return num


def _load_config() -> dict[str, Any]:
    cfg: dict[str, Any] = {
        "warn_ratio": float(DEFAULT_CONFIG["warn_ratio"]),
        "comfort_tokens": int(DEFAULT_CONFIG["comfort_tokens"]),
        "model_limits": dict(DEFAULT_CONFIG["model_limits"]),
    }
    cfg_path = PLUGIN_ROOT / "config.json"
    try:
        if cfg_path.is_file():
            loaded = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                wr = _is_valid_positive_number(loaded.get("warn_ratio"))
                if wr is not None and wr <= 1.0:
                    cfg["warn_ratio"] = wr
                ct = _is_valid_positive_number(loaded.get("comfort_tokens"))
                if ct is not None:
                    cfg["comfort_tokens"] = int(round(ct))
                limits = loaded.get("model_limits")
                if isinstance(limits, dict):
                    for k, v in limits.items():
                        if not isinstance(k, str) or not k:
                            continue
                        num = _is_valid_positive_number(v)
                        if num is not None:
                            cfg["model_limits"][k] = int(round(num))
    except Exception:
        pass
    return cfg


def _resolve_limit(model: str, cfg: dict[str, Any], override: int = 0) -> int:
    ov = _is_valid_positive_number(override)
    if ov is not None:
        return max(1, int(round(ov)))
    lower = str(model or "").lower()
    limits = cfg.get("model_limits") or DEFAULT_CONFIG["model_limits"]
    entries = sorted(
        ((k, v) for k, v in limits.items() if k != "default"),
        key=lambda item: len(str(item[0])),
        reverse=True,
    )
    for k, v in entries:
        if str(k).lower() in lower:
            num = _is_valid_positive_number(v)
            if num is not None:
                return max(1, int(round(num)))
    default_val = _is_valid_positive_number(limits.get("default"))
    return max(1, int(round(default_val))) if default_val is not None else 200_000


def _parse_token_field(val: Any, *, required: bool = False, default: int = 0) -> int | None:
    if val is None:
        return None if required else default
    if isinstance(val, bool) or isinstance(val, (list, dict, tuple, set)):
        return None
    if isinstance(val, str):
        s = val.strip()
        if not s:
            return None if required else default
        val = s
    try:
        num = float(val)
    except (TypeError, ValueError, OverflowError):
        return None
    if not math.isfinite(num) or num < 0:
        return None
    return int(round(num))


def _safe_ratio(numerator: float, denominator: float) -> float:
    try:
        num = float(numerator)
        den = float(denominator)
    except (TypeError, ValueError, OverflowError):
        return 0.0
    if not math.isfinite(num) or not math.isfinite(den) or den <= 0 or num <= 0:
        return 0.0
    return num / den


def _safe_cache_hit_rate(cached: float, prompt: float) -> float:
    return _safe_ratio(cached, prompt)


def compute_bar_heights(values: list[int | float], chart_height: int, min_bar: int = 3) -> list[int]:
    if not values:
        return []
    if chart_height <= 0:
        return [0 for _ in values]
    clean_vals: list[float] = []
    for v in values:
        try:
            fv = float(v)
            clean_vals.append(fv if math.isfinite(fv) and fv > 0 else 0.0)
        except (TypeError, ValueError, OverflowError):
            clean_vals.append(0.0)
    max_t = max(clean_vals)
    if max_t <= 0:
        return [min(min_bar, chart_height) for _ in clean_vals]
    return [
        max(min(min_bar, chart_height), min(chart_height, int((v / max_t) * chart_height)))
        for v in clean_vals
    ]


def fmt_tok(n: int | float) -> str:
    try:
        v_num = float(n)
    except (TypeError, ValueError, OverflowError):
        return "0"
    if not math.isfinite(v_num) or v_num <= 0:
        return "0"
    if v_num >= 1_000_000:
        v = v_num / 1_000_000.0
        return f"{v:.1f}M" if v < 10 else f"{v:.0f}M"
    if v_num >= 1_000:
        v = v_num / 1_000.0
        return f"{v:.1f}K" if v < 100 else f"{v:.0f}K"
    return str(int(round(v_num)))


def _split_jsonl_lines(text: str) -> list[str]:
    return [line.rstrip("\r") for line in text.split("\n")]


def _parse_iso_or_epoch_ts(raw_val: Any, fallback_mtime: float | None = None) -> float | None:
    ts: float | None = None
    if isinstance(raw_val, (int, float)) and not isinstance(raw_val, bool):
        fv = float(raw_val)
        if math.isfinite(fv):
            ts = fv / 1000.0 if abs(fv) > 1e11 else fv
    elif isinstance(raw_val, str):
        s = raw_val.strip()
        if s:
            if re.match(r"^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$", s):
                try:
                    fv = float(s)
                except (TypeError, ValueError, OverflowError):
                    fv = math.nan
                if math.isfinite(fv):
                    ts = fv / 1000.0 if abs(fv) > 1e11 else fv
            else:
                try:
                    from datetime import datetime  # noqa: PLC0415

                    iso = s[:-1] + "+00:00" if s.endswith("Z") else s
                    ts = datetime.fromisoformat(iso).timestamp()
                except Exception:
                    ts = None
    if ts is not None and math.isfinite(ts) and 0 < ts <= MAX_DATE_SEC:
        return ts
    return fallback_mtime


def _validate_transcript_path(raw_path: Any, brain_dir: Path, conv_id: str = "") -> Path | None:
    if not isinstance(raw_path, str) or not raw_path.strip() or "\x00" in raw_path:
        return None
    try:
        cand_real = Path(os.path.realpath(raw_path.strip()))
        root_real = Path(os.path.realpath(str(brain_dir)))
    except Exception:
        return None
    if cand_real.name.lower() not in TRANSCRIPT_NAMES:
        return None

    norm_root = os.path.normcase(str(root_real))
    norm_cand = os.path.normcase(str(cand_real))
    try:
        common = os.path.commonpath([norm_root, norm_cand])
    except ValueError:
        return None
    if common != norm_root or norm_cand == norm_root:
        return None

    try:
        rel = Path(os.path.relpath(norm_cand, norm_root))
    except ValueError:
        return None
    if not rel.parts or rel.parts[0] in ("", ".", ".."):
        return None
    if conv_id and os.path.normcase(rel.parts[0]) != os.path.normcase(conv_id):
        return None
    return cand_real


def _is_allowed_conv_dir(conv_dir: Path, brain_dir: Path) -> bool:
    try:
        cand_real = Path(os.path.realpath(str(conv_dir)))
        root_real = Path(os.path.realpath(str(brain_dir)))
    except Exception:
        return False
    norm_root = os.path.normcase(str(root_real))
    norm_cand = os.path.normcase(str(cand_real))
    try:
        if os.path.commonpath([norm_root, norm_cand]) != norm_root or norm_cand == norm_root:
            return False
        rel = Path(os.path.relpath(norm_cand, norm_root))
    except ValueError:
        return False
    return len(rel.parts) == 1 and os.path.normcase(rel.parts[0]) == os.path.normcase(conv_dir.name)


def _pick_session_transcript(
    conv_dir: Path,
    brain_dir: Path | None = None,
    conv_id: str = "",
) -> Path | None:
    for rel_dir in (Path(".system_generated") / "logs", Path("logs")):
        logs_dir = conv_dir / rel_dir
        full_p: Path | None = logs_dir / "transcript_full.jsonl"
        std_p: Path | None = logs_dir / "transcript.jsonl"
        if brain_dir is not None:
            full_p = _validate_transcript_path(str(full_p), brain_dir, conv_id)
            std_p = _validate_transcript_path(str(std_p), brain_dir, conv_id)
        has_full = full_p is not None and full_p.is_file()
        has_std = std_p is not None and std_p.is_file()
        if has_full and has_std:
            assert full_p is not None and std_p is not None
            try:
                st_full = full_p.stat()
                st_std = std_p.stat()
                if st_std.st_size > 0 and st_std.st_mtime > st_full.st_mtime + 1.0:
                    return std_p
            except OSError:
                pass
            return full_p
        if has_full:
            return full_p
        if has_std:
            return std_p
    return None


def _read_active_state() -> tuple[dict[str, Any] | None, str | None]:
    best: dict[str, Any] | None = None
    best_ts = -1.0
    last_error: str | None = None

    for p in get_active_state_candidates():
        try:
            st = p.stat()
            raw = p.read_text(encoding="utf-8")
            data = json.loads(raw)
        except FileNotFoundError:
            continue
        except (PermissionError, OSError, json.JSONDecodeError) as exc:
            last_error = f"{type(exc).__name__}: {exc}"
            continue

        if isinstance(data, dict):
            ts = _parse_iso_or_epoch_ts(data.get("updatedTs"))
            if ts is None:
                ts = _parse_iso_or_epoch_ts(data.get("updatedAt"))
            if ts is None:
                ts = st.st_mtime if math.isfinite(st.st_mtime) and 0 < st.st_mtime <= MAX_DATE_SEC else 0.0
            if best is None or ts > best_ts:
                best = dict(data)
                best["_normalized_ts"] = ts
                best_ts = ts

    return best, last_error


def _find_active_transcript() -> tuple[tuple[str, Path | None] | None, str | None]:
    brain = get_brain_dir()
    latest_mtime = -1.0
    latest_pair: tuple[str, Path] | None = None
    scan_error: str | None = None

    if brain.is_dir():
        try:
            entries = list(brain.iterdir())
        except (PermissionError, OSError) as exc:
            return None, f"{type(exc).__name__}: {exc}"
        for ent in entries:
            try:
                if not ent.is_dir() or not is_valid_conv_id(ent.name) or not _is_allowed_conv_dir(ent, brain):
                    continue
                tp_raw = _pick_session_transcript(ent, brain_dir=brain, conv_id=ent.name)
                if tp_raw is None:
                    continue
                tp = _validate_transcript_path(str(tp_raw), brain, ent.name)
                if tp is None or not tp.is_file():
                    continue
                st = tp.stat()
                if st.st_mtime > latest_mtime:
                    latest_mtime = st.st_mtime
                    latest_pair = (ent.name, tp)
            except (PermissionError, OSError) as exc:
                scan_error = f"{type(exc).__name__}: {exc}"

    active, active_err = _read_active_state()
    if active_err:
        # active_state.json 发生瞬时读取/解析错误时，绝不默默回退到旧会话，留待下次轮询重试
        return None, (scan_error or active_err)

    if active and is_valid_conv_id(str(active.get("activeConversationId", ""))):
        cid = str(active["activeConversationId"])
        act_ts = float(active.get("_normalized_ts", 0.0))
        if latest_pair is None or act_ts >= latest_mtime - 2.0:
            tp = _validate_transcript_path(active.get("activeTranscriptPath"), brain, cid)
            if tp is None or not tp.is_file():
                sessions = active.get("sessions")
                if isinstance(sessions, dict) and isinstance(sessions.get(cid), dict):
                    tp = _validate_transcript_path(sessions[cid].get("transcriptPath"), brain, cid)
            if tp is None or not tp.is_file():
                cand_dir = brain / cid
                if _is_allowed_conv_dir(cand_dir, brain):
                    cand_tp = _pick_session_transcript(cand_dir, brain_dir=brain, conv_id=cid)
                    tp = _validate_transcript_path(str(cand_tp), brain, cid) if cand_tp is not None else None
                    if tp is not None and not tp.is_file():
                        tp = None
                else:
                    tp = None
            return (cid, tp), scan_error

    if scan_error:
        return None, scan_error
    if latest_pair is not None:
        return latest_pair, None
    return None, None


def _parse_transcript_lines(lines: list[str]) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    last_model = ""
    for line in lines:
        if not line or '"input_tokens"' not in line:
            continue
        try:
            obj = json.loads(line)
        except Exception:
            continue
        if not isinstance(obj, dict) or "input_tokens" not in obj:
            continue
        if obj.get("type") not in ("PLANNER_RESPONSE", "CHECKPOINT"):
            continue

        uncached = _parse_token_field(obj.get("input_tokens"), required=True)
        cached = _parse_token_field(obj.get("cache_read_tokens"), required=False, default=0)
        out_tok = _parse_token_field(obj.get("output_tokens"), required=False, default=0)
        if uncached is None or cached is None or out_tok is None:
            continue

        model_val = obj.get("model")
        if isinstance(model_val, str) and model_val.strip():
            last_model = model_val.strip()

        prompt = uncached + cached
        used = prompt + out_tok
        step_raw = obj.get("step_index")
        step_idx = step_raw if isinstance(step_raw, int) and not isinstance(step_raw, bool) else len(entries) + 1
        entries.append(
            {
                "stepIndex": step_idx,
                "type": obj.get("type"),
                "model": last_model or "auto",
                "usedTokens": used,
                "promptTokens": prompt,
                "uncachedInputTokens": uncached,
                "cacheReadTokens": cached,
                "outputTokens": out_tok,
                "cacheHitRate": _safe_cache_hit_rate(cached, prompt),
            }
        )
    return entries


def parse_transcript_snapshot(conv_id: str, path: Path | None, limit_override: int = 0) -> SnapshotResult:
    if path is None:
        return SnapshotResult(status="empty", conversation_id=conv_id)
    try:
        st = path.stat()
    except FileNotFoundError:
        return SnapshotResult(status="empty", path=str(path), conversation_id=conv_id)
    except (PermissionError, OSError) as exc:
        return SnapshotResult(
            status="error",
            error=f"{type(exc).__name__}: {exc}",
            path=str(path),
            conversation_id=conv_id,
        )

    cfg = _load_config()
    size = st.st_size
    try:
        with path.open("rb") as f:
            if size > TAIL_BYTES:
                f.seek(size - TAIL_BYTES)
                raw = f.read().decode("utf-8", errors="replace")
                lines = _split_jsonl_lines(raw)[1:]
            else:
                raw = f.read().decode("utf-8", errors="replace")
                lines = _split_jsonl_lines(raw)
    except FileNotFoundError:
        return SnapshotResult(status="empty", path=str(path), conversation_id=conv_id)
    except (PermissionError, OSError) as exc:
        return SnapshotResult(
            status="error",
            error=f"{type(exc).__name__}: {exc}",
            path=str(path),
            conversation_id=conv_id,
        )

    entries = _parse_transcript_lines(lines)
    if not entries and size > TAIL_BYTES:
        # 极端情况尾部全是工具输出，全量扫描兜底
        try:
            full_lines = _split_jsonl_lines(path.read_text(encoding="utf-8", errors="replace"))
            entries = _parse_transcript_lines(full_lines)
        except FileNotFoundError:
            return SnapshotResult(status="empty", path=str(path), conversation_id=conv_id)
        except (PermissionError, OSError) as exc:
            return SnapshotResult(
                status="error",
                error=f"{type(exc).__name__}: {exc}",
                path=str(path),
                conversation_id=conv_id,
            )

    if not entries:
        return SnapshotResult(status="empty", path=str(path), conversation_id=conv_id)

    last = entries[-1]
    model = str(last["model"])
    limit_tok = _resolve_limit(model, cfg, limit_override)
    used_tok = int(last["usedTokens"])
    snap = {
        "conversationId": conv_id,
        "transcriptPath": str(path),
        "mtime": st.st_mtime,
        "size": st.st_size,
        "model": model,
        "usedTokens": used_tok,
        "limitTokens": limit_tok,
        "usageRatio": _safe_ratio(used_tok, limit_tok),
        "uncachedInputTokens": last["uncachedInputTokens"],
        "cacheReadTokens": last["cacheReadTokens"],
        "outputTokens": last["outputTokens"],
        "cacheHitRate": last["cacheHitRate"],
        "isPostCheckpoint": last["type"] == "CHECKPOINT",
        "warnRatio": float(cfg.get("warn_ratio", 0.75)),
        "comfortTokens": int(cfg.get("comfort_tokens", 300_000)),
        "recentSteps": entries[-10:],
    }
    return SnapshotResult(
        status="ok",
        snapshot=snap,
        path=str(path),
        conversation_id=conv_id,
        sig=("antigravity", conv_id, st.st_mtime_ns, st.st_size, limit_override),
    )


def read_gateway_usage(cfg: dict[str, Any] | None = None, limit_override: int = 0) -> SnapshotResult:
    p = get_usage_file()
    try:
        st = p.stat()
    except FileNotFoundError:
        return SnapshotResult(status="empty", path=str(p))
    except (PermissionError, OSError) as exc:
        return SnapshotResult(status="error", error=f"{type(exc).__name__}: {exc}", path=str(p))

    size = st.st_size
    if size <= 0:
        return SnapshotResult(status="empty", path=str(p))

    try:
        with p.open("rb") as f:
            start = max(0, size - TAIL_BYTES)
            if start > 0:
                f.seek(start)
            raw = f.read(size - start).decode("utf-8", errors="replace")
            lines = _split_jsonl_lines(raw)
            if start > 0 and lines:
                lines = lines[1:]
    except FileNotFoundError:
        return SnapshotResult(status="empty", path=str(p))
    except (PermissionError, OSError) as exc:
        return SnapshotResult(status="error", error=f"{type(exc).__name__}: {exc}", path=str(p))

    cfg = cfg or _load_config()
    safe_st_mtime = st.st_mtime if math.isfinite(st.st_mtime) and 0 < st.st_mtime <= MAX_DATE_SEC else 0.0
    rows: list[dict[str, Any]] = []
    for line in lines:
        if not line or "{" not in line:
            continue
        try:
            obj = json.loads(line)
        except Exception:
            continue
        if not isinstance(obj, dict):
            continue

        in_tok = _parse_token_field(obj.get("in"), required=False, default=0)
        cache_read = _parse_token_field(obj.get("cache_read"), required=False, default=0)
        cache_write = _parse_token_field(obj.get("cache_write"), required=False, default=0)
        out_tok = _parse_token_field(obj.get("out"), required=False, default=0)
        if in_tok is None or cache_read is None or cache_write is None or out_tok is None:
            continue

        uncached = in_tok + cache_write
        prompt = uncached + cache_read
        used = prompt + out_tok
        if used <= 0:
            continue

        model = str(obj.get("served") or obj.get("model") or obj.get("req") or "unknown")
        agent = str(obj.get("agent") or "gateway")
        parsed_ts = _parse_iso_or_epoch_ts(obj.get("t"))
        ts = parsed_ts if parsed_ts is not None else safe_st_mtime
        rows.append(
            {
                "stepIndex": len(rows) + 1,
                "type": "PLANNER_RESPONSE",
                "agent": agent,
                "model": model,
                "usedTokens": used,
                "promptTokens": prompt,
                "uncachedInputTokens": uncached,
                "cacheReadTokens": cache_read,
                "outputTokens": out_tok,
                "cacheHitRate": _safe_cache_hit_rate(cache_read, prompt),
                "mtime": ts,
            }
        )

    if not rows:
        return SnapshotResult(status="empty", path=str(p))

    last = rows[-1]
    model = str(last["model"])
    limit_tok = _resolve_limit(model, cfg, limit_override)
    used_tok = int(last["usedTokens"])
    conv_id = f"magpie:{last['agent']}"
    snap = {
        "conversationId": conv_id,
        "transcriptPath": str(p),
        "mtime": float(last["mtime"]),
        "size": st.st_size,
        "model": model,
        "usedTokens": used_tok,
        "limitTokens": limit_tok,
        "usageRatio": _safe_ratio(used_tok, limit_tok),
        "uncachedInputTokens": last["uncachedInputTokens"],
        "cacheReadTokens": last["cacheReadTokens"],
        "outputTokens": last["outputTokens"],
        "cacheHitRate": last["cacheHitRate"],
        "isPostCheckpoint": False,
        "warnRatio": float(cfg.get("warn_ratio", 0.75)),
        "comfortTokens": int(cfg.get("comfort_tokens", 300_000)),
        "recentSteps": rows[-10:],
    }
    return SnapshotResult(
        status="ok",
        snapshot=snap,
        path=str(p),
        conversation_id=conv_id,
        sig=("magpie", st.st_mtime_ns, st.st_size, used_tok, limit_override),
    )


def collect_self_test() -> dict[str, Any]:
    cfg = _load_config()
    pair, agy_scan_err = _find_active_transcript()
    if agy_scan_err:
        agy_res = SnapshotResult(status="error", error=agy_scan_err)
    elif pair is not None:
        conv_id, tp = pair
        agy_res = parse_transcript_snapshot(conv_id, tp)
    else:
        agy_res = SnapshotResult(status="empty")

    gw_res = read_gateway_usage(cfg)

    primary_source = "none"
    primary_snap = None
    if gw_res.status == "ok" and agy_res.status == "ok":
        if float(gw_res.snapshot["mtime"]) > float(agy_res.snapshot["mtime"]):
            primary_source = "gateway"
            primary_snap = gw_res.snapshot
        else:
            primary_source = "antigravity"
            primary_snap = agy_res.snapshot
    elif gw_res.status == "ok":
        primary_source = "gateway"
        primary_snap = gw_res.snapshot
    elif agy_res.status == "ok":
        primary_source = "antigravity"
        primary_snap = agy_res.snapshot

    return {
        "ok": primary_snap is not None,
        "source": primary_source,
        "snapshot": primary_snap,
        "paths": {
            "magpieConfigDir": str(get_magpie_config_dir()),
            "pluginStateDir": str(get_plugin_state_dir()),
            "usageFile": str(get_usage_file()),
            "posFile": str(get_pos_file()),
            "pidFile": str(get_pid_file()),
            "brainDir": str(get_brain_dir()),
        },
        "antigravity": {
            "status": agy_res.status,
            "conversationId": agy_res.conversation_id,
            "transcriptPath": agy_res.path,
            "error": agy_res.error,
        },
        "gateway": {
            "status": gw_res.status,
            "path": gw_res.path,
            "error": gw_res.error,
        },
    }


def _init_win32_api() -> dict[str, Any] | None:
    global _WIN32_APIS
    if _WIN32_APIS is not None:
        return _WIN32_APIS
    if os.name != "nt":
        return None
    from ctypes import wintypes  # noqa: PLC0415

    LONG_PTR = ctypes.c_ssize_t
    MONITOR_DEFAULTTONEAREST = 2

    class MONITORINFO(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("rcMonitor", wintypes.RECT),
            ("rcWork", wintypes.RECT),
            ("dwFlags", wintypes.DWORD),
        ]

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    try:
        shcore = ctypes.WinDLL("shcore", use_last_error=True)
    except Exception:
        shcore = None

    user32.GetForegroundWindow.argtypes = []
    user32.GetForegroundWindow.restype = wintypes.HWND

    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowTextW.restype = ctypes.c_int

    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD

    user32.MonitorFromPoint.argtypes = [wintypes.POINT, wintypes.DWORD]
    user32.MonitorFromPoint.restype = wintypes.HMONITOR

    user32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(MONITORINFO)]
    user32.GetMonitorInfoW.restype = wintypes.BOOL

    kernel32.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
    kernel32.CreateMutexW.restype = wintypes.HANDLE

    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL

    if shcore is not None and hasattr(shcore, "SetProcessDpiAwareness"):
        shcore.SetProcessDpiAwareness.argtypes = [ctypes.c_int]
        shcore.SetProcessDpiAwareness.restype = ctypes.c_long

    _WIN32_APIS = {
        "user32": user32,
        "kernel32": kernel32,
        "shcore": shcore,
        "wintypes": wintypes,
        "LONG_PTR": LONG_PTR,
        "MONITORINFO": MONITORINFO,
        "MONITOR_DEFAULTTONEAREST": MONITOR_DEFAULTTONEAREST,
    }
    return _WIN32_APIS


def clamp_window_position(
    x: int,
    y: int,
    width: int,
    height: int,
    work_area: tuple[int, int, int, int],
    margin: int = 8,
) -> tuple[int, int]:
    left, top, right, bottom = work_area
    w = max(1, int(width))
    h = max(1, int(height))
    min_x = left + margin
    max_x = right - w - margin
    min_y = top + margin
    max_y = bottom - h - margin
    clamped_x = min_x if max_x < min_x else max(min_x, min(int(x), max_x))
    clamped_y = min_y if max_y < min_y else max(min_y, min(int(y), max_y))
    return (clamped_x, clamped_y)


def _get_work_area_for_point(x: int, y: int, fallback: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    apis = _init_win32_api()
    if not apis:
        return fallback
    try:
        wintypes = apis["wintypes"]
        user32 = apis["user32"]
        MONITORINFO = apis["MONITORINFO"]
        pt = wintypes.POINT(int(x), int(y))
        hmon = user32.MonitorFromPoint(pt, apis["MONITOR_DEFAULTTONEAREST"])
        if not hmon:
            return fallback
        mi = MONITORINFO()
        mi.cbSize = ctypes.sizeof(MONITORINFO)
        if not user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
            return fallback
        rc = mi.rcWork
        return (int(rc.left), int(rc.top), int(rc.right), int(rc.bottom))
    except Exception:
        return fallback


def _foreground_info() -> tuple[str, int]:
    apis = _init_win32_api()
    if not apis:
        return ("", 0)
    try:
        user32 = apis["user32"]
        wintypes = apis["wintypes"]
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return ("", 0)
        pid = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        buf = ctypes.create_unicode_buffer(256)
        user32.GetWindowTextW(hwnd, buf, 256)
        return (buf.value or "", int(pid.value))
    except Exception:
        return ("", 0)


def _acquire_single_instance() -> bool:
    global _MUTEX_HANDLE
    if os.name != "nt":
        return True
    apis = _init_win32_api()
    if not apis:
        return True
    try:
        kernel32 = apis["kernel32"]
        norm_state = os.path.normcase(os.path.realpath(str(get_plugin_state_dir())))
        digest = hashlib.sha1(norm_state.encode("utf-8")).hexdigest()[:12]
        mutex_name = f"Local\\MagpieContextWindowHud_{digest}"
        ctypes.set_last_error(0)
        handle = kernel32.CreateMutexW(None, False, mutex_name)
        err = ctypes.get_last_error()
        if handle and err == 183:  # ERROR_ALREADY_EXISTS
            kernel32.CloseHandle(handle)
            return False
        if handle:
            _MUTEX_HANDLE = handle
    except Exception:
        pass
    return True


def _write_own_pid_file() -> None:
    try:
        pid_file = get_pid_file()
        pid_file.parent.mkdir(parents=True, exist_ok=True)
        pid_file.write_text(str(os.getpid()), encoding="utf-8")
    except Exception:
        pass


def _remove_own_pid_file() -> None:
    try:
        pid_file = get_pid_file()
        if not pid_file.is_file():
            return
        content = pid_file.read_text(encoding="utf-8").strip()
        if content == str(os.getpid()):
            pid_file.unlink(missing_ok=True)
    except Exception:
        pass


class ContextHudApp:
    def __init__(self) -> None:
        tk = _require_tk()
        self.tk = tk
        self.root = tk.Tk()
        self.root.overrideredirect(True)
        self.root.attributes("-topmost", True)
        self.root.attributes("-alpha", 0.93)
        self.root.configure(bg="#181b22")

        self.smart_hide = False
        self.limit_idx = 0
        self.last_sig: tuple[Any, ...] | None = None
        self.last_snap: dict[str, Any] | None = None
        self.detail_win: Any = None
        self._drag_start = (0, 0)
        self._win_start = (0, 0)
        self._moved = False

        # 主胶囊外框
        self.frame = tk.Frame(
            self.root,
            bg="#181b22",
            highlightbackground="#343b4a",
            highlightthickness=1,
            bd=0,
        )
        self.frame.pack(fill="both", expand=True)

        top = tk.Frame(self.frame, bg="#181b22", padx=10, pady=5)
        top.pack(fill="x")

        self.lbl_icon = tk.Label(
            top, text="🌿", bg="#181b22", fg="#34d399", font=("Segoe UI Emoji", 10)
        )
        self.lbl_icon.pack(side="left", padx=(0, 5))

        self.lbl_main = tk.Label(
            top,
            text="等待对话…",
            bg="#181b22",
            fg="#eef2f7",
            font=("Consolas", 10, "bold"),
        )
        self.lbl_main.pack(side="left")

        self.lbl_cache = tk.Label(
            top,
            text="",
            bg="#181b22",
            fg="#38bdf8",
            font=("Consolas", 9),
        )
        self.lbl_cache.pack(side="right", padx=(8, 0))

        # 底部 3px 进度条
        self.bar_canvas = tk.Canvas(
            self.frame, height=3, bg="#262b36", highlightthickness=0, bd=0
        )
        self.bar_canvas.pack(fill="x", side="bottom")
        self.bar_rect = self.bar_canvas.create_rectangle(0, 0, 0, 3, fill="#34d399", width=0)

        # 右键菜单
        self.menu = tk.Menu(self.root, tearoff=0, bg="#1f232c", fg="#eef2f7", activebackground="#2f3644")
        self.menu.add_command(label="立即刷新", command=self.force_refresh)
        self.menu.add_command(label="复制 /compact", command=self.copy_compact)
        self.menu.add_command(label="切换智能隐身（仅目标前台显示）", command=self.toggle_smart_hide)
        self.menu.add_command(label="重置悬浮窗到右上角", command=self.reset_position)
        self.menu.add_separator()
        self.menu.add_command(label="退出悬浮窗", command=self.quit_app)

        for w in (self.frame, top, self.lbl_icon, self.lbl_main, self.lbl_cache, self.bar_canvas):
            w.bind("<ButtonPress-1>", self._on_press)
            w.bind("<B1-Motion>", self._on_drag)
            w.bind("<ButtonRelease-1>", self._on_release)
            w.bind("<Button-3>", self._on_right_click)

        self._load_position()
        self.root.after(100, self._tick)

    def _primary_work_area(self) -> tuple[int, int, int, int]:
        return (0, 0, self.root.winfo_screenwidth(), self.root.winfo_screenheight())

    def _default_pos(self) -> tuple[int, int]:
        work = _get_work_area_for_point(0, 0, self._primary_work_area())
        return clamp_window_position(work[2] - 295, work[1] + 42, 260, 40, work)

    def _load_position(self) -> None:
        x, y = self._default_pos()
        try:
            pos_file = get_pos_file()
            if pos_file.is_file():
                d = json.loads(pos_file.read_text(encoding="utf-8"))
                if isinstance(d, dict):
                    self.smart_hide = bool(d.get("smart_hide", False))
                    px = int(d.get("x", x))
                    py = int(d.get("y", y))
                    work = _get_work_area_for_point(px, py, self._primary_work_area())
                    x, y = clamp_window_position(px, py, 240, 40, work)
        except Exception:
            pass
        self.root.geometry(f"+{x}+{y}")

    def _save_position(self) -> None:
        try:
            pos_file = get_pos_file()
            pos_file.parent.mkdir(parents=True, exist_ok=True)
            pos_file.write_text(
                json.dumps(
                    {
                        "x": self.root.winfo_x(),
                        "y": self.root.winfo_y(),
                        "smart_hide": self.smart_hide,
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
        except Exception:
            pass

    def reset_position(self) -> None:
        x, y = self._default_pos()
        self.root.geometry(f"+{x}+{y}")
        self._save_position()

    def toggle_smart_hide(self) -> None:
        self.smart_hide = not self.smart_hide
        self._save_position()
        if not self.smart_hide:
            self.root.deiconify()

    def copy_compact(self) -> None:
        self.root.clipboard_clear()
        self.root.clipboard_append("/compact")
        self.lbl_cache.configure(text="已复制!", fg="#34d399")
        self.root.after(1200, self.force_refresh)

    def force_refresh(self) -> None:
        self.last_sig = None
        self._refresh_data()

    def quit_app(self) -> None:
        self._save_position()
        _remove_own_pid_file()
        self.root.destroy()

    def _on_press(self, event: Any) -> None:
        self._drag_start = (event.x_root, event.y_root)
        self._win_start = (self.root.winfo_x(), self.root.winfo_y())
        self._moved = False

    def _on_drag(self, event: Any) -> None:
        dx = event.x_root - self._drag_start[0]
        dy = event.y_root - self._drag_start[1]
        if abs(dx) >= 4 or abs(dy) >= 4:
            self._moved = True
        if self._moved:
            nx, ny = self._win_start[0] + dx, self._win_start[1] + dy
            self.root.geometry(f"+{nx}+{ny}")
            if self.detail_win is not None:
                self._position_detail()

    def _on_release(self, _event: Any) -> None:
        if self._moved:
            self.root.update_idletasks()
            rx, ry = self.root.winfo_x(), self.root.winfo_y()
            rw = max(self.root.winfo_width(), 220)
            rh = max(self.root.winfo_height(), 36)
            work = _get_work_area_for_point(rx, ry, self._primary_work_area())
            cx, cy = clamp_window_position(rx, ry, rw, rh, work)
            if (cx, cy) != (rx, ry):
                self.root.geometry(f"+{cx}+{cy}")
            self._save_position()
        else:
            self._toggle_detail()

    def _on_right_click(self, event: Any) -> None:
        try:
            self.menu.tk_popup(event.x_root, event.y_root)
        finally:
            self.menu.grab_release()

    def _position_detail(self) -> None:
        if self.detail_win is None:
            return
        self.root.update_idletasks()
        self.detail_win.update_idletasks()
        rx = self.root.winfo_x()
        ry = self.root.winfo_y()
        rh = max(self.root.winfo_height(), 36)
        dw = max(self.detail_win.winfo_width(), 272)
        dh = max(self.detail_win.winfo_height(), 140)
        work = _get_work_area_for_point(rx, ry, self._primary_work_area())
        cand_y = ry + rh + 4
        if cand_y + dh + 8 > work[3]:
            above_y = ry - dh - 4
            if above_y >= work[1] + 8:
                cand_y = above_y
        x, y = clamp_window_position(rx, cand_y, dw, dh, work)
        self.detail_win.geometry(f"+{x}+{y}")

    def _toggle_detail(self) -> None:
        tk = self.tk
        if self.detail_win is not None:
            self.detail_win.destroy()
            self.detail_win = None
            return
        win = tk.Toplevel(self.root)
        win.overrideredirect(True)
        win.attributes("-topmost", True)
        win.attributes("-alpha", 0.96)
        win.configure(bg="#1d212a", highlightbackground="#343b4a", highlightthickness=1)
        self.detail_win = win
        self._render_detail()
        self._position_detail()

    def _cycle_limit(self) -> None:
        self.limit_idx = (self.limit_idx + 1) % len(LIMIT_PRESETS)
        self.force_refresh()

    def _render_detail(self) -> None:
        tk = self.tk
        if self.detail_win is None:
            return
        for child in self.detail_win.winfo_children():
            child.destroy()

        snap = self.last_snap
        box = tk.Frame(self.detail_win, bg="#1d212a", padx=12, pady=10, width=272)
        box.pack(fill="both", expand=True)

        if not snap:
            tk.Label(
                box,
                text="暂无活跃会话上下文记录",
                bg="#1d212a",
                fg="#9aa3b2",
                font=("Microsoft YaHei UI", 9),
            ).pack(anchor="w")
        else:
            ratio = _safe_ratio(snap.get("usedTokens", 0), snap.get("limitTokens", 1))
            pct = ratio * 100.0
            tk.Label(
                box,
                text=f"模型: {snap['model']}",
                bg="#1d212a",
                fg="#eef2f7",
                font=("Consolas", 9, "bold"),
            ).pack(anchor="w")
            tk.Label(
                box,
                text=f"占用: {fmt_tok(snap['usedTokens'])} / {fmt_tok(snap['limitTokens'])} ({pct:.1f}%)",
                bg="#1d212a",
                fg="#34d399" if pct < 50 else ("#f59e0b" if pct < 75 else "#f87171"),
                font=("Consolas", 9),
            ).pack(anchor="w", pady=(3, 0))
            tk.Label(
                box,
                text=(
                    f"缓存: {fmt_tok(snap['cacheReadTokens'])} ({snap['cacheHitRate']*100:.0f}%)"
                    f"  新增: {fmt_tok(snap['uncachedInputTokens'])}"
                    f"  输出: {fmt_tok(snap['outputTokens'])}"
                ),
                bg="#1d212a",
                fg="#9aa3b2",
                font=("Microsoft YaHei UI", 8),
            ).pack(anchor="w", pady=(2, 6))

            if snap.get("isPostCheckpoint"):
                tk.Label(
                    box,
                    text="✨ 刚刚执行 /compact，下轮发消息后更新",
                    bg="#1d212a",
                    fg="#c084fc",
                    font=("Microsoft YaHei UI", 8),
                ).pack(anchor="w", pady=(0, 6))

            # 最近 10 步微缩柱状图（已做全零安全保护）
            steps = snap.get("recentSteps", [])
            if steps:
                c = tk.Canvas(box, width=246, height=38, bg="#151820", highlightthickness=0)
                c.pack(pady=(0, 8))
                heights = compute_bar_heights([s.get("usedTokens", 0) for s in steps], chart_height=30, min_bar=3)
                bw = 20
                gap = 4
                for i, (s, bh) in enumerate(zip(steps, heights)):
                    x0 = 6 + i * (bw + gap)
                    color = "#c084fc" if s.get("type") == "CHECKPOINT" else "#34d399"
                    c.create_rectangle(x0, 35 - bh, x0 + bw, 35, fill=color, width=0)

        btn_row = tk.Frame(box, bg="#1d212a")
        btn_row.pack(fill="x")
        preset_lbl = "自动上限" if LIMIT_PRESETS[self.limit_idx] == 0 else fmt_tok(LIMIT_PRESETS[self.limit_idx])
        tk.Button(
            btn_row,
            text=f"上限:{preset_lbl}",
            command=self._cycle_limit,
            bg="#262b36",
            fg="#eef2f7",
            bd=0,
            padx=7,
            pady=3,
            font=("Microsoft YaHei UI", 8),
            cursor="hand2",
        ).pack(side="left", padx=(0, 4))
        tk.Button(
            btn_row,
            text="复制 /compact",
            command=self.copy_compact,
            bg="#262b36",
            fg="#34d399",
            bd=0,
            padx=7,
            pady=3,
            font=("Microsoft YaHei UI", 8),
            cursor="hand2",
        ).pack(side="left", padx=(0, 4))
        tk.Button(
            btn_row,
            text="隐藏" if not self.smart_hide else "常显",
            command=self.toggle_smart_hide,
            bg="#262b36",
            fg="#9aa3b2",
            bd=0,
            padx=7,
            pady=3,
            font=("Microsoft YaHei UI", 8),
            cursor="hand2",
        ).pack(side="left", padx=(0, 4))
        tk.Button(
            btn_row,
            text="退出",
            command=self.quit_app,
            bg="#262b36",
            fg="#f87171",
            bd=0,
            padx=7,
            pady=3,
            font=("Microsoft YaHei UI", 8),
            cursor="hand2",
        ).pack(side="right")

    def _reset_ui_empty(self) -> None:
        self.lbl_icon.configure(fg="#34d399")
        self.lbl_main.configure(text="等待对话…")
        self.lbl_cache.configure(text="", fg="#38bdf8")
        self.bar_canvas.coords(self.bar_rect, 0, 0, 0, 3)
        self.bar_canvas.itemconfig(self.bar_rect, fill="#34d399")
        if self.detail_win is not None:
            self._render_detail()
            self._position_detail()

    def _refresh_data(self) -> None:
        limit_ov = LIMIT_PRESETS[self.limit_idx]
        cfg = _load_config()

        pair, agy_scan_err = _find_active_transcript()
        if agy_scan_err:
            # active_state.json 或目录扫描遇到短暂 IO/解析错误：保留现有 UI 与 last_sig，等待下次轮询重试
            return

        agy_mtime = 0.0
        if pair is not None and pair[1] is not None:
            try:
                agy_mtime = pair[1].stat().st_mtime
            except FileNotFoundError:
                agy_mtime = 0.0
            except (PermissionError, OSError):
                # 短暂共享读锁冲突：保留现有 UI 与 last_sig，等待下次轮询重试
                return

        gw_res = read_gateway_usage(cfg, limit_ov)
        if gw_res.status == "error":
            # 网关文件短暂读取错误时保留当前展示，不缓存错误签名
            return

        gw_mtime = float(gw_res.snapshot["mtime"]) if gw_res.status == "ok" and gw_res.snapshot else 0.0

        chosen: SnapshotResult | None = None
        if gw_res.status == "ok" and gw_mtime > agy_mtime:
            chosen = gw_res
        elif pair is not None:
            conv_id, tp = pair
            chosen = parse_transcript_snapshot(conv_id, tp, limit_ov)
        elif gw_res.status == "ok":
            chosen = gw_res

        if chosen is not None and chosen.status == "error":
            # 明确不更新 self.last_sig，下轮自动重试
            return

        if chosen is None or chosen.status == "empty" or not chosen.snapshot:
            empty_sig = ("empty", limit_ov)
            if empty_sig != self.last_sig:
                self.last_sig = empty_sig
                self.last_snap = None
                self._reset_ui_empty()
            return

        if chosen.sig == self.last_sig:
            return

        snap = chosen.snapshot
        self.last_sig = chosen.sig
        self.last_snap = snap

        ratio = _safe_ratio(snap.get("usedTokens", 0), snap.get("limitTokens", 1))
        pct = ratio * 100.0
        color = "#f87171" if ratio >= snap["warnRatio"] else ("#f59e0b" if ratio >= 0.5 else "#34d399")
        self.lbl_icon.configure(fg=color)
        self.lbl_main.configure(text=f"{fmt_tok(snap['usedTokens'])} / {fmt_tok(snap['limitTokens'])} ({pct:.1f}%)")
        cp_tag = " ✨" if snap.get("isPostCheckpoint") else ""
        self.lbl_cache.configure(text=f"⚡{snap['cacheHitRate']*100:.0f}%{cp_tag}", fg="#c084fc" if cp_tag else "#38bdf8")

        self.root.update_idletasks()
        cw = max(self.bar_canvas.winfo_width(), 220)
        safe_r = min(1.0, max(0.0, ratio))
        fill_w = 0 if snap["usedTokens"] <= 0 else max(2, int(safe_r * cw))
        self.bar_canvas.coords(self.bar_rect, 0, 0, fill_w, 3)
        self.bar_canvas.itemconfig(self.bar_rect, fill=color)

        if self.detail_win is not None:
            self._render_detail()
            self._position_detail()

    def _check_smart_visibility(self) -> None:
        if not self.smart_hide:
            return
        title, fg_pid = _foreground_info()
        if fg_pid and fg_pid == os.getpid():
            return
        lower = title.lower()
        is_target = ("antigravity" in lower) or ("magpie" in lower)
        if title and not is_target:
            if self.root.state() != "withdrawn":
                self.root.withdraw()
                if self.detail_win is not None:
                    self.detail_win.destroy()
                    self.detail_win = None
        else:
            if self.root.state() == "withdrawn":
                self.root.deiconify()

    def _tick(self) -> None:
        self._check_smart_visibility()
        self._refresh_data()
        self.root.after(1200, self._tick)

    def run(self) -> None:
        self.root.mainloop()


def main() -> None:
    if "--self-test" in sys.argv:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        print(json.dumps(collect_self_test(), ensure_ascii=False, indent=2))
        sys.exit(0)

    if not _acquire_single_instance():
        sys.exit(0)

    _write_own_pid_file()
    atexit.register(_remove_own_pid_file)

    apis = _init_win32_api()
    if apis and apis.get("shcore") is not None:
        try:
            apis["shcore"].SetProcessDpiAwareness(1)
        except Exception:
            pass

    app = ContextHudApp()
    app.run()


if __name__ == "__main__":
    main()
