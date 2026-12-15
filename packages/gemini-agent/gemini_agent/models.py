"""核心数据模型、状态枚举与退出码定义。"""
from __future__ import annotations

from dataclasses import dataclass, field, asdict
from enum import Enum, IntEnum
from typing import Any, Optional


class ExitCode(IntEnum):
    """统一 CLI / 调度器退出码约定。"""

    OK = 0
    INTERNAL_ERROR = 1
    INVALID_ARGS = 2
    MISSING_ACCESSIBILITY = 10
    APP_UNAVAILABLE = 11
    STRICT_BACKGROUND_BLOCKED = 12
    UNMOUNTED_OR_NO_SLOT = 13
    SEND_FAILED = 14
    HELPER_BUILD_OR_EXEC_ERROR = 15
    SUBMISSION_UNKNOWN = 16
    WAITING_APPROVAL = 17
    SLOT_UNHEALTHY_OR_QUARANTINED = 18
    CONVERSATION_LOST = 19
    ACCOUNT_AMBIGUOUS = 20
    CIRCUIT_OPEN = 21
    RATE_LIMITED = 22
    WORKTREE_ERROR = 23
    CALLER_FORBIDDEN = 24
    TIMEOUT = 124
    CANCELLED = 130


class RunPolicy(str, Enum):
    """UI 交互边界策略。"""

    STRICT_BACKGROUND = "strict-background"
    EXPLICIT_SETUP = "explicit-setup"


class ToolApprovalMode(str, Enum):
    """工具确认策略：默认全人工，可选私有状态目录白名单。"""

    MANUAL = "manual"
    ALLOWLIST = "allowlist"


class IsolationMode(str, Enum):
    """工作区隔离策略。"""

    NONE = "none"
    WORKTREE = "worktree"


class AccountResolutionState(str, Enum):
    """多账号识别三态，绝不静默合并多账号书签。"""

    RESOLVED = "resolved"
    SINGLE_ACCOUNT_VERIFIED = "single_account_verified"
    AMBIGUOUS_OR_MISSING = "ambiguous_or_missing"


class SlotState(str, Enum):
    """会话槽位完整生命周期状态。"""

    INITIALIZING = "initializing"
    AVAILABLE = "available"
    LEASED = "leased"
    RESERVED = "reserved"
    QUARANTINED = "quarantined"
    RETIRED = "retired"
    UNKNOWN = "unknown"


class TaskState(str, Enum):
    """任务状态机。"""

    QUEUED = "queued"
    DISPATCHING = "dispatching"
    SUBMISSION_UNKNOWN = "submission_unknown"
    RUNNING = "running"
    WAITING_APPROVAL = "waiting_approval"
    COMPLETED = "completed"
    PARTIAL = "partial"
    FAILED = "failed"
    CANCELLED = "cancelled"
    TIMED_OUT = "timed_out"

    @property
    def is_terminal(self) -> bool:
        return self in {
            TaskState.COMPLETED,
            TaskState.PARTIAL,
            TaskState.FAILED,
            TaskState.SUBMISSION_UNKNOWN,
            TaskState.CANCELLED,
            TaskState.TIMED_OUT,
        }


class ConversationBadge(str, Enum):
    """对齐 Gemini.app v1.153 Mach-O 枚举的五种徽标态及显式未知/空态。"""

    UNREAD = "unread"
    IN_PROGRESS = "inProgress"
    PENDING_SEND = "pendingSend"
    NEEDS_ATTENTION = "needsAttention"
    FAILED = "failed"
    NONE = "none"
    UNKNOWN = "unknown"


@dataclass
class SlotRecord:
    account_alias: str
    conv_id: str
    canonical_mount: str
    canonical_project: str
    state: SlotState
    turns: int = 0
    lease_epoch: int = 0
    active_task_id: str = ""
    owner_caller_id: str = ""
    reserved_until: float = 0.0
    quarantine_reason: str = ""
    created_at: float = 0.0
    updated_at: float = 0.0
    display_name: str = ""

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["state"] = self.state.value
        return d


@dataclass
class TaskRecord:
    task_id: str
    attempt_id: str
    caller_id: str
    account_alias: str
    canonical_mount: str
    canonical_project: str
    conv_id: str = ""
    lease_epoch: int = 0
    parent_task_id: str = ""
    isolation_mode: IsolationMode = IsolationMode.NONE
    worktree_path: str = ""
    base_commit: str = ""
    worktree_preserved: bool = False
    ipc_dir: str = ""
    ipc_inside_repo: bool = False
    result_snapshot_path: str = ""
    patch_snapshot_path: str = ""
    state: TaskState = TaskState.QUEUED
    protocol_delivered: bool = False
    quality_passed: Optional[bool] = None
    exit_code: int = 0
    error: str = ""
    timeout_sec: float = 900.0
    reserve_sec: float = 0.0
    tool_approval_mode: ToolApprovalMode = ToolApprovalMode.MANUAL
    waiting_tool_name: str = ""
    created_at: float = 0.0
    started_at: float = 0.0
    finished_at: float = 0.0
    deadline_at: float = 0.0
    metadata: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["isolation_mode"] = self.isolation_mode.value
        d["state"] = self.state.value
        d["tool_approval_mode"] = self.tool_approval_mode.value
        return d


@dataclass
class GuardrailDecision:
    allowed: bool
    reason: str = ""
    exit_code: ExitCode = ExitCode.OK
    retry_after_sec: float = 0.0
    snapshot: dict[str, Any] = field(default_factory=dict)
