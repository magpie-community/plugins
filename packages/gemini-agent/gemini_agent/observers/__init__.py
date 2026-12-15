"""可降级只读辅助观测器抽象层。

架构硬约束（来自 Gemini 4 Neon + Codex GPT-6.3 Astra max 联合审校）：
- 本层所有插件仅提供「辅助唤醒复查信号」与「诊断/体检证据」；
- 绝不允许基于未精确绑定到 conv_id 的全局日志或缓存波动直接做出终态判决、批准或取消等有副作用操作；
- 任何读取失败、格式升级不兼容或权限不足时，静默返回 degraded/unknown 状态，主链路自动回退纯 AX + 交付文件核验。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class ObserverSignal:
    """单次辅助观测产生的非权威信号。"""

    source: str
    wake_recheck: bool = False
    hints: list[str] = field(default_factory=list)
    metrics: dict[str, Any] = field(default_factory=dict)
    degraded: bool = False
    degrade_reason: str = ""
