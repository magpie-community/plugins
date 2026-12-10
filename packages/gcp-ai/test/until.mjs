import assert from "node:assert/strict"

// until polls check until it holds, and fails only when it still doesn't
// after a deadline: a test waits for the state it is about, never a fixed
// time, which a busy machine can outlast (plugins#2029). The deadline stays
// under bun test's 5s for a whole test.
export async function until(check, what, within = 4000) {
  const deadline = Date.now() + within
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`${what}: not seen within ${within}ms`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
