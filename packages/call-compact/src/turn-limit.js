// Only the vendor's specific conversation-turn cap qualifies. Quota, auth,
// rate-limit and other 400 errors must keep their original meaning.
export function isTurnLimit(reply) {
  const error = reply?.error || reply?.response?.error || reply;
  if (error?.code === "session_turn_limit_exceeded" || error?.type === "session_turn_limit_exceeded") return true;
  const message = typeof error?.message === "string" ? error.message : "";
  return /session_turn_limit_exceeded|This conversation has reached 100 model turns|当前会话模型已回复\s*100\s*轮[，,]?\s*达到上限/i.test(message);
}

export function claudeCompactionError(message = "prompt is too long: upstream session_turn_limit_exceeded. Compact the conversation before retrying.") {
  return {
    type: "error",
    error: {
      type: "invalid_request_error",
      message,
    },
  };
}

export const RECOVERY_MARKER = "magpie_call_compact_recovery";

// Codex continues an empty response with end_turn:false. The inflated usage
// makes that continuation compact first. No model text or tool call is made up.
export function codexCompactionSignal(plan) {
  return {
    type: "response.completed",
    response: {
      id: `resp_call_compact_${plan.requestId}`,
      object: "response", status: "completed", end_turn: false, output: [],
      usage: { input_tokens: plan.triggerTokens, output_tokens: 0, total_tokens: plan.triggerTokens },
      metadata: { [RECOVERY_MARKER]: "session_turn_limit_exceeded" },
    },
  };
}
