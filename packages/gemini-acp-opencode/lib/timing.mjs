// Only fixed stage names and elapsed milliseconds. No model, account,
// conversation, error, prompt or tool data goes to the host's stderr.
export const TIMING_PREFIX = "[google-ai-plan] timing"

export function measureStages() {
  const started = performance.now()
  const ms = {}
  let last = started
  const mark = stage => {
    const now = performance.now()
    ms[stage] = Math.round((now - last) * 10) / 10
    last = now
  }
  const finish = () => ({ ...ms, total: Math.round((last - started) * 10) / 10 })
  return { mark, finish }
}

export function requestTiming() {
  if (process.env.OPENCODE_ACP_TIMINGS !== "1") return null
  const { mark, finish } = measureStages()
  return {
    mark,
    report(kind) {
      mark("firstEvent")
      console.error(TIMING_PREFIX, JSON.stringify({ kind, ms: finish() }))
    },
  }
}
