// magpie's web search through agy's own search_web (Kayphoon, magpie#7632):
// a session of an agent whose one tool is search_web, the pages read from
// the step output agy keeps, the turn cancelled once the search is done.
// search-web-output.txt is a real agy 1.5.17 step output, as it was written.
//
// bun test ./web-search.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createBridgeKit } from "./testkit.mjs"

const OUTPUT = fs.readFileSync(new URL("./search-web-output.txt", import.meta.url), "utf8")
const OFFERED = [
  ["gemini-4-neon-high", "Gemini 4 Neon (High)"],
  ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"],
  ["gemini-3.8-flash-low", "Gemini 3.8 Flash (Low)"],
]

async function withKit(fn, options = {}) {
  const kit = await createBridgeKit({ initialAgyModel: "gemini-4-neon-high", offeredModels: OFFERED, ...options })
  try { return await fn(kit) } finally { await kit.dispose() }
}

// where the agy a spawn ran keeps a session's steps
function stepsOf(spawn, sessionId) {
  const i = spawn.args.indexOf("--gemini-dir")
  const base = i >= 0 ? path.join(spawn.args[i + 1], "antigravity-cli") : path.join(spawn.env.HOME, ".gemini", "antigravity-cli")
  return path.join(base, "brain", sessionId, ".system_generated", "steps")
}

// agy's search: the call, its output on disk, the call done; then the turn
// waits, as agy's model would go on to answer, until it is cancelled
function searches(kit, output = OUTPUT, seen = {}) {
  kit.defaultPrompt = async (agent) => {
    const spawn = kit.acpSpawns.at(-1)
    seen.agent = fs.readFileSync(path.join(spawn.cwd, "AGENTS.md"), "utf8")
    seen.hooks = JSON.parse(fs.readFileSync(path.join(spawn.cwd, ".agents", "hooks.json"), "utf8"))
    seen.agentDefinition = fs.existsSync(path.join(spawn.cwd, ".agents", "agents"))
    seen.home = spawn.env.HOME
    agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", name: "search_web", args: { query: "q" }, status: "in_progress", kind: "search" })
    const dir = path.join(stepsOf(spawn, agent.sessionId), "2")
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "output.txt"), output)
    agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", name: "search_web", status: "completed", kind: "search" })
    await agent.waitCancel()
    return { stopReason: "cancelled" }
  }
  return seen
}

test("the plugin gives magpie a web search that signs in as agy-cli", async () => {
  await withKit(async (kit) => {
    const def = kit.plugin.search?.agy
    assert.equal(def?.auth, "agy-cli")
    assert.equal(typeof def?.execute, "function")
  })
})

