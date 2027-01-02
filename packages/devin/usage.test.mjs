// auth.usage tells the plan and quota GetUserStatus says, against a reply
// shaped as a live Teams account's (magpie's built-in Devin account showed
// none of it).
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { DevinAuthPlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const auth = { type: "api", key: "devin-key", metadata: { email: "d@x.dev", plan: "Teams" } }

const status = (plan = {}) => ({
  userStatus: {
    planStatus: {
      planInfo: { planName: "Teams", teamsTier: "TEAMS_TIER_DEVIN_TEAMS", billingStrategy: "BILLING_STRATEGY_QUOTA", monthlyPromptCredits: -1, isDevin: true },
      planStart: "2026-09-26T21:45:55Z",
      planEnd: "2026-10-26T21:45:55Z",
      availablePromptCredits: -1,
      dailyQuotaRemainingPercent: 100,
      weeklyQuotaRemainingPercent: 99,
      overageBalanceMicros: "46807746",
      dailyQuotaResetAtUnix: "1790841600",
      weeklyQuotaResetAtUnix: "1791100800",
      ...plan,
    },
  },
})

async function run(a, reply) {
  const seen = []
  globalThis.fetch = async (url, init) => {
    // the account's models: one, not free, so the windows count every model
    if (String(url).endsWith("/GetCliModelConfigs")) return new Response(new _internal.PB().bytes(1, new _internal.PB().bytes(22, "kimi-k3-high")).done())
    seen.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) })
    return reply()
  }
  const hooks = await DevinAuthPlugin()
  return { u: await hooks.auth.usage(async () => a), seen }
}

test("a Teams plan: its end, its day and week, the extra usage balance", async () => {
  const { u, seen } = await run(auth, () => Response.json(status()))
  // no plan: the row keeps the sign-in's, as `devin auth status` names it
  expect(u).toEqual({
    until: "2026-10-26T21:45:55Z",
    balance: "$46.81",
    windows: [
      { name: "1 day", used: 0, span: 86400, resetsAt: 1790841600 },
      { name: "7 days", used: 1, span: 604800, resetsAt: 1791100800 },
    ],
    signIn: "renewed",
  })
  expect(seen[0].url).toBe("https://server.codeium.com/exa.seat_management_pb.SeatManagementService/GetUserStatus")
  expect(seen[0].headers).toEqual({ "Content-Type": "application/json", "Connect-Protocol-Version": "1" })
  expect(seen[0].body.metadata).toMatchObject({ ideName: "devin-cli", extensionName: "devin-cli", apiKey: "devin-key", locale: "en" })
})

// 面条 on magpie's Discord: Devin has a daily and a weekly quota; with the
// week used up only the day showed, at 0%, and routing kept sending to the
// account. JSON leaves a 0 out, so the week came as no
// weeklyQuotaRemainingPercent beside the day's 100.
test("a week used up, its share left out, shows at 100% and holds until its reset", async () => {
  const s = status({ weeklyQuotaRemainingPercent: undefined })
  const { u } = await run(auth, () => new Response(JSON.stringify(s)))
  expect(u.windows).toEqual([
    { name: "1 day", used: 0, span: 86400, resetsAt: 1790841600 },
    { name: "7 days", used: 100, span: 604800, resetsAt: 1791100800 },
  ])
  // both used up: both are left out
  const both = status({ dailyQuotaRemainingPercent: undefined, weeklyQuotaRemainingPercent: undefined })
  expect((await run(auth, () => Response.json(both))).u.windows.map((w) => w.used)).toEqual([100, 100])
})

test("a hidden quota isn't shown, nor one with no reset; ACUs with a limit are", async () => {
  const s = status({ dailyQuotaResetAtUnix: undefined, dailyQuotaRemainingPercent: undefined, weeklyQuotaRemainingPercent: undefined, overageBalanceMicros: undefined, acuConsumed: 12.5, acuLimit: 50 })
  s.userStatus.planStatus.planInfo.hideWeeklyQuota = true
  const { u } = await run({ ...auth, metadata: { ...auth.metadata, server: "https://eu.example" } }, () => Response.json(s))
  expect(u).toEqual({
    until: "2026-10-26T21:45:55Z",
    windows: [{ name: "ACUs", used: 25, display: "12.5 / 50 ACUs", resetsAt: "2026-10-26T21:45:55Z", aside: true }],
    signIn: "renewed",
  })
})

