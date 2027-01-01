import { execFile as execFileCb, spawn as spawnCb } from "node:child_process"
import { existsSync } from "node:fs"
import { access } from "node:fs/promises"
import { delimiter, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { ADC_SCOPES, profileEnv, platformSupported, unsupportedPlatformMessage } from "./profiles.mjs"

const execFileDefault = promisify(execFileCb)
const REAPER_PATH = join(dirname(fileURLToPath(import.meta.url)), "reaper.mjs")

export function colabError(message, extra = {}) {
  return Object.assign(new Error(message), { status: 503, code: "colab", ...extra })
}

export function which(name, env = process.env) {
  const configured = name === "colab" ? env.MAGPIE_COLAB_BIN : name === "gcloud" ? env.MAGPIE_GCLOUD_BIN : undefined
  if (configured) return configured
  const pathKey = env.PATH ? "PATH" : "Path"
  for (const dir of String(env[pathKey] || env.Path || "").split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, name)
    if (existsSync(candidate)) return candidate
  }
  return name
}

export async function requireBin(name, env = process.env) {
  const bin = which(name, env)
  try {
    await access(bin)
    return bin
  } catch {
    if (name === "colab") {
      throw colabError("google-colab-cli not found. Install it with `uv tool install google-colab-cli` and make `colab` available on PATH.", { status: 500, code: "cli_missing" })
    }
    throw colabError("gcloud not found. Install Google Cloud CLI; Colab multi-account isolation uses per-profile ADC (`gcloud auth application-default login`).", { status: 500, code: "cli_missing" })
  }
}

function runSpawn(spawn, bin, args, { env, stdin, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      const error = colabError(`${bin} ${args[0] ?? ""} failed (timed out)`, { status: 500, code: "cli" })
      error.stdout = stdout
      error.stderr = stderr
      reject(error)
    }, timeoutMs)
    timer.unref?.()
    child.stdout?.setEncoding("utf8")
    child.stderr?.setEncoding("utf8")
    child.stdout?.on("data", (c) => { stdout += c })
    child.stderr?.on("data", (c) => { stderr += c })
    child.on("error", (error) => {
      clearTimeout(timer)
      if (error.code === "ENOENT") reject(colabError(`${bin} was not found on PATH`, { status: 500, code: "cli_missing" }))
      else reject(error)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      if (code === 0) return resolve({ stdout, stderr, env })
      const blob = `${stdout}\n${stderr}`
      const err = colabError(`${bin} ${args[0] ?? ""} failed`, {
        status: /quota|503|resource/i.test(blob) ? 503 : 500,
        code: /quota/i.test(blob) ? "gpu_quota" : "cli",
      })
      err.stdout = stdout
      err.stderr = stderr
      reject(err)
    })
    if (stdin != null) {
      child.stdin.write(typeof stdin === "string" ? stdin : stdin)
      child.stdin.end()
    } else {
      child.stdin.end()
    }
  })
}

export function createCli(deps = {}) {
  const execFile = deps.execFile ?? execFileDefault
  const spawn = deps.spawn ?? spawnCb
  const envBase = deps.env ?? process.env
  const timeout = deps.timeout ?? 120_000
  const colabBin = deps.colabBin
  const gcloudBin = deps.gcloudBin

  async function run(bin, args, { profile, stdin, forGcloudLogin = false, timeoutMs = timeout } = {}) {
    const env = profile ? profileEnv(profile, { base: envBase, forGcloudLogin }) : { ...envBase }
    if (stdin != null) return runSpawn(spawn, bin, args, { env, stdin, timeoutMs })
    try {
      const { stdout, stderr } = await execFile(bin, args, {
        env,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        encoding: "utf8",
        windowsHide: true,
      })
      return { stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), env }
    } catch (error) {
      if (error.code === "ENOENT") throw colabError(`${bin} was not found on PATH`, { status: 500, code: "cli_missing" })
      const err = colabError(`${bin} ${args[0] ?? ""} failed${error.killed ? " (timed out)" : ""}`, {
        status: /quota|503|resource/i.test(String(error.stderr || error.message)) ? 503 : 500,
        code: /quota/i.test(String(error.stderr || error.message)) ? "gpu_quota" : "cli",
      })
      err.stdout = String(error.stdout ?? "")
      err.stderr = String(error.stderr ?? "")
      throw err
    }
  }

  async function colab(profile, args, opts = {}) {
    if (!platformSupported() && !opts.allowWindows) throw colabError(unsupportedPlatformMessage(), { status: 400, code: "unsupported_platform" })
    const bin = colabBin ?? await requireBin("colab", envBase)
    return run(bin, ["--auth", "adc", "--config", profile.sessionsFile, ...args], { profile, ...opts })
  }

  async function gcloud(profile, args, opts = {}) {
    const bin = gcloudBin ?? await requireBin("gcloud", envBase)
    return run(bin, [...args, "--quiet"], { profile, ...opts })
  }

  return {
    spawn,
    envBase,
    execFile,
    colabBin,
    gcloudBin,
    openTunnel: deps.openTunnel,
    colab,
    gcloud,
    async whoami(profile) {
      try {
        const { stdout } = await colab(profile, ["whoami"])
        return /[\w.+\-]+@[\w.\-]+/.exec(stdout)?.[0]
      } catch {
        return undefined
      }
    },
    async usageText(profile) {
      const { stdout, stderr } = await colab(profile, ["usage"])
      return `${stdout}\n${stderr}`
    },
    async sessions(profile) {
      const { stdout } = await colab(profile, ["sessions"])
      return stdout
    },
    async createSession(profile, { gpu, highMem = false, name } = {}) {
      const session = name || profile.sessionName
      const args = ["new", "-s", session]
      if (gpu && gpu !== "cpu") args.push("--gpu", gpu)
      if (highMem) args.push("--high-mem")
      await colab(profile, args, { timeoutMs: 5 * 60_000 })
      return session
    },
    async stopSession(profile, name) {
      await colab(profile, ["stop", "-s", name || profile.sessionName])
    },
    async exec(profile, session, code, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? 10 * 60_000
      // `colab exec` fails a cell that prints nothing for --timeout seconds
      // (30 by default). magpie's own deadline is the limit.
      return colab(profile, ["exec", "-s", session, "--timeout", String(Math.ceil(timeoutMs / 1000))], { stdin: code, timeoutMs })
    },
    spawnLogin(profile, args = []) {
      const bin = gcloudBin ?? which("gcloud", envBase)
      const env = profileEnv(profile, { base: envBase, forGcloudLogin: true })
      env.BROWSER = process.platform === "win32" ? "cmd /c rem %s" : "true"
      return spawn(bin, [
        "auth", "application-default", "login",
        "--no-launch-browser",
        `--scopes=${ADC_SCOPES}`,
        ...args,
      ], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
    },
    spawnReaper(payload) {
      const child = spawn(process.execPath, [REAPER_PATH, JSON.stringify({
        ...payload,
        colabBin: payload.colabBin ?? colabBin ?? which("colab", envBase),
      })], { detached: true, stdio: "ignore", env: envBase, windowsHide: true })
      child.unref?.()
      child.on?.("error", () => {})
      return child.pid
    },
  }
}
