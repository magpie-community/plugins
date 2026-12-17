// Produce docs/light.png and docs/dark.png from a fake OpenCode service, so the
// screenshots show a realistic wall without exposing anyone's real work.
import { chromium } from "/Users/sam5440/code/ac.isam.top/node_modules/playwright/index.mjs"
import { serve } from "/Users/sam5440/code/TempFile/projects/magpie-plugins/packages/live-output/server.mjs"
import { assistantMessage, sessionRow, startFakeService } from "/Users/sam5440/code/TempFile/projects/magpie-plugins/packages/live-output/test/fake-service.mjs"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const fake = startFakeService({ password: "demo" })
await fake.listen()
process.env.OPENCODE_URL = fake.url
process.env.OPENCODE_PASSWORD = fake.password
process.env.LIVE_OUTPUT_DIR = mkdtempSync(join(tmpdir(), "lo-demo-"))

const now = Date.now()
// The default: show everything.
const app = await serve({ port: 0, directory: process.env.LIVE_OUTPUT_DIR, truncate: 0 })
const base = `http://127.0.0.1:${app.port}`

const talk = (id, title, dir, model, agent, busy) => ({
  row: sessionRow({ id, title, directory: dir, model, agent, busy: busy || now, idle: 0 })
})

const a = talk("ses_a", "Refactor the session store", "/Users/me/code/site", "claude-sonnet-4.5", "build", now - 200_000)
const b = talk("ses_b", "Explain the parser", "/Users/me/code/parser", "gpt-5-codex", "build", now - 90_000)
const c = talk("ses_c", "Fix the flaky login test", "/Users/me/code/api", "group/ds-all", "build", now - 40_000)

fake.setSessions([a.row, b.row, c.row])
await app.tracker.poll({ seeds: false })

const ev = (type, data) => fake.push({ type, data })

// The user's own prompt, so the card shows what was asked.
const ask = (sessionID, inboxID, text) =>
  ev("session.inbox.delivered", { sessionID, inboxID, item: { type: "user", payload: { text } } })

// --- conversation a: asked, read two files, now writing prose
ask("ses_a", "i1", "The session store reads the same record twice on every request. Can you find where and fix it?")
ev("session.step.started", { sessionID: "ses_a", agent: "build", model: { id: "claude-sonnet-4.5", providerID: "anthropic" }, started: now - 190_000 })
ev("session.reasoning.started", { sessionID: "ses_a", assistantMessageID: "ma", ordinal: 0 })
for (const chunk of [
  "Two lookups: one in loadSession, and one when the route hydrates ",
  "from the same row. Keeping the first and passing the value down ",
  "removes the second round trip."
]) {
  ev("session.reasoning.delta", { sessionID: "ses_a", assistantMessageID: "ma", ordinal: 0, delta: chunk })
}
ev("session.reasoning.ended", { sessionID: "ses_a", assistantMessageID: "ma", ordinal: 0, text: "Two lookups: one in loadSession, and one when the route hydrates from the same row. Keeping the first and passing the value down removes the second round trip." })
ev("session.tool.input.started", { sessionID: "ses_a", id: "t1", name: "grep" })
ev("session.tool.input.ended", { sessionID: "ses_a", id: "t1", text: JSON.stringify({ pattern: "loadSession\\(" }) })
ev("session.tool.success", {
  sessionID: "ses_a",
  id: "t1",
  metadata: { status: "completed" },
  content: [{ type: "text", text: "src/store/session.ts:14:export async function loadSession(id: string)\nsrc/routes/page.ts:62:  const row = await loadSession(id)" }]
})
ev("session.text.started", { sessionID: "ses_a", assistantMessageID: "ma", ordinal: 0 })
for (const chunk of [
  "The store loads the same record twice: once in ",
  "`loadSession` and again when the route hydrates. ",
  "I will keep one read and pass the value down, so the ",
  "second lookup disappears and the cache key stays stable."
]) {
  ev("session.text.delta", { sessionID: "ses_a", assistantMessageID: "ma", ordinal: 0, delta: chunk })
}