test("a search is agy's search_web, its pages read from the step output", async () => {
  await withKit(async (kit) => {
    const seen = searches(kit)
    const pages = await kit.plugin.search.agy.execute({ query: "opencode plugin hooks", count: 3 }, {})
    assert.deepEqual(pages.map((p) => p.title), ["boot.dev", "symposium.dev", "open-code.ai"])
    for (const p of pages) {
      assert.match(p.url, /^https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\//)
      assert.ok(p.text, `${p.title} has no text`)
      assert.doesNotMatch(p.text, /\[\d+\]/)
    }
    // open-code.ai is cited once, on the line about Plugin definitions; boot.dev
    // has its own lines, not every line of a summary citing many
    assert.match(pages[2].text, /Plugin definitions/)
    assert.doesNotMatch(pages[0].text, /Plugin definitions/)
    // the one tool, asked for the query as it is, planned on the lightest Flash
    // on agy's default agent: the instructions a rule, search_web the one tool its gate lets through
    assert.match(seen.agent, /^Call search_web once with the user's query, as it is\. Then stop\./)
    assert.equal(seen.agentDefinition, false)
    assert.match(seen.hooks["tool-gate"].PreToolUse[0].hooks[0].command, /tool-gate\.mjs' 'search_web'$/)
    const spawn = kit.acpSpawns.at(-1)
    assert.equal(spawn.args[0], "acp")
    assert.ok(!spawn.args.includes("--agent"))
    assert.ok(!spawn.args.includes("--add-dir"))
    assert.ok(!spawn.args.includes("--dangerously-skip-permissions"))
    assert.deepEqual(kit.setModels, ["gemini-3.8-flash-low"])
    const prompt = kit.acpLog.find((e) => e.method === "session/prompt")
    assert.equal(prompt.params.prompt[0].text, "search_web: opencode plugin hooks")
    // the model writes no answer: the turn is cancelled once the search is in
    assert.ok(kit.acpLog.some((e) => e.method === "session/cancel"))
    // the agy is gone, and its folder
    assert.ok(spawn.child.closed || spawn.child.killed)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(fs.existsSync(spawn.cwd), false)
  })
})

test("an account's search runs in that account's agy", async () => {
  await withKit(async (kit) => {
    const seen = searches(kit)
    await kit.plugin.search.agy.execute({ query: "x" }, { getAuth: async () => ({ type: "oauth", metadata: { agyHome: "accountb1" } }) })
    assert.notEqual(seen.home, kit.home)
    assert.match(seen.home, /accountb1/)
  })
})

test("a turn that searched nothing is an error, not an empty list", async () => {
  await withKit(async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text("I can't search")
      return { stopReason: "end_turn" }
    }
    await assert.rejects(kit.plugin.search.agy.execute({ query: "x" }, {}), /didn't search the web/)
  })
})

// plugins#1361: an account whose quota is used up ends the turn on agy's
// notice without searching. Said as a plain error, magpie asked no other
// account; with 429 it rests this one and searches with the next.
test("a turn that ended on the account's quota notice is a 429, not \"didn't search\"", async () => {
  await withKit(async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text("\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h18m40s.\n")
      return { stopReason: "end_turn" }
    }
    const error = await kit.plugin.search.agy.execute({ query: "x" }, {}).then(() => null, (e) => e)
    assert.equal(error?.status, 429)
    assert.match(error.message, /Individual quota reached/)
    assert.equal(error.retryAfter, String(1 * 3600 + 18 * 60 + 40))
  })
})

// plugins#2371 (yowynn): agy's newer wording of the third-party ending, as
// the issue gives it, is the same 429 with its reset
test("a turn that ended on agy's 5-hour third-party usage limit notice is a 429 with its reset", async () => {
  await withKit(async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text("\n⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 4h46m34s.\n")
      return { stopReason: "end_turn" }
    }
    const error = await kit.plugin.search.agy.execute({ query: "x" }, {}).then(() => null, (e) => e)
    assert.equal(error?.status, 429)
    assert.match(error.message, /5-hour third-party usage limit reached/)
    assert.equal(error.retryAfter, String(4 * 3600 + 46 * 60 + 34))
  })
})

// plugins#2730: agy 1.6.0's plan quota ending, the issue's words, with
// the link and Error ID agy may write under it: the same 429 with its reset
test("a turn that ended on agy 1.6.0's plan quota notice is a 429 with its reset", async () => {
  for (const tail of ["", "Add AI credits:\nhttps://antigravity.google/g1-credits?utm_source=antigravity_cli\nError ID: 0f3c-redacted\n"]) {
    await withKit(async (kit) => {
      kit.defaultPrompt = async (agent) => {
        await agent.text("\n⚠ You've reached your Google AI Ultra quota limit. Resets 4:26 AM.\n" + tail)
        return { stopReason: "end_turn" }
      }
      const error = await kit.plugin.search.agy.execute({ query: "x" }, {}).then(() => null, (e) => e)
      assert.equal(error?.status, 429, String(error?.message))
      assert.match(error.message, /You've reached your Google AI Ultra quota limit\. Resets 4:26 AM\. \(individual quota reached\)/)
      assert.doesNotMatch(error.message, /Add AI credits|Error ID/)
      const now = kit.clock.now()
      const cur = new Date(now)
      let target = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate(), 4, 26, 0, 0)
      if (target.getTime() <= now) target = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1, 4, 26, 0, 0)
      assert.equal(error.retryAfter, String(Math.ceil((target.getTime() - now) / 1000)))
    })
  }
})