test("a plan billed otherwise, with resets and no share given, has no quota windows", async () => {
  const s = status({ dailyQuotaRemainingPercent: undefined, weeklyQuotaRemainingPercent: undefined, overageBalanceMicros: undefined })
  s.userStatus.planStatus.planInfo.billingStrategy = "BILLING_STRATEGY_CREDITS"
  expect((await run(auth, () => Response.json(s))).u).toEqual({ until: "2026-10-26T21:45:55Z", windows: [], signIn: "renewed" })
})

test("a plan without quotas has no windows, and leaves the row's plan be", async () => {
  const s = { userStatus: { planStatus: { planInfo: { planName: "Free" } } } }
  expect((await run(auth, () => Response.json(s))).u).toEqual({ windows: [], signIn: "renewed" })
})

test("usage enriches an older sign-in with its organization and keeps each org's quota pool separate", async () => {
  const saved = []
  const hooks = await DevinAuthPlugin({
    client: {
      auth: {
        set: async (opts) => {
          saved.push(opts)
        },
      },
    },
  })
  globalThis.fetch = async (_, init) => {
    const apiKey = JSON.parse(init.body).metadata.apiKey
    if (apiKey === "key-org-1") {
      return Response.json({
        userStatus: {
          name: "sky",
          email: "m@x.dev",
          teamId: "devin-team$account-1",
          teamsTier: "TEAMS_TIER_DEVIN_MAX",
          planStatus: {
            planInfo: {
              planName: "Max",
              teamsTier: "TEAMS_TIER_DEVIN_MAX",
              billingStrategy: "BILLING_STRATEGY_QUOTA",
              devinInfo: { orgId: "org_1", accountDisplayName: "opt" },
            },
            dailyQuotaRemainingPercent: 80,
            weeklyQuotaRemainingPercent: 60,
            dailyQuotaResetAtUnix: "1790841600",
            weeklyQuotaResetAtUnix: "1791100800",
          },
        },
      })
    }
    return Response.json({
      userStatus: {
        name: "sky",
        email: "m@x.dev",
        teamId: "devin-team$account-2",
        teamsTier: "TEAMS_TIER_DEVIN_MAX",
        planStatus: {
          planInfo: {
            planName: "Max",
            teamsTier: "TEAMS_TIER_DEVIN_MAX",
            billingStrategy: "BILLING_STRATEGY_QUOTA",
            devinInfo: { orgId: "org_2", accountDisplayName: "lab" },
          },
          dailyQuotaRemainingPercent: 25,
          weeklyQuotaRemainingPercent: 10,
          dailyQuotaResetAtUnix: "1790841600",
          weeklyQuotaResetAtUnix: "1791100800",
        },
      },
    })
  }
  const u1 = await hooks.auth.usage(async () => ({ type: "api", key: "key-org-1", metadata: { email: "m@x.dev", plan: "Devin Max" } }))
  const u2 = await hooks.auth.usage(async () => ({ type: "api", key: "key-org-2", metadata: { email: "m@x.dev · lab", plan: "Devin Max", orgId: "org_2", teamId: "devin-team$account-2" } }))
  expect(u1.windows.map((w) => w.used)).toEqual([20, 40])
  expect(u2.windows.map((w) => w.used)).toEqual([75, 90])
  expect(saved).toEqual([
    {
      path: { id: "devin" },
      body: {
        type: "api",
        key: "key-org-1",
        metadata: { email: "m@x.dev · opt", plan: "Devin Max", orgId: "org_1", teamId: "devin-team$account-1" },
      },
    },
  ])
})

test("usage syncs metadata.plan on downgrade/upgrade without clobbering a prefixed plan with bare planName", async () => {
  const saved = []
  const hooks = await DevinAuthPlugin({
    client: {
      auth: {
        set: async (opts) => {
          saved.push(opts)
        },
      },
    },
  })
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/GetCliModelConfigs")) return new Response("", { status: 503 })
    const apiKey = JSON.parse(init.body).metadata.apiKey
    if (apiKey === "key-downgraded") {
      return Response.json({
        userStatus: {
          email: "u@x.dev",
          teamId: "devin-team$account-1",
          teamsTier: "TEAMS_TIER_DEVIN_FREE",
          planStatus: { planInfo: { planName: "Free", teamsTier: "TEAMS_TIER_DEVIN_FREE", devinInfo: { orgId: "org_1", accountDisplayName: "Team" } } },
        },
      })
    }
    return Response.json({
      userStatus: {
        email: "p@x.dev",
        teamId: "devin-team$account-2",
        planStatus: { planInfo: { planName: "Pro", devinInfo: { orgId: "org_2", accountDisplayName: "Team" } } },
      },
    })
  }
  await hooks.auth.usage(async () => ({
    type: "api",
    key: "key-downgraded",
    metadata: { email: "u@x.dev · Team", plan: "Devin Max", orgId: "org_1", teamId: "devin-team$account-1" },
  }))
  await hooks.auth.usage(async () => ({
    type: "api",
    key: "key-same-bare",
    metadata: { email: "p@x.dev · Team", plan: "Devin Pro", orgId: "org_2", teamId: "devin-team$account-2" },
  }))
  expect(saved).toEqual([
    {
      path: { id: "devin" },
      body: {
        type: "api",
        key: "key-downgraded",
        metadata: { email: "u@x.dev · Team", plan: "Devin Free", orgId: "org_1", teamId: "devin-team$account-1" },
      },
    },
  ])
})