// --- conversation b: asked, thinking, and a patch it just wrote
ask("ses_b", "i2", "Why does `a b c` parse but `a b c d` fail? Point at the exact rule.")
ev("session.step.started", { sessionID: "ses_b", agent: "build", model: { id: "gpt-5-codex", providerID: "openai" }, started: now - 85_000 })
ev("session.reasoning.started", { sessionID: "ses_b", assistantMessageID: "mb", ordinal: 0 })
for (const chunk of [
  "The grammar has two places that accept an identifier, ",
  "so the ambiguity is in the lookahead, not the tokenizer. ",
  "Let me trace where the second one is reachable."
]) {
  ev("session.reasoning.delta", { sessionID: "ses_b", assistantMessageID: "mb", ordinal: 0, delta: chunk })
}
ev("session.tool.input.started", { sessionID: "ses_b", id: "t2", name: "edit" })
ev("session.tool.input.ended", { sessionID: "ses_b", id: "t2", text: JSON.stringify({ filePath: "src/grammar/expr.ts" }) })
ev("session.tool.success", {
  sessionID: "ses_b",
  id: "t2",
  metadata: {
    status: "completed",
    files: [
      {
        filePath: "src/grammar/expr.ts",
        patch: "--- src/grammar/expr.ts\n+++ src/grammar/expr.ts\n@@ -31,7 +31,7 @@\n-  if (peek(tok).kind === \"ident\") return parseCall()\n+  if (peek(tok).kind === \"ident\" && peek(tok, 1).kind === \"lparen\") return parseCall()\n"
      }
    ]
  }
})

// --- conversation c: asked, and a test run still going
ask("ses_c", "i3", "This login test fails about one run in fifty. Find the flake.")
ev("session.step.started", { sessionID: "ses_c", agent: "build", model: { id: "group/ds-all", providerID: "magpie" }, started: now - 38_000 })
ev("session.tool.input.started", { sessionID: "ses_c", id: "t3", name: "shell" })
ev("session.tool.input.ended", { sessionID: "ses_c", id: "t3", text: JSON.stringify({ command: "bun test test/login.test.ts --rerun-each 50" }) })
ev("session.tool.called", { sessionID: "ses_c", id: "t3", input: { command: "bun test test/login.test.ts --rerun-each 50" }, executed: true })
ev("session.tool.progress", {
  sessionID: "ses_c",
  id: "t3",
  metadata: { output: "login.test.ts:\n✓ signs in (12ms)\n✓ signs in (9ms)\n✓ rejects a bad password (7ms)\n✗ keeps the session after a reload (31ms)\n  expected 1 session, got 0" }
})

// let the tracker take them in
await Bun.sleep(900)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1180, height: 800 }, deviceScaleFactor: 2 })
await page.goto(base + "/?theme=light&embed=1", { waitUntil: "load" })
await page.waitForTimeout(2200)
await page.screenshot({ path: "/Users/sam5440/code/TempFile/projects/magpie-plugins/packages/live-output/docs/light.png" })

await page.emulateMedia({ colorScheme: "dark" })
await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"))
await page.waitForTimeout(700)
await page.screenshot({ path: "/Users/sam5440/code/TempFile/projects/magpie-plugins/packages/live-output/docs/dark.png" })

console.log(
  JSON.stringify(
    await page.evaluate(() => ({
      cards: document.querySelectorAll(".card").length,
      parts: document.querySelectorAll(".part").length,
      kinds: [...new Set([...document.querySelectorAll(".part")].map((e) => e.className))],
      sub: document.getElementById("sub").textContent,
      conn: document.getElementById("conn-text").textContent,
      trunc: document.getElementById("truncate-n").textContent
    }))
  )
)

await browser.close()
await app.tracker.stop()
// The live page holds an open SSE response, so close() alone never settles.
app.server.closeAllConnections?.()
await new Promise((r) => app.server.close(r))
await fake.close()
// The fake service keeps its SSE subscribers open, which holds the loop; the
// screenshots are on disk by now, so exit rather than wait for a clean drain.
process.exit(0)
