// GetCliModelConfigs used to go out as application/proto with a hand-rolled
// body and no Authorization. The server answers 400 "cannot parse invalid
// wire-format data", so images, families, free and prices stay empty and
// every account falls back to SNAPSHOT (#2670). The call that works is
// protojson plus Bearer.
import { afterEach, expect, test } from "bun:test"
import { DevinAuthPlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  _internal.forgetSaid()
})

// not a live token
const TOKEN = "fake-token-not-a-secret"

// one enabled row, as Connect's JSON protojson names the fields the proto
// parsers already read. Free is MODEL_COST_TIER_FREE (4), not LOW.
const jsonConfigs = {
  clientModelConfigs: [
    {
      label: "SWE-2 High",
      modelUid: "swe-2-high",
      disabled: false,
      supportsImages: true,
      maxTokens: 262000,
      modelCostTier: "MODEL_COST_TIER_FREE",
      modelInfo: { maxTokens: 262000, maxOutputTokens: 128000, modelFamilyUid: "swe-2" },
      modelFamilyMetadata: { modelFamilyLabel: "SWE-2" },
    },
  ],
}

const status = () =>
  Response.json({
    userStatus: {
      planStatus: {
        planInfo: { planName: "Teams", teamsTier: "TEAMS_TIER_DEVIN_TEAMS", billingStrategy: "BILLING_STRATEGY_QUOTA", isDevin: true },
        planEnd: "2026-10-26T21:45:55Z",
        dailyQuotaRemainingPercent: 40,
        weeklyQuotaRemainingPercent: 80,
        dailyQuotaResetAtUnix: "1790841600",
        weeklyQuotaResetAtUnix: "1791100800",
      },
    },
  })

test("GetCliModelConfigs is JSON with the account token, and one enabled model fills the list and usage", async () => {
  const asked = []
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.endsWith("/GetCliModelConfigs")) {
      asked.push({ url: u, headers: init.headers, body: init.body })
      return Response.json(jsonConfigs)
    }
    if (u.endsWith("/GetUserStatus")) return status()
    throw new Error("unexpected " + u)
  }
  const plugin = await DevinAuthPlugin()
  const auth = { type: "api", key: TOKEN }
  const got = await plugin.provider.models({ models: {} }, { auth })

  expect(asked).toHaveLength(1)
  expect(asked[0].url).toBe("https://server.codeium.com/exa.api_server_pb.ApiServerService/GetCliModelConfigs")
  const type = asked[0].headers["Content-Type"] ?? asked[0].headers["content-type"]
  // the old request: Content-Type application/proto, no Authorization, body a protobuf
  expect(type).toBe("application/json")
  expect(String(type)).not.toContain("proto")
  expect(asked[0].headers["Connect-Protocol-Version"] ?? asked[0].headers["connect-protocol-version"]).toBe("1")
  expect(asked[0].headers.Authorization ?? asked[0].headers.authorization).toBe("Bearer " + TOKEN)
  expect(typeof asked[0].body).toBe("string")
  expect(asked[0].body.charCodeAt(0)).not.toBeLessThan(32)
  const sent = JSON.parse(asked[0].body)
  expect(sent).toEqual({
    metadata: {
      api_key: TOKEN,
      extension_name: "windsurf",
      extension_version: "1.48.2",
      ide_name: "windsurf",
      ide_version: "1.48.2",
      locale: "en",
      os: process.platform === "win32" ? "windows" : process.platform,
    },
  })

  expect(got["swe-2"]).toMatchObject({
    id: "swe-2",
    name: "SWE-2",
    free: true,
    capabilities: { attachment: true, input: { image: true } },
  })

  const u = await plugin.auth.usage(async () => auth)
  expect(u.windows.find((w) => w.name === "Free models")).toBeUndefined()
  const day = u.windows.find((w) => w.name === "1 day")
  expect(day.notModels).toEqual(expect.arrayContaining(["swe-2", "swe-2-high"]))
})

// Free-plan rows can be MODEL_COST_TIER_LOW, not FREE. parseFree stays
// tier 4, so a LOW row is priced and not left out of the quota.
test("a LOW-tier JSON row is priced, not free", async () => {
  const key = "fake-token-priced"
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/GetCliModelConfigs")) {
      return Response.json({
        clientModelConfigs: [
          {
            label: "SWE-1.7 Lightning",
            modelUid: "swe-1-7-lightning",
            disabled: false,
            supportsImages: true,
            modelCostTier: "MODEL_COST_TIER_LOW",
            modelInfo: { modelFamilyUid: "swe-1.7-lightning" },
            modelFamilyMetadata: { modelFamilyLabel: "SWE-1.7 Lightning" },
            modelDimensions: [
              { label: "Input", value: 2.5, denominator: "1M tokens" },
              { label: "Cached input", value: 1, denominator: "1M tokens" },
              { label: "Output", value: 12.5, denominator: "1M tokens" },
            ],
          },
        ],
      })
    }
    if (String(url).endsWith("/GetUserStatus")) return status()
    throw new Error("unexpected " + url)
  }
  const plugin = await DevinAuthPlugin()
  const auth = { type: "api", key }
  const got = await plugin.provider.models({ models: {} }, { auth })
  const m = got["swe-1.7-lightning"] ?? got["swe-1-7-lightning"]
  expect(m.free).toBeUndefined()
  expect(m.cost).toEqual({ input: 2.5, output: 12.5, cache: { read: 1, write: 0 } })
  expect(m.capabilities.input.image).toBe(true)
  const u = await plugin.auth.usage(async () => auth)
  expect(u.windows.find((w) => w.name === "Free models")).toBeUndefined()
  for (const w of u.windows.filter((w) => w.name === "1 day" || w.name === "7 days")) expect(w.notModels).toBeUndefined()
})