// The model answering the query itself, about an error, is not agy's
// notice: only a line of its own that starts with "⚠ " and ends the reply is
test("a turn whose answer is about signing in or quota is still \"didn't search\"", async () => {
  for (const text of [
    "That message means you are not logged in to the GitHub CLI. Run `gh auth login`.",
    "A gRPC RESOURCE_EXHAUSTED error (code 429) means the server's quota was used up.",
    "Before you start:\n⚠ Please sign in to GitHub first.\nThen run gh pr list.",
  ]) {
    await withKit(async (kit) => {
      kit.defaultPrompt = async (agent) => {
        await agent.text(text)
        return { stopReason: "end_turn" }
      }
      const error = await kit.plugin.search.agy.execute({ query: "x" }, {}).then(() => null, (e) => e)
      assert.equal(error?.status, undefined)
      assert.match(error.message, /didn't search the web/)
    })
  }
})

// plugins#1675: a search_web that failed, or ran and left no source to
// read, is an error that says so, never pages without a source
test("a search_web that failed is an error that says so", async () => {
  await withKit(async (kit) => {
    kit.defaultPrompt = async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", name: "search_web", args: { query: "q" }, status: "in_progress", kind: "search" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", name: "search_web", status: "failed", kind: "search" })
      await agent.waitCancel()
      return { stopReason: "cancelled" }
    }
    await assert.rejects(kit.plugin.search.agy.execute({ query: "x" }, {}), /agy's search_web failed/)
    assert.ok(kit.acpLog.some((e) => e.method === "session/cancel"))
  })
})