// a refused key marks the account signed out, so magpie passes over it
// and its row offers Sign in again (blue12345655 on Discord); a 500 keeps it
test("a refused key says to sign in again, the account signed out", async () => {
  const { u } = await run(auth, () => Response.json({ code: "unauthenticated", message: "invalid api key" }, { status: 401 }))
  expect(u).toEqual({ error: "Devin's sign-in has expired — sign in again", windows: [], signIn: "expired" })
  const bare = await run(auth, () => new Response("", { status: 401 }))
  expect(bare.u).toEqual({ error: "Devin's sign-in has expired — sign in again", windows: [], signIn: "expired" })
  expect((await run(auth, () => new Response("", { status: 500 }))).u.signIn).toBe("kept")
  expect((await run({ type: "oauth" }, () => Response.json({}))).u).toEqual({ error: "Devin isn't signed in", signIn: "kept" })
})

// the built-in sends none and minimal as asked (devinVariantIn): the
// family's variant nearest them
test("the efforts none and minimal go as given", () => {
  const { effortOf, variantFor, familiesOf, SNAPSHOT } = _internal
  expect(effortOf("none")).toBe("none")
  expect(effortOf("minimal")).toBe("minimal")
  const fs = familiesOf(SNAPSHOT)
  expect(variantFor(fs, "gpt-6-sol", effortOf("none"))).toBe("gpt-6-sol-none")
  expect(variantFor(fs, "gemini-3.5-flash", effortOf("minimal"))).toBe("gemini-3-5-flash-minimal")
})

// devinCollapse keeps a variant the user picked, at the effort its id is at
test("a variant the user picked stays in the list, at its own effort", () => {
  const { listed, familiesOf, SNAPSHOT } = _internal
  const fs = familiesOf(SNAPSHOT)
  const ids = (ms) => ms.map((m) => m.id)
  expect(ids(listed(fs))).not.toContain("swe-2-medium")
  const kept = listed(fs, ["swe-2-medium", "claude-opus-5-5-high-fast", "not-a-devin-model", "swe-2"])
  expect(kept.find((m) => m.id === "swe-2-medium")).toEqual({ id: "swe-2-medium", name: "SWE-2 Medium", context: 262000, output: 128000, efforts: ["medium"] })
  expect(kept.find((m) => m.id === "claude-opus-5-5-high-fast").efforts).toEqual(["high"])
  expect(ids(kept)).not.toContain("not-a-devin-model")
  expect(ids(kept).filter((id) => id === "swe-2").length).toBe(1)
})

// the built-in marks a model as taking images only when it does
// (m.Images || catalog.SeesImages): models.dev's word, from the catalog cache
test("only a model models.dev says takes images is given image input", () => {
  const { seesImages, runtimeModel, configModel, forgetImages } = _internal
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  const dir = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "magpie")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "models.json"), JSON.stringify({
    anthropic: { models: { "claude-opus-5-5": { modalities: { input: ["text", "image"] } } } },
    zai: { models: { "glm-5-2": { modalities: { input: ["text"] } } } },
  }))
  forgetImages()
  const m = (id) => ({ id, name: id, context: 1, output: 1, efforts: [] })
  expect(seesImages("claude-opus-5-5")).toBe(true)
  expect(runtimeModel(m("claude-opus-5-5")).capabilities.input.image).toBe(true)
  expect(configModel(m("claude-opus-5-5")).modalities.input).toEqual(["text", "image"])
  for (const id of ["glm-5-2", "swe-2"]) {
    expect(runtimeModel(m(id)).capabilities.input.image).toBe(false)
    expect(runtimeModel(m(id)).capabilities.attachment).toBe(false)
    expect(configModel(m(id)).modalities.input).toEqual(["text"])
  }
})
