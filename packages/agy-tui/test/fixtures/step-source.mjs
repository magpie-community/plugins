// Fake stepSource for stream encoder tests.
// fakeSteps(events, { delayMs }) yields the given events in order; a function in the list is awaited
// so a test can block or throw at that point.
import { Refusal } from "../../refusal.mjs"

export async function* fakeSteps(events, { delayMs = 0 } = {}) {
  for (const event of events) {
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs))
    if (typeof event === "function") {
      const more = await event()
      if (more) yield more
      continue
    }
    yield event
  }
}

export const SCRIPTS = {
  text: [
    { kind: "text", delta: "Hello" },
    { kind: "text", delta: ", world." },
    { kind: "usage", input: 120, cacheRead: 40, cacheWrite: 0, output: 5, state: "observed" },
    { kind: "end", stop: "end_turn" },
  ],
  thinkingThenText: [
    { kind: "thinking", delta: "Let me think." },
    { kind: "text", delta: "Done." },
    { kind: "usage", input: 10, cacheRead: 0, cacheWrite: 0, output: 3, state: "observed" },
    { kind: "end", stop: "end_turn" },
  ],
  toolBatch: [
    { kind: "text", delta: "Patching." },
    {
      kind: "tools",
      calls: [
        { id: "call_1", name: "apply_patch", input: { input: "*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new  \n*** End Patch\n" } },
        { id: "call_2", name: "exec_command", input: { cmd: "git diff", yield_time_ms: 1000 } },
      ],
    },
    { kind: "usage", input: 200, cacheRead: 0, cacheWrite: 0, output: 30, state: "observed" },
    { kind: "end", stop: "tool_use" },
  ],
  usageUnavailable: [
    { kind: "text", delta: "ok" },
    { kind: "usage", input: 0, cacheRead: 0, cacheWrite: 0, output: 0, state: "unavailable" },
    { kind: "end", stop: "end_turn" },
  ],
  // fails after the stream has started: must become an SSE error frame, never a success stop
  errorAfterStart: [
    { kind: "text", delta: "partial" },
    { kind: "error", refusal: new Refusal(502, "agy terminal exited") },
  ],
}

// fails before any event: must become an HTTP error response (status + headers kept)
export const failBeforeStart = (refusal = new Refusal(429, "quota exhausted")) => [() => { throw refusal }]
