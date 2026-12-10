// An account with plans in more than one workspace (plugins#2259): each
// workspace is signed in to as an account of its own, and everything that
// account sends names its workspace with x-vela-workspace-id, as Open
// Design's console and the vela CLI's own client do. It never sends
// X-Open-Design-Workspace-Id: the vela CLI sends that only on an Open Design
// app run, beside the run's X-Open-Design-Run-Id, and amr-link answers it
// alone with 409 open_design_run_id_required. An account signed in with
// none chosen sends neither.
//
// The workspace list is the shape the console reads from GET
// /api/v1/workspaces: `items` of workspaceId, workspaceName, workspaceType.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { OpenDesignAuthPlugin, _internal as I } from "./index.mjs"
import { handleImageFetch } from "./image.mjs"
import { _videoInternal } from "./video.mjs"

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const WORKSPACES = {
  items: [
    { workspaceId: "ws_personal", workspaceName: "Ada", workspaceType: "personal", role: "owner", memberStatus: "active", isDefault: true },
    { workspaceId: "ws_team", workspaceName: "Team B", workspaceType: "team", role: "member", memberStatus: "active" },
  ],
}
const SIGNED = { type: "success", refresh: "", expires: 0, access: "sk-amr-b", control: "vela_ctrl_a", accountId: "ada@example.com", email: "ada@example.com", uid: "u1" }
const PINNED = { ...SIGNED, type: "oauth", accountId: "ada@example.com · Team B", workspace: { id: "ws_team", name: "Team B" } }

let realFetch
let dirs = []
beforeEach(() => {
  realFetch = globalThis.fetch
  dirs = []
})
afterEach(() => {
  // bun test runs every package's files in one process: a stub left here
  // would answer the next file's requests
  globalThis.fetch = realFetch
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const plugin = () => {
  const d = mkdtempSync(join(tmpdir(), "od-ws-"))
  dirs.push(d)
  return OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: d })
}

// every request, with the headers that name a workspace
function record(answer) {
  const seen = []
  globalThis.fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input)
    const h = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined))
    const odNames = [...h.keys()].filter((name) => name.startsWith("x-open-design-"))
    seen.push({ url, method: init.method ?? "GET", vela: h.get("x-vela-workspace-id"), od: h.get("x-open-design-workspace-id"), odNames, body: init.body })
    return answer(url, init)
  }
  return seen
}

const device = { start: async () => ({ url: "https://open-design.ai/cli/approve", userCode: "ABCD" }), wait: async () => ({ ...SIGNED }) }

// ---- the sign-in -------------------------------------------------------------

test("the usual sign-in stays first and asks nothing; a chosen workspace is its own method", async () => {
  const hooks = await plugin()
  const [first, , chosen] = hooks.auth.methods
  expect(first.type).toBe("oauth")
  expect(first.prompts).toBeUndefined()
  expect(chosen.type).toBe("oauth")
  expect(chosen.prompts.map((p) => [p.type, p.key])).toEqual([["text", "workspace"]])
  expect(chosen.prompts[0].validate("  ")).toMatch(/workspace/)
  expect(chosen.prompts[0].validate("Team B")).toBeUndefined()
})

test("a workspace named at sign-in, by name or ID, is the account's own (#2259)", async () => {
  for (const wanted of ["Team B", "  team b ", "ws_team", "WS_TEAM"]) {
    const seen = record(() => json(200, WORKSPACES))
    const flow = await I.deviceSignIn(wanted, device)
    expect(await flow.callback()).toEqual({ ...SIGNED, accountId: "ada@example.com · Team B", workspace: { id: "ws_team", name: "Team B" } })
    expect(seen.map((c) => c.url)).toEqual(["https://amr-api.open-design.ai/api/v1/workspaces"])
  }
})

