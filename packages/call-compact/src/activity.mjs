import { updateSession } from "./store.mjs";
import { modelIsSelected } from "./options.mjs";

export function event(state, type, extra = {}, at = new Date().toISOString()) {
  state.events = [...(state.events || []), { type, at, ...extra }].slice(-48);
}

export async function editSession(directory, key, action, value) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("无效的对话标识");
  return updateSession(directory, key, state => {
    if (!state) throw new Error("这个对话的计数记录已不存在");
    const now = new Date().toISOString();
    if (action === "label") {
      if (typeof value !== "string" || value.length > 80) throw new Error("备注请控制在 80 个字符以内");
      state.label = value.trim();
    } else if (action === "reset") {
      state.count = 0;
      state.cycle += 1;
      state.cycleSignals = 0;
      state.turnLimitPending = false;
      state.cycleRecoveries = 0;
      delete state.pendingSummary;
      state.compactionStage = "";
      state.lastResetAt = now;
      state.lastResponse = "manually-reset";
      event(state, "manual-reset", {}, now);
    } else throw new Error("未知的操作");
    // Editing a label does not make an idle conversation look active.
    return state;
  });
}

export function sessionView(state, options, now = Date.now()) {
  const interval = options.interval;
  const localThreshold = options.triggerOnInterval !== false;
  const remaining = localThreshold ? Math.max(0, interval - state.count) : null;
  const tracking = state.version === 2 && options.enabled && modelIsSelected(state.model || "", options);
  let status = "counting";
  if (state.version !== 2) status = "legacy";
  else if (!tracking) status = "paused";
  else if (state.compactionStage === "generating") status = "compacting";
  else if (state.pendingSummary) status = "summary-ready";
  else if (state.compactionStage === "failed") status = "error";
  else if (state.turnLimitPending) status = "turn-limit";
  else if (localThreshold && state.compactionStage === "requested") status = "waiting";
  else if (localThreshold && (state.cycleSignals > 0 || (state.cycleSignals == null && state.lastSignalAt && (!state.lastCompactionAt || state.lastSignalAt > state.lastCompactionAt)))) status = "waiting";
  else if (localThreshold && state.count >= interval) status = "due";
  else if (state.lastResponse === "failed-or-incomplete") status = "error";
  else if (localThreshold && remaining <= Math.max(1, Math.ceil(interval * .1))) status = "near";
  return {
    ...state, interval, remaining, tracking, status,
    active: now - Date.parse(state.lastActivityAt || state.lastRequestAt || state.updatedAt) < 5 * 60 * 1000,
  };
}
