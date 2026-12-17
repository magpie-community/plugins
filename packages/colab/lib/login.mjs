import { readFile, stat } from "node:fs/promises"
import { ADC_SCOPES } from "./profiles.mjs"

const LOGIN_WAIT_MS = 15 * 60 * 1000
const LOGIN_START_MS = 60_000
const AUTH_URL = /https:\/\/accounts\.google\.com\/[^\s"'<>]+/

export function lastLine(text) {
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return lines.at(-1) ?? ""
}

function stop(child) {
  try { child.stdin?.end() } catch {}
  try { child.kill() } catch {}
}

// Wrap gcloud's remote copy-paste ADC login into this profile's CLOUDSDK_CONFIG.
// Magpie opens the URL and takes the code; gcloud writes
// application_default_credentials.json. The official Colab CLI is then used
// with --auth adc. This is colab-api-multi's stack, not a second OAuth client.
export function startAdcLogin(cli, profile, { waitMs = LOGIN_WAIT_MS, startMs = LOGIN_START_MS } = {}) {
  let child
  try {
    child = cli.spawnLogin(profile)
  } catch (err) {
    return Promise.resolve({ error: `couldn't run gcloud: ${err.message}` })
  }
  return new Promise((resolve) => {
    let out = ""
    let settled = false
    let exited = null
    const waiters = []
    const settle = (value) => {
      if (settled) return
      settled = true
      clearTimeout(startTimer)
      resolve(value)
    }
    const startTimer = setTimeout(() => {
      stop(child)
      settle({ error: `gcloud didn't print a sign-in link within ${Math.round(startMs / 1000)}s${lastLine(out) ? ` (${lastLine(out)})` : ""}` })
    }, startMs)
    const waitTimer = setTimeout(() => stop(child), waitMs)
    waitTimer.unref?.()
    const read = (data) => {
      out += data
      const link = AUTH_URL.exec(out)?.[0]
      if (link) settle({ url: link.replace(/[),.;]+$/, ""), finish, child })
    }
    child.stdout?.setEncoding?.("utf8")
    child.stderr?.setEncoding?.("utf8")
    child.stdout?.on("data", read)
    child.stderr?.on("data", read)
    child.stdin?.on("error", () => {})
    child.on("error", (err) => {
      exited = { code: null, err }
      for (const w of waiters.splice(0)) w()
      settle({ error: err.code === "ENOENT"
        ? "gcloud CLI was not found; install Google Cloud CLI"
        : `couldn't run gcloud: ${err.message}` })
    })
    child.on("close", (code) => {
      clearTimeout(waitTimer)
      exited = exited ?? { code }
      for (const w of waiters.splice(0)) w()
      if (!settled) settle({ error: `gcloud exited before printing a sign-in link${lastLine(out) ? `: ${lastLine(out)}` : ""}` })
    })

    async function finish(code, { signal, finishMs = 60_000 } = {}) {
      const value = String(code ?? "").trim()
      if (!value || /[\r\n]/.test(value)) {
        stop(child)
        return { error: "paste the authorization code the Google page shows" }
      }
      if (exited) return { error: "this sign-in is over; start it again" }
      const before = await stat(profile.adcFile).then((s) => s.mtimeMs, () => 0)
      const done = new Promise((resolveDone) => waiters.push(resolveDone))
      let timer
      const late = new Promise((resolveLate) => { timer = setTimeout(() => resolveLate("late"), finishMs) })
      const onAbort = () => stop(child)
      signal?.addEventListener?.("abort", onAbort, { once: true })
      try {
        child.stdin.write(value + "\n")
        const how = await Promise.race([done, late])
        if (how === "late") {
          stop(child)
          return { error: `gcloud didn't finish the sign-in within ${Math.round(finishMs / 1000)}s` }
        }
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener?.("abort", onAbort)
      }
      const written = await stat(profile.adcFile).then((s) => s.mtimeMs > before || s.mtimeMs === before && s.size > 0, () => false)
      if (!written && (exited?.code ?? 1) !== 0) {
        return { error: `gcloud did not write ADC for profile ${profile.name}${lastLine(out) ? `: ${lastLine(out)}` : ""}` }
      }
      return { ok: true, adcFile: profile.adcFile }
    }
  })
}

export async function adcLooksPresent(file) {
  try {
    const raw = await readFile(file, "utf8")
    const data = JSON.parse(raw)
    return data && typeof data === "object" && (data.type === "authorized_user" || data.type === "service_account" || data.client_id || data.refresh_token)
  } catch {
    return false
  }
}

export { ADC_SCOPES, LOGIN_WAIT_MS, LOGIN_START_MS }