test("a sign-in with no workspace named is the account as it always was", async () => {
  const seen = record(() => json(200, WORKSPACES))
  expect(await (await I.deviceSignIn("", device)).callback()).toEqual(SIGNED)
  expect(seen).toEqual([])
})

test("a workspace the account doesn't have is refused with the ones it does", async () => {
  record(() => json(200, WORKSPACES))
  const r = await (await I.deviceSignIn("Team C", device)).callback()
  expect(r.type).toBe("failed")
  expect(r.error).toContain("Ada (ws_personal), Team B (ws_team)")
  expect(r).not.toHaveProperty("access")

  record(() => json(200, { items: [...WORKSPACES.items, { workspaceId: "ws_two", workspaceName: "team b" }] }))
  const twice = await (await I.deviceSignIn("Team B", device)).callback()
  expect(twice.type).toBe("failed")
  expect(twice.error).toMatch(/more than one workspace.*ID/)

  record(() => json(401, { error: "unauthenticated" }))
  expect(await (await I.deviceSignIn("Team B", device)).callback()).toMatchObject({ type: "failed", error: expect.stringMatching(/401/) })
})

// ---- what the account sends --------------------------------------------------

test("a pinned account's model requests name its workspace; an unpinned one's don't", async () => {
  const hooks = await plugin()
  for (const [auth, want] of [[PINNED, "ws_team"], [SIGNED, null]]) {
    const seen = record(() => json(200, {}))
    const { fetch } = await hooks.auth.loader(async () => auth)
    for (const path of ["/chat/completions", "/responses", "/messages"]) {
      await fetch(`https://amr-link.open-design.ai/v1${path}`, { method: "POST", body: "{}" })
    }
    expect(seen.map((c) => [c.vela, c.od])).toEqual(Array(3).fill([want, null]))
  }
})

test("a pinned account's model list is its workspace's plan", async () => {
  const hooks = await plugin()
  const seen = record(() => json(200, { data: [] }))
  await hooks.provider.models({ models: {} }, { auth: PINNED })
  expect(seen.length).toBe(2)
  expect(seen.every((c) => c.vela === "ws_team" && c.od === null)).toBe(true)
})

test("an image or video task names the workspace on amr-link, and never past it", async () => {
  const seen = record(() => json(500, { error: { message: "no" } }))
  await handleImageFetch("http://127.0.0.1:3425/v1/images/generations", {
    method: "POST",
    body: JSON.stringify({ model: "gpt-image-2", prompt: "a magpie" }),
    headers: { "content-type": "application/json" },
  }, { key: "sk-amr-b", fetch: globalThis.fetch, workspace: "ws_team" })
  expect(seen[0].url.startsWith("https://amr-link.open-design.ai/")).toBe(true)
  expect([seen[0].vela, seen[0].od]).toEqual(["ws_team", null])

  // a hop off amr-link loses the workspace with the key
  const hops = record((url) => url.startsWith("https://amr-link.")
    ? new Response(null, { status: 302, headers: { location: "https://cdn.example.com/v.mp4" } })
    : new Response("ok", { status: 200 }))
  const send = _videoInternal.transport({ key: "sk-amr-b", fetch: globalThis.fetch, workspace: "ws_team" })
  await send("GET", "/tasks/t1", { label: "read" })
  expect(hops.map((c) => [c.url, c.vela])).toEqual([
    ["https://amr-link.open-design.ai/api/v1/media/tasks/t1", "ws_team"],
    ["https://cdn.example.com/v.mp4", null],
  ])
})

// ---- the usage card and the reset card ---------------------------------------

const PREFLIGHT = { balanceUsd: "2.00", codingPlan: { eligible: true, windows: [{ durationSeconds: 18000, usedCredits: "10", limitCredits: "100", resetsAt: "2026-12-10T00:00:00Z" }] } }

