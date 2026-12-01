import test from "node:test"
import assert from "node:assert/strict"

import { providerProfile, publicProfile, SOURCES } from "../lib/providers.mjs"

const id = (provider, upstream = "", model = "") => providerProfile(provider, upstream, model).id

test("names the built-in vendors by their provider id", () => {
  assert.equal(id("anthropic"), "anthropic")
  assert.equal(id("moonshot"), "kimi")
  assert.equal(id("kimi-code-cn"), "kimi")
  assert.equal(id("openai"), "openai")
  assert.equal(id("codex"), "codex")
  assert.equal(id("deepseek"), "deepseek")
  assert.equal(id("google"), "google")
  assert.equal(id("vertex"), "google")
  assert.equal(providerProfile("vertex", "", "claude-opus-5-5").id, "anthropic")
  assert.equal(providerProfile("vertex", "", "claude-opus-5-5").writesTtl, "5m-default")
  assert.equal(providerProfile("bedrock", "", "anthropic.claude-sonnet-4").id, "anthropic")
  assert.equal(providerProfile("openai", "", "o3-mini").id, "openai")
  assert.equal(id("xai"), "xai")
  assert.equal(id("qwen"), "qwen")
  assert.equal(id("dashscope"), "qwen")
  assert.equal(id("zhipu"), "zhipu")
  assert.equal(id("zai"), "zhipu")
  assert.equal(id("kiro"), "kiro")
  assert.equal(id("kiro-plugin"), "kiro")
})

test("names the vendor behind a plan or relay by its upstream or model", () => {
  assert.equal(id("openrouter", "DeepSeek"), "deepseek")
  assert.equal(id("openrouter", "Anthropic"), "anthropic")
  assert.equal(id("opencode-go", "", "deepseek-v4.1-flash"), "deepseek")
  assert.equal(id("zcode", "", "GLM-5.3"), "zhipu")
  assert.equal(id("nvidia-nim", "", "z-ai/glm-5.3-flash"), "zhipu")
  assert.equal(id("litellm-hackathon", "", "deepseek-ai/DeepSeek-V4.1-Flash"), "deepseek")
  assert.equal(id("trae-cn", "", "deepseek-v4.1-flash-max"), "deepseek")
  assert.equal(id("unknown-relay", "", "kimi-k3"), "kimi")
  assert.equal(id("unknown-relay", "", "claude-opus-5.5"), "anthropic")
  assert.equal(id("unknown-relay", "", "gpt-6.1-sol"), "openai")
  assert.equal(id("unknown-relay", "", "gpt-oss-120b"), "other")
})

test("a provider that reports no cache is marked, whatever model it serves", () => {
  const profile = providerProfile("kiro", "", "claude-opus-5.5")
  assert.equal(profile.id, "kiro")
  assert.equal(profile.countsCache, false)
  assert.equal(profile.warmSeconds, null)
})

test("a vendor found by model alone does not lend its default write TTL", () => {
  const viaRelay = providerProfile("openrouter", "", "claude-sonnet-4")
  assert.equal(viaRelay.id, "anthropic")
  assert.equal(viaRelay.writesTtl, null)
  const direct = providerProfile("anthropic", "", "claude-sonnet-4")
  assert.equal(direct.writesTtl, "5m-default")
})

test("an unknown provider keeps the generic profile and magpie's five-minute warm window", () => {
  const profile = providerProfile("workbuddy-ai", "", "hy4free")
  assert.equal(profile.id, "other")
  assert.equal(profile.warmSeconds, 300)
  assert.deepEqual(profile.declared, [])
  assert.equal(profile.countsCache, true)
})

test("every profile that claims published TTLs cites a source", () => {
  for (const provider of ["anthropic", "moonshot", "openai", "codex", "deepseek", "google", "xai", "qwen", "zhipu"]) {
    const profile = providerProfile(provider)
    assert.ok(profile.source, `${provider} has no source`)
    assert.match(profile.source, /^https:\/\//)
    for (const item of profile.declared) {
      assert.ok(item.ttl, `${provider} has a declared TTL without a label`)
      assert.ok(item.kind, `${provider}'s ${item.ttl} has no kind`)
      assert.ok(item.note, `${provider}'s ${item.ttl} has no note`)
      if (item.seconds !== null) assert.ok(item.seconds > 0, `${provider}'s ${item.ttl} has no positive seconds`)
    }
  }
})

test("the source list has the vendor pages the profiles cite", () => {
  assert.match(SOURCES.anthropic, /anthropic|claude/)
  assert.match(SOURCES.openai, /openai/)
  assert.match(SOURCES.deepseek, /deepseek/)
  assert.match(SOURCES.gemini, /google/)
  assert.match(SOURCES.kimi, /kimi/)
  assert.match(SOURCES.qwen, /aliyun/)
  assert.equal(providerProfile("kiro").note.zh.length > 0, true)
})

test("a public profile carries the fields a page reads and no matcher", () => {
  const publicValue = publicProfile(providerProfile("anthropic"))
  assert.deepEqual(Object.keys(publicValue).sort(), [
    "countsCache", "declared", "id", "keepaliveSeconds", "label", "mechanism", "note", "source", "warmSeconds", "writesTtl",
  ])
  assert.equal(publicValue.id, "anthropic")
  assert.equal(publicValue.mechanism, "explicit")
  assert.ok(Array.isArray(publicValue.declared))
})