test("a search_web that ran and left no source to read is an error that says so", async () => {
  // no "Sources:" in the step output, and a "Sources:" none of whose lines
  // reads as a source
  const summary = OUTPUT.slice(0, OUTPUT.lastIndexOf("\nSources:\n") + 1)
  for (const output of [summary, summary + "\nSources:\nnothing to read here\n"]) {
    await withKit(async (kit) => {
      searches(kit, output)
      const error = await kit.plugin.search.agy.execute({ query: "x" }, {}).catch((e) => e)
      assert.ok(error instanceof Error)
      assert.match(error.message, /agy's search_web found no sources/)
      assert.doesNotMatch(error.message, /didn't search/)
    })
  }
})

test("agy not signed in is the account refused, for magpie to rest", async () => {
  await withKit(async (kit) => {
    const error = await kit.plugin.search.agy.execute({ query: "x" }, {}).catch((e) => e)
    assert.equal(error.status, 401)
  }, { sessionNewError: { code: -32000, message: "Authentication required" } })
})

// plugins#2306, the same rule as plugins#2304: agy's renewal of a sign-in
// it can renew that never reached Google (TODD257's 502 from
// oauth2.googleapis.com, the keyring timing out) is no refusal. A 401 rests
// the account for search; a 503 is no refusal, so magpie keeps it.
const BAD_GATEWAY = [
  "keyringAuth: loaded token, expiry=... expired=true",
  'token refresh failed: Post "https://oauth2.googleapis.com/token": Bad Gateway',
  'keyringAuth: saved token invalid: Post "https://oauth2.googleapis.com/token": Bad Gateway',
  "Silent sign-in failed; session requests fail with auth_required until the client signs in.",
]
const KEYRING_STALL = ["keyringAuth: loaded token, expiry=... expired=true", "keyringAuth: timed out after 10s, skipping keyring auth"]
const glog = (lines) => lines.map((line, i) => `W1209 10:41:0${i}.123456     502 auth.go:9${i}] ${line}\n`).join("")

test("a renewal that didn't reach Google is no refusal of the search's account (plugins#2306)", async () => {
  for (const lines of [BAD_GATEWAY, KEYRING_STALL]) {
    await withKit(async (kit) => {
      const error = await kit.plugin.search.agy.execute({ query: "x" }, {}).catch((e) => e)
      assert.equal(error.status, 503, lines.join("\n"))
      assert.match(error.message, /didn't reach Google/)
    }, { sessionNewError: { code: -32000, message: "Authentication required" }, sessionNewLog: glog(lines) })
  }
})

test("Google's own refusal beside a stalled renewal still refuses the search's account", async () => {
  await withKit(async (kit) => {
    const error = await kit.plugin.search.agy.execute({ query: "x" }, {}).catch((e) => e)
    assert.equal(error.status, 401)
  }, {
    sessionNewError: { code: -32000, message: "Authentication required" },
    sessionNewLog: glog([...KEYRING_STALL, 'token refresh failed: oauth2: "invalid_grant" "Token has been expired or revoked."']),
  })
})

test("a turn that ended on agy's sign-in notice after a stalled renewal is no refusal either", async () => {
  for (const [lines, status] of [[BAD_GATEWAY, 503], [["keyringAuth: loaded token, expiry=... expired=true"], 401]]) {
    await withKit(async (kit) => {
      kit.defaultPrompt = async (agent) => {
        const spawn = kit.acpSpawns.at(-1)
        fs.appendFileSync(spawn.args[spawn.args.indexOf("--log-file") + 1], glog(lines))
        await agent.text("\n⚠ Authentication required. Please sign in again.\n")
        return { stopReason: "end_turn" }
      }
      const error = await kit.plugin.search.agy.execute({ query: "x" }, {}).catch((e) => e)
      assert.equal(error.status, status, lines.join("\n"))
    })
  }
})

test("anything agy asks to run besides the search is refused", async () => {
  await withKit(async (kit) => {
    let answer
    searches(kit)
    const search = kit.defaultPrompt
    kit.defaultPrompt = async (agent) => {
      const child = kit.acpSpawns.at(-1).child
      const fake = child.onStdin
      const replied = new Promise((resolve) => {
        child.onStdin = (chunk) => {
          for (const line of chunk.split("\n")) {
            if (!line.trim()) continue
            const m = JSON.parse(line)
            if (m.id === 900 && !m.method) resolve(m)
          }
          fake(chunk)
        }
      })
      // asked as agy asks before a tool of its own
      child.stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", id: 900, method: "session/request_permission", params: {
        sessionId: agent.sessionId, toolCall: { toolCallId: "c0", title: "run_command" },
        options: [{ optionId: "a", kind: "allow_once" }, { optionId: "r", kind: "reject_once" }] } }) + "\n")
      answer = await replied
      child.onStdin = fake
      return search(agent)
    }
    await kit.plugin.search.agy.execute({ query: "x" }, {})
    assert.deepEqual(answer.result, { outcome: { outcome: "selected", optionId: "r" } })
  })
})

test("pagesOfSearchWeb: count, a summary citing nothing, and no Sources", async () => {
  await withKit(async (kit) => {
    const pagesOf = kit.module.pagesOfSearchWeb
    assert.equal(pagesOf(OUTPUT).length, 6)
    assert.equal(pagesOf(OUTPUT, 2).length, 2)
    const plain = "The search for \"x\" returned the following summary:\nJust words.\n\nSources:\n[1] [a.dev](https://a.dev/x)\n[2] [b.dev](https://b.dev/y)\n"
    assert.deepEqual(pagesOf(plain), [{ title: "a.dev", url: "https://a.dev/x", text: "Just words." }, { title: "b.dev", url: "https://b.dev/y", text: "" }])
    assert.deepEqual(pagesOf("The search for \"x\" returned no results."), [])
    assert.deepEqual(pagesOf(OUTPUT.replace(/\n/g, "\r\n")).map((p) => p.title), pagesOf(OUTPUT).map((p) => p.title))
  })
})
