// Run with HOME=$(mktemp -d) bun test: a plan's models when ZCode's config
// can't be had stand in from the plugin's table, said to be a fallback,
// so magpie keeps the list it was told last, as the built-in keeps the one
// it fetched last.
import { test, expect, beforeAll, afterAll } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { existsSync, realpathSync } from "node:fs"

let ZCodeAuthPlugin, _internal
const fetched = globalThis.fetch
beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  ;({ ZCodeAuthPlugin, _internal } = await import("./index.mjs"))
})
afterAll(() => {
  globalThis.fetch = fetched
})

// an installed ZCode (macOS) has a config of its own, which is no fallback
const app = process.platform === "darwin" && existsSync("/Applications/ZCode.app/Contents/Resources/config/provider/zcode-builtin.json")

test("ZCode's config out of reach, the table stands in, said to be a fallback", async () => {
  globalThis.fetch = async () => {
    throw new Error("connection refused")
  }
  const hooks = await ZCodeAuthPlugin({ client: {} })
  const ms = await hooks.provider.models({ models: {} }, { auth: { type: "api", key: "k" } })
  expect(Object.keys(ms).length).toBeGreaterThan(0)
  expect(ms[Symbol.for("magpie.fellBack")]).toBe(app ? undefined : true)
  // OpenCode, reading the list, sees only the models
  expect(Object.keys(ms).every((k) => ms[k].id === k)).toBe(true)
})

test("provider.models carries inputFormat video, pdf, audio and image flags from ZCode's config (#2755)", async () => {
  const prev = _internal.config(undefined)
  try {
    // Mirrors ZCode's live zcode-builtin-production-r52 rules: glm[^/]* turns
    // image/video/pdf on, glm-5.3 turns them off, glm-5.3-flash turns them back
    // on, and glm-5.4 inherits them while overriding contextWindow.
    _internal.config({
      config: {
        providerConfigRules: {
          providerRules: [
            { providerId: "account:zai-individual-coding-plan", builtinModelIds: ["GLM-5.4", "GLM-5.3", "GLM-5.3-Flash"] },
          ],
        },
        modelConfigRules: {
          modelRules: [
            {
              modelMatch: "(?:.*/)?glm[^/]*",
              config: {
                properties: {
                  contextWindow: 1_000_000,
                  inputFormat: { supportsImage: true, supportsVideo: true, supportsPdf: true },
                },
                optionSpecs: { maxOutputTokens: { max: 128_000 }, reasoningLevel: { values: ["low", "high", "max"] } },
              },
            },
            {
              modelMatch: ".*glm-5\\.3.*",
              config: {
                properties: {
                  inputFormat: { supportsImage: false, supportsVideo: false, supportsPdf: false },
                },
              },
            },
            {
              modelMatch: ".*glm-5\\.3-flash.*",
              config: {
                properties: {
                  inputFormat: { supportsImage: true, supportsVideo: true, supportsPdf: true },
                },
              },
            },
            {
              modelMatch: ".*glm-5\\.4.*",
              config: {
                properties: { contextWindow: 500_000 },
              },
            },
          ],
        },
      },
    })
    const hooks = await ZCodeAuthPlugin({ client: {} })
    const ms = await hooks.provider.models({ models: {} }, { auth: { type: "api", key: "k" } })
    expect(ms["GLM-5.4"].capabilities.input).toEqual({ text: true, image: true, audio: false, video: true, pdf: true })
    expect(ms["GLM-5.4"].capabilities.attachment).toBe(true)
    expect(ms["GLM-5.3-Flash"].capabilities.input).toEqual({ text: true, image: true, audio: false, video: true, pdf: true })
    expect(ms["GLM-5.3"].capabilities.input).toEqual({ text: true, image: false, audio: false, video: false, pdf: false })
    expect(ms["GLM-5.3"].capabilities.attachment).toBe(false)

    // entry() carries all enabled modalities and attachment for config hooks too
    expect(_internal.entry({ id: "GLM-5.4", context: 500_000, output: 128_000, efforts: ["low", "high", "max"], image: true, video: true, pdf: true })).toMatchObject({
      attachment: true,
      modalities: { input: ["text", "image", "video", "pdf"], output: ["text"] },
    })
    expect(_internal.entry({ id: "Omni", context: 65_536, output: 16_384, efforts: [], audio: true })).toMatchObject({
      attachment: true,
      modalities: { input: ["text", "audio"], output: ["text"] },
    })
  } finally {
    _internal.config(prev ? prev.cfg : undefined)
  }
})
