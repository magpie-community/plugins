// Signs in to mira.pro in a real browser and puts the account into Magpie.
//
//   node tools/login.mjs                      # headed Camoufox window, default proxy
//   node tools/login.mjs --email a@b.com
//   node tools/login.mjs --headless --timeout 300
//   node tools/login.mjs --no-import          # only write the token JSON
//
// Step 1 is tools/login.py: it opens https://mira.pro/signin in a Camoufox
// profile, waits for /api/auth/me to answer 200, and writes the token JSON
// (~/.mirasim/logins/<userId>.json). Step 2 is the same import path
// tools/import.mjs uses: saveAccount → refresh → limitsFor → plugin-auth.json,
// so the account shows up in Magpie and the loopback proxy can route to it.
import { spawn } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { internals } from "../provider.mjs"
import { stopSidecar } from "../egress.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const PYTHON = process.env.MIRA_PYTHON || (process.platform === "win32" ? "python" : "python3")
const AUTH_FILE = process.env.MAGPIE_PLUGIN_AUTH || join(homedir(), ".config", "magpie", "plugin-auth.json")

function parseArgs(argv) {
  const out = { email: null, proxy: undefined, timeout: null, headless: false, import: true, register: true, json: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "--email") out.email = argv[++i]
    else if (a === "--proxy") out.proxy = argv[++i]
    else if (a === "--timeout") out.timeout = argv[++i]
    else if (a === "--headless") out.headless = true
    else if (a === "--no-import") out.import = false
    else if (a === "--no-register") out.register = false
    else if (a === "--json") out.json = true
    else if (a === "--help" || a === "-h") out.help = true
    else throw new Error(`unknown argument: ${a}`)
  }
  return out
}

const USAGE = `usage: node tools/login.mjs [--email <hint>] [--proxy <url>] [--timeout <seconds>]
                              [--headless] [--no-import] [--no-register] [--json]`

function runPython(opts) {
  const args = [join(HERE, "login.py")]
  if (opts.email) args.push("--email", opts.email)
  if (opts.proxy !== undefined) args.push("--proxy", opts.proxy)
  if (opts.timeout) args.push("--timeout", String(opts.timeout))
  if (opts.headless) args.push("--headless", "1")

  return new Promise((resolve) => {
    const child = spawn(PYTHON, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: false })
    let result = null
    let tail = ""
    const onLine = (line) => {
      if (!line) return
      if (line.startsWith("RESULT ")) {
        try {
          result = JSON.parse(line.slice(7))
        } catch (e) {
          tail = `${tail}\n${line}`.slice(-2000)
        }
        return
      }
      if (!opts.json) console.log(line)
    }
    let buf = ""
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8")
      const parts = buf.split(/\r?\n/)
      buf = parts.pop() ?? ""
      for (const line of parts) onLine(line.trimEnd())
    })
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8")
      tail = `${tail}\n${text}`.slice(-2000)
      if (!opts.json) process.stderr.write(text)
    })
    child.on("close", (code) => {
      if (buf.trim()) onLine(buf.trimEnd())
      resolve({ code, result, tail })
    })
    child.on("error", (err) => resolve({ code: -1, result: null, tail: String(err) }))
  })
}

function readAuth() {
  try {
    return JSON.parse(readFileSync(AUTH_FILE, "utf8"))
  } catch {
    return {}
  }
}

function writeAuth(auth) {
  writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2), "utf8")
}

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (e) {
    console.error(`${e.message}\n${USAGE}`)
    return 2
  }
  if (opts.help) {
    console.log(USAGE)
    return 0
  }
  // A bare name ("python3") is resolved on PATH by spawn itself; only a path
  // can be checked here, and only a path is worth a clear message.
  if ((PYTHON.includes("/") || PYTHON.includes("\\")) && !existsSync(PYTHON)) {
    console.error(`python not found at ${PYTHON} (set MIRA_PYTHON)`)
    return 2
  }

  const { code, result, tail } = await runPython(opts)
  if (!result?.ok) {
    const why = result?.error || tail.trim().split("\n").slice(-3).join(" ") || `login.py exited ${code}`
    if (opts.json) console.log(JSON.stringify({ ok: false, error: why }))
    else console.error(`sign-in failed: ${why}`)
    return 3
  }

  const tokenPath = result.path
  if (!tokenPath || !existsSync(tokenPath)) {
    console.error(`login.py reported ${tokenPath || "(no path)"}, which is not there`)
    return 3
  }
  const say = (...args) => {
    if (!opts.json) console.log(...args)
  }
  say(`token json: ${tokenPath}`)
  if (!opts.import) {
    if (opts.json) console.log(JSON.stringify({ ...result, imported: false }))
    return 0
  }

  const fromToken = internals.importMany(tokenPath)[0]
  if (!fromToken) {
    console.error(`${tokenPath}: no access token found`)
    return 3
  }
  let account = internals.saveAccount({ ...fromToken, userId: fromToken.userId, source: tokenPath })
  try {
    const renewed = await internals.refresh(account, true)
    if (renewed?.access) account = renewed
  } catch (e) {
    say(`  refresh failed: ${e?.message ?? e}`)
  }

  let limits = null
  try {
    limits = await internals.limitsFor(account)
  } catch (e) {
    say(`  limits failed: ${e?.message ?? e}`)
  }
  const win = limits?.windows?.[0]
  const label = account.name ?? account.userId
  const device = internals.deviceFor(account)

  let key = null
  if (opts.register) {
    const auth = readAuth()
    const known = Object.entries(auth).find(
      ([k, v]) =>
        (k === "mira" || k.startsWith("mira#")) &&
        (v?.metadata?.userId === account.userId || v?.accountId === account.userId),
    )
    key = known?.[0] ?? `mira#${String(account.userId).slice(-6)}`
    auth[key] = {
      type: "api",
      key: account.access,
      accountId: account.userId,
      metadata: {
        userId: account.userId,
        name: account.name ?? account.userId,
        exp: account.exp ?? 0,
        source: tokenPath,
      },
    }
    writeAuth(auth)
  }

  if (opts.json) {
    console.log(
      JSON.stringify({
        ok: true,
        path: tokenPath,
        userId: account.userId,
        name: account.name ?? null,
        plan: account.plan ?? null,
        exp: account.exp ?? 0,
        budget: win?.budget ?? null,
        used: win?.used ?? null,
        key,
        device: device?.deviceId ?? null,
        imported: true,
      }),
    )
    return 0
  }
  console.log(
    `${account.userId}  ${label}  plan=${account.plan ?? "?"}` +
      `  exp=${account.exp ? new Date(account.exp * 1000).toISOString() : "-"}` +
      (win ? `  budget=${win.budget} used=${Number(win.used).toFixed(4)}` : "  limits=unavailable"),
  )
  if (key) console.log(`plugin-auth.json: ${key}  device=${device?.deviceId ?? "none"}`)
  console.log(`accounts in store: ${internals.listAccounts().length}`)
  return 0
}

const code = await main()
stopSidecar()
setTimeout(() => process.exit(code), 150)
