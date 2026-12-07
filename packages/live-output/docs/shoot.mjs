// Produce docs/light.png and docs/dark.png from a fake OpenCode service, so the
// screenshots show a realistic wall without exposing anyone's real work.
import { chromium } from "/Users/sam5440/code/ac.isam.top/node_modules/playwright/index.mjs"
import { serve } from "/Users/sam5440/code/TempFile/magpie-plugins/packages/live-output/server.mjs"
import { assistantMessage, sessionRow, startFakeService } from "/Users/sam5440/code/TempFile/magpie-plugins/packages/live-output/test/fake-service.mjs"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const fake = startFakeService({ password: "demo" })
await fake.listen()
process.env.OPENCODE_URL = fake.url
process.env.OPENCODE_PASSWORD = fake.password
process.env.LIVE_OUTPUT_DIR = mkdtempSync(join(tmpdir(), "lo-demo-"))

const now = Date.now()
const app = await serve({ port: 0, directory: process.env.LIVE_OUTPUT_DIR, truncate: 300 })
const base = `http://127.0.0.1:${app.port}`

const talk = (id, title, dir, model, agent) => ({
  row: sessionRow({ id, title, directory: dir, model, agent, busy: now, idle: 0 })
})

const a = talk("ses_a", "Refactor the session store", "/Users/me/code/site", "claude-sonnet-4.5", "build")
const b = talk("ses_b", "Explain the parser", "/Users/me/code/parser", "gpt-5-codex", "build")
const c = talk("ses_c", "Fix the flaky login test", "/Users/me/code/api", "group/ds-all", "build")

fake.setSessions([a.row, b.row, c.row])
await app.tracker.poll({ seeds: false })

const ev = (type, data) => fake.push({ type, data })

// --- conversation a: writing prose, with a tool earlier in the turn
ev("session.step.started", { sessionID: "ses_a", agent: "build", model: { id: "claude-sonnet-4.5", providerID: "anthropic" }, started: now - 40_000 })
ev("session.tool.input.started", { sessionID: "ses_a", id: "t1", name: "read" })
ev("session.tool.input.ended", { sessionID: "ses_a", id: "t1", text: JSON.stringify({ filePath: "src/store/session.ts" }) })
ev("session.tool.success", { sessionID: "ses_a", id: "t1", metadata: { status: "completed" } })
ev("session.tool.input.started", { sessionID: "ses_a", id: "t2", name: "grep" })
ev("session.tool.input.ended", { sessionID: "ses_a", id: "t2", text: JSON.stringify({ pattern: "loadSession\\(" }) })
ev("session.tool.success", { sessionID: "ses_a", id: "t2", metadata: { status: "completed" } })
ev("session.text.started", { sessionID: "ses_a", assistantMessageID: "ma", ordinal: 0 })
for (const chunk of [
  "The store loads the same record twice: once in ",
  "`loadSession` and again when the route hydrates. ",
  "I will keep one read and pass the value down, so the ",
  "second lookup disappears and the cache key stays stable."
]) {
  ev("session.text.delta", { sessionID: "ses_a", assistantMessageID: "ma", ordinal: 0, delta: chunk })
}

// --- conversation b: thinking
ev("session.step.started", { sessionID: "ses_b", agent: "build", model: { id: "gpt-5-codex", providerID: "openai" }, started: now - 12_000 })
ev("session.reasoning.started", { sessionID: "ses_b", assistantMessageID: "mb", ordinal: 0 })
for (const chunk of [
  "The grammar has two places that accept an identifier, ",
  "so the ambiguity is in the lookahead, not the tokenizer. ",
  "Let me trace where the second one is reachable."
]) {
  ev("session.reasoning.delta", { sessionID: "ses_b", assistantMessageID: "mb", ordinal: 0, delta: chunk })
}

// --- conversation c: running a tool
ev("session.step.started", { sessionID: "ses_c", agent: "build", model: { id: "group/ds-all", providerID: "magpie" }, started: now - 70_000 })
ev("session.tool.input.started", { sessionID: "ses_c", id: "t3", name: "shell" })
ev("session.tool.input.ended", { sessionID: "ses_c", id: "t3", text: JSON.stringify({ command: "bun test test/login.test.ts --rerun-each 20" }) })
ev("session.tool.called", { sessionID: "ses_c", id: "t3", input: { command: "bun test test/login.test.ts --rerun-each 20" }, executed: false })

// let the tracker take them in
await Bun.sleep(900)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 })
await page.goto(base + "/?theme=light&embed=1", { waitUntil: "load" })
await page.waitForTimeout(2200)
await page.screenshot({ path: "/Users/sam5440/code/TempFile/magpie-plugins/packages/live-output/docs/light.png" })

await page.emulateMedia({ colorScheme: "dark" })
await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"))
await page.waitForTimeout(700)
await page.screenshot({ path: "/Users/sam5440/code/TempFile/magpie-plugins/packages/live-output/docs/dark.png" })

console.log(
  JSON.stringify(
    await page.evaluate(() => ({
      cards: document.querySelectorAll(".card").length,
      sub: document.getElementById("sub").textContent,
      conn: document.getElementById("conn-text").textContent
    }))
  )
)

await browser.close()
await app.tracker.stop()
// The live page holds an open SSE response, so close() alone never settles.
app.server.closeAllConnections?.()
await new Promise((r) => app.server.close(r))
await fake.close()
process.exit(0)
// The fake service keeps its SSE subscribers open, which holds the loop; the
// screenshots are on disk by now, so exit rather than wait for a clean drain.
process.exit(0)