function controlPlane() {
  return record((url, init) => {
    if (url.endsWith("/api/v1/workspaces/current")) return json(200, { workspaceId: "ws_personal", activeWorkspaceId: "ws_personal", personalMembershipTier: "go" })
    if (url.includes("/billing/preflight")) return json(200, PREFLIGHT)
    if (url.endsWith("/api/v1/billing/summary")) return json(200, { membershipTier: "go", subscriptionStatus: "active" })
    if (url.includes("/api/v1/reset-cards?")) return json(200, { items: [{ id: "c1", state: "issued", expiresAt: new Date(Date.now() + 9 * 86_400_000).toISOString() }] })
    if (url.endsWith("/use")) {
      const b = JSON.parse(init.body)
      return json(200, { state: "used", cardId: "c1", operationId: b.operationId, workspaceId: b.workspaceId, windows: [{ name: "5 hours" }] })
    }
    return json(404, {})
  })
}

test("a pinned account's usage is its workspace's, whichever the console has selected", async () => {
  const hooks = await plugin()
  const seen = controlPlane()
  const out = await hooks.auth.usage(async () => PINNED)
  expect(out.user).toBe("ada@example.com · Team B")
  expect(out.windows).toHaveLength(1)
  const preflight = seen.find((c) => c.url.includes("/billing/preflight"))
  expect(preflight.url).toBe("https://amr-api.open-design.ai/api/v1/workspaces/ws_team/billing/preflight")
  for (const path of ["/api/v1/workspaces/current", "/api/v1/billing/summary"]) {
    expect(seen.find((c) => c.url.endsWith(path)).vela).toBe("ws_team")
  }

  // the account signed in with none chosen reads the active one, as before
  const plain = controlPlane()
  await (await plugin()).auth.usage(async () => SIGNED)
  expect(plain.find((c) => c.url.includes("/billing/preflight")).url).toContain("/workspaces/ws_personal/")
  expect(plain.every((c) => c.vela === null)).toBe(true)
})

test("a pinned account's reset card resets its own workspace", async () => {
  const hooks = await plugin()
  const seen = controlPlane()
  await hooks.auth.action(async () => PINNED, { id: "opendesign" }, { id: "use-reset" })
  const spend = seen.find((c) => c.url.endsWith("/use"))
  expect(JSON.parse(spend.body).workspaceId).toBe("ws_team")
})

// plugins#2259 (ZainZ004): a pinned account's requests were answered 409
// "[code=open_design_run_id_required] Open Design Workspace requires a Run
// ID". The vela CLI's provider headers send X-Open-Design-Workspace-Id only
// with X-Open-Design-Run-Id, for a run the Open Design app started; magpie
// has no such run, so nothing it sends names an Open Design run's headers.
test("no request of a pinned account carries an Open Design run's headers (#2259)", async () => {
  const hooks = await plugin()
  const seen = record((url, init) => {
    if (url.endsWith("/api/v1/workspaces/current")) return json(200, { workspaceId: "ws_personal", activeWorkspaceId: "ws_personal" })
    if (url.includes("/billing/preflight")) return json(200, PREFLIGHT)
    return json(200, { data: [] })
  })
  const { fetch } = await hooks.auth.loader(async () => PINNED)
  await fetch("https://amr-link.open-design.ai/v1/chat/completions", { method: "POST", body: "{}" })
  await hooks.provider.models({ models: {} }, { auth: PINNED })
  await hooks.auth.usage(async () => PINNED)
  await handleImageFetch("http://127.0.0.1:3425/v1/images/generations", {
    method: "POST",
    body: JSON.stringify({ model: "gpt-image-2", prompt: "a magpie" }),
    headers: { "content-type": "application/json" },
  }, { key: "sk-amr-b", fetch: globalThis.fetch, workspace: "ws_team" })
  const workspaceNamed = seen.filter((c) => c.vela === "ws_team")
  expect(workspaceNamed.length).toBeGreaterThanOrEqual(6)
  expect(seen.flatMap((c) => c.odNames)).toEqual([])
})
