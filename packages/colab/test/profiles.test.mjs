import "./network.mjs"
import { afterEach, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createProfile, profileEnv, profileSlug } from "../lib/profiles.mjs"
import { loopbackHost, loopbackUrl, openaiBase } from "../lib/loopback.mjs"
import { bootstrapSource } from "../lib/session.mjs"

const dirs = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function root() {
  const dir = await mkdtemp(join(tmpdir(), "magpie-colab-"))
  dirs.push(dir)
  return dir
}

test("two named profiles do not share ADC or session files", async () => {
  const dir = await root()
  const a = createProfile({ name: "work", root: dir })
  const b = createProfile({ name: "personal", root: dir })
  expect(a.cloudsdkConfig).not.toBe(b.cloudsdkConfig)
  expect(a.adcFile).not.toBe(b.adcFile)
  expect(a.sessionsFile).not.toBe(b.sessionsFile)
  expect(a.dir).not.toBe(b.dir)
  await writeFile(a.adcFile, JSON.stringify({ type: "authorized_user", refresh_token: "aaa" }))
  await writeFile(b.adcFile, JSON.stringify({ type: "authorized_user", refresh_token: "bbb" }))
  expect(JSON.parse(await readFile(a.adcFile, "utf8")).refresh_token).toBe("aaa")
  expect(JSON.parse(await readFile(b.adcFile, "utf8")).refresh_token).toBe("bbb")
})

test("emails that slug the same still get different directories", () => {
  expect(profileSlug("work@x.com")).not.toBe(profileSlug("work-x.com"))
})

test("profile env never inherits a machine-wide ADC", async () => {
  const dir = await root()
  const a = createProfile({ name: "alpha", root: dir })
  const b = createProfile({ name: "beta", root: dir })
  await writeFile(a.adcFile, "{}")
  const env = profileEnv(a, { base: { ...process.env, CLOUDSDK_CONFIG: "/machine-wide", GOOGLE_APPLICATION_CREDENTIALS: "/machine-adc.json" } })
  expect(env.CLOUDSDK_CONFIG).toBe(a.cloudsdkConfig)
  expect(env.CLOUDSDK_CONFIG).not.toBe("/machine-wide")
  expect(env.GOOGLE_APPLICATION_CREDENTIALS).toBe(a.adcFile)
  expect(env.GOOGLE_APPLICATION_CREDENTIALS).not.toBe("/machine-adc.json")
  const other = profileEnv(b, { base: env })
  expect(other.CLOUDSDK_CONFIG).toBe(b.cloudsdkConfig)
  expect(other.CLOUDSDK_CONFIG).not.toBe(a.cloudsdkConfig)
  expect(other.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined()
})

test("a loopback URL is accepted and a public one is refused", () => {
  expect(loopbackHost("127.0.0.1")).toBe(true)
  expect(loopbackHost("localhost")).toBe(true)
  expect(loopbackHost("::1")).toBe(true)
  expect(loopbackHost("::ffff:127.0.0.1")).toBe(true)
  expect(loopbackHost("0.0.0.0")).toBe(false)
  expect(loopbackHost("8.8.8.8")).toBe(false)
  expect(loopbackHost("example.com")).toBe(false)
  expect(openaiBase("http://127.0.0.1:3080")).toBe("http://127.0.0.1:3080/v1")
  expect(openaiBase("http://localhost:11434/v1")).toBe("http://localhost:11434/v1")
  expect(() => loopbackUrl("http://8.8.8.8:8080/v1")).toThrow(/127\.0\.0\.1/)
  expect(() => loopbackUrl("https://colab.research.google.com/v1")).toThrow(/not_loopback|127/)
})

test("the VM bootstrap binds 127.0.0.1 and never 0.0.0.0", () => {
  const src = bootstrapSource()
  expect(src).toContain('HOST = os.environ.get("MAGPIE_COLAB_HOST", "127.0.0.1")')
  expect(src).toContain("--host")
  expect(src).toContain("127.0.0.1")
  expect(src.includes("0.0.0.0")).toBe(false)
  expect(src).toContain("MAGPIE_COLAB_REFUSED_HOST")
  expect(src).toContain("OLLAMA_HOST")
  expect(src).toContain("llama-cpp-python")
  expect(src).toContain("huggingface-hub")
  expect(src).toContain("abetlen.github.io/llama-cpp-python/whl")
  expect(src).toContain("Qwen/Qwen2.5-1.5B-Instruct-GGUF")
})
