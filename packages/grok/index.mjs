// Grok (SuperGrok / X Premium+) through the Grok Build CLI's own sign-in.
//
// The CLI (https://x.ai/cli) signs in with a device code and keeps the
// sign-in in its home (GROK_HOME, else ~/.grok) as auth.json. This plugin
// only reads that file: the CLI refreshes the token, which changes each
// time, so a token about to expire is renewed by running the CLI there
// (`grok models`), never by the plugin itself. Requests go to the CLI's
// backend, which speaks OpenAI's Responses API, signed as the CLI signs
// them.
import { spawn, execFile } from "node:child_process"
import { accessSync, closeSync, constants as fsc, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path"
import { createHash, randomBytes } from "node:crypto"
import { STATUS_CODES } from "node:http"

const PROVIDER = "grok"
const BASE = "https://cli-chat-proxy.grok.com/v1"
const CLIENT_VERSION = "1.0.41"
const CPA_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828"
const CPA_SCOPE = `https://auth.x.ai::${CPA_CLIENT_ID}`
const LOOP_CHECKS = [["x-grok-doom-loop-check", "1024"], ["x-grok-exact-repetition-check", "64"]]
const REFRESH_MARGIN = 5 * 60 * 1000 // a token this close to its end is renewed before a request
const LEAD_MS = REFRESH_MARGIN // and this close, magpie renews it ahead of time (auth.refresh)
const LINK_WAIT = 30 * 1000
// waits.renew is how long a request, model list or usage read Grok turned
// away waits on Grok Build's renewal before it gives up on it: the run
// goes on, and whoever asks next takes what it gave (plugins#818)
const waits = { renew: 15 * 1000 }
// TURNED_AWAY are the words of a 401 in which Grok judged the token
// itself: cli-chat-proxy answers a token it doesn't take, in under a
// second, `{"error":"Invalid or expired credentials (auth_kind=…,
// upstream=Unauthenticated, reason=…)"}`. Any other 401, such as the
// `{"error":"Authentication required"}` that came after 78–114 s on a token
// that worked again minutes later (plugins#818), isn't that judgement.
const TURNED_AWAY = /invalid or expired credentials/i
const RETRY_SECS = 60 // the Retry-After of a refusal that passes by itself
const INSTALL = process.platform === "win32" ? "irm https://x.ai/cli/install.ps1 | iex" : "curl -fsSL https://x.ai/cli/install.sh | bash"
// NO_CLI is what a sign-in without Grok Build says: how to install it, and
// that one put somewhere else by hand (a container with no shell to run the
// installer) is taken from GROK_BIN_DIR, as the installer's own folder is,
// while one found on PATH has to be under a .grok folder (yetone/magpie#2223)
const NO_CLI = `install Grok Build first: ${INSTALL}; or set GROK_BIN_DIR to the folder holding its grok binary`

// the tool types Grok's backend takes; it turns the whole request away over another
const TOOLS = new Set(["function", "web_search", "x_search", "image_generation", "collections_search", "file_search",
  "code_execution", "code_interpreter", "mcp", "shell", "tool_search"])

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
const LINK = /https:\/\/\S+/

// linkIn is the page a line of `grok login` gives to open, "" for none: a
// line saying it failed names the endpoint it couldn't reach (`Error: error
// sending request for url (https://auth.x.ai/oauth2/device/code): …`),
// which is no page to open.
const linkIn = (line) => (/\berror\b/i.test(line) ? "" : (line.match(LINK)?.[0] ?? ""))

// ---- the CLI ------------------------------------------------------------------

// cliHome is where the CLI keeps its own sign-in and settings.
function cliHome() {
  return process.env.GROK_HOME || join(homedir(), ".grok")
}

// ownHomes is where this plugin keeps a sign-in made beside the CLI's own.
function ownHomes() {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode-grok-auth")
}

function isFile(p) {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

// isGrokBuild tells xAI's grok from any other program by that name: its
// installer keeps it under the grok home.
function isGrokBuild(p) {
  let real = p
  try {
    real = realpathSync(p)
  } catch {}
  return real.replaceAll("\\", "/").toLowerCase().includes("/.grok/")
}

// executable finds the CLI, first to last: the installer's bin
// (GROK_BIN_DIR, GROK_HOME/bin, ~/.grok/bin), each folder on PATH, then
// ~/.local/bin; those two only when it is really Grok Build.
function executable() {
  const name = process.platform === "win32" ? "grok.exe" : "grok"
  const home = homedir()
  const seen = new Set()
  const out = []
  const add = (dir, own) => {
    if (!dir || !isAbsolute(dir)) return
    const p = join(dir, name)
    const k = process.platform === "win32" ? p.toLowerCase() : p
    if (seen.has(k)) return
    seen.add(k)
    out.push({ p, own })
  }
  add(process.env.GROK_BIN_DIR, true)
  add(join(cliHome(), "bin"), true)
  if (home) add(join(home, ".grok", "bin"), true)
  for (const d of (process.env.PATH ?? "").split(delimiter)) add(d.trim(), false)
  if (home) add(join(home, ".local", "bin"), false)
  for (const c of out) if (isFile(c.p) && (c.own || isGrokBuild(c.p))) return c.p
  return ""
}

// ---- Grok Build's unified build (plugins#1771) ---------------------------------
//
// Grok Build updates itself (auto_update in ~/.grok/config.toml), and a
// rollout can move it to its "unified" build, agent-host-<version>-<os>-<arch>
// in ~/.grok/downloads: ~/.grok/bin/grok is pointed at it (bin/grok →
// agent-host → ../downloads/agent-host-2.0.5-macos-aarch64; on Windows,
// which has no symlinks, bin\grok.exe is a copy of it), and
// ~/.grok/channel-switch.json records the switch: {"previous_target":
// "../downloads/grok-1.0.92-macos-aarch64", "binary": "agent-host",
// "channel": "unified", "rollout": true}. That build keeps its own
// sign-in and never reads nor renews auth.json: its `grok models` exits 0
// with the token as it was, so a renewal through it renews nothing. The
// native build it replaced stays in downloads (grok-1.0.92-macos-aarch64,
// .exe on Windows) and renews auth.json as before, so the sign-in is renewed
// with the newest such build. With none left, the failure says what
// happened and how to put the native build back.

// the names Grok Build's downloads go by here: grok-<version>-<os>-<arch>
// for a native build, agent-host-<version>-<os>-<arch> for the unified one
function platform() {
  const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform
  const own = { arm64: "aarch64", x64: "x86_64" }[process.arch] ?? process.arch
  // a Mac runs either (Rosetta), and a Node under Rosetta says x64 on Apple silicon
  return { os, arches: os === "macos" ? [...new Set([own, "aarch64", "x86_64"])] : [own] }
}
const NATIVE = /^grok-(1)\.(\d+)\.(\d+)(?:-[a-z0-9._]+)?-([a-z]+)-([a-z0-9_]+)$/
const UNIFIED = /^agent-host(?:-|$)/

// buildName is a file's name as Grok Build names its builds: lower case,
// without Windows' .exe
const buildName = (p) => basename(p).toLowerCase().replace(/\.exe$/, "")

// links are the paths p goes through, p first and the file it ends at last
function links(p) {
  const out = [p]
  for (let i = 0; i < 40; i++) {
    let to
    try {
      to = readlinkSync(p)
    } catch {
      break
    }
    p = resolve(dirname(p), to)
    out.push(p)
  }
  return out
}

// downloadDirs are where Grok Build keeps its builds for the grok at exe:
// the folder its link ends in, the downloads beside its bin, and those of
// the CLI's home and of ~/.grok
function downloadDirs(exe, chain) {
  const dirs = []
  const add = (d) => {
    if (d && !dirs.includes(d)) dirs.push(d)
  }
  for (const p of chain.slice(1)) if (basename(dirname(p)).toLowerCase() === "downloads") add(dirname(p))
  add(join(dirname(dirname(exe)), "downloads"))
  add(join(cliHome(), "downloads"))
  if (homedir()) add(join(homedir(), ".grok", "downloads"))
  return dirs
}

function runnable(p) {
  if (!isFile(p)) return false
  if (process.platform === "win32") return /\.exe$/i.test(p)
  try {
    accessSync(p, fsc.X_OK)
    return true
  } catch {
    return false
  }
}

// builds are the builds in dirs made for this system: the native ones
// with a version, newest first, the unified ones, and plain, the native
// grok-<os>-<arch> the installer downloads, of no version said
function builds(dirs) {
  const { os, arches } = platform()
  const out = []
  for (const d of dirs) {
    let names
    try {
      names = readdirSync(d)
    } catch {
      continue
    }
    for (const n of names) {
      if (process.platform === "win32" && !/\.exe$/i.test(n)) continue
      const name = buildName(n)
      const m = name.match(NATIVE)
      if (m && m[4] === os && arches.includes(m[5])) out.push({ p: join(d, n), name, kind: "native", v: [1, Number(m[2]), Number(m[3])], arch: arches.indexOf(m[5]) })
      else if (UNIFIED.test(name) && name.includes(`-${os}-`)) out.push({ p: join(d, n), name, kind: "unified" })
      else if (arches.some((a) => name === `grok-${os}-${a}`)) out.push({ p: join(d, n), name, kind: "plain" })
    }
  }
  const of = (k) => out.filter((b) => b.kind === k)
  const native = of("native").sort((a, b) => a.arch - b.arch || b.v[1] - a.v[1] || b.v[2] - a.v[2] || a.name.length - b.name.length)
  return { native, unified: of("unified"), plain: of("plain") }
}

// switchRecord is the channel switch Grok Build recorded beside the bin
// the grok at exe is in, null when there is none or it can't be read
function switchRecord(exe) {
  const homes = [dirname(dirname(exe)), cliHome()]
  if (homedir()) homes.push(join(homedir(), ".grok"))
  for (const h of homes) {
    try {
      const r = JSON.parse(readFileSync(join(h, "channel-switch.json"), "utf8"))
      if (r && typeof r === "object") return { ...r, at: h }
    } catch {}
  }
  return null
}

const same = (a, b) => {
  try {
    const x = statSync(a), y = statSync(b)
    return (x.ino && x.ino === y.ino && x.dev === y.dev) || x.size === y.size
  } catch {
    return false
  }
}

// unified says whether the grok at exe is the unified build, and how it
// is known: by a name on its way to the file it runs (a symlink into
// downloads), else by which build in downloads it is a copy of (Windows),
// else, for the grok in a bin Grok Build manages, by channel-switch.json.
// A name or copy of a native build is native, whatever the record says
// (the previous build put back by hand).
function unified(exe) {
  const chain = links(exe)
  // the first build named on the way decides; the last unified name is
  // the build itself (bin/agent-host → ../downloads/agent-host-2.0.5-…)
  let by = ""
  for (const p of chain) {
    const name = buildName(p)
    if (UNIFIED.test(name)) by = basename(p)
    else if (!by && name.startsWith("grok-")) return null
  }
  const dirs = downloadDirs(exe, chain)
  const all = builds(dirs)
  const rec = switchRecord(exe)
  const found = (build) => ({ build, dirs, native: all.native.filter((b) => runnable(b.p)), record: rec })
  if (by) return found(by)
  if (chain.length === 1) {
    const u = all.unified.find((b) => same(exe, b.p))
    const n = [...all.native, ...all.plain].some((b) => same(exe, b.p))
    if (u && !n) return found(basename(u.p))
    if (n) return null
  }
  // a copy of no build in downloads: the record says, for the grok in a
  // bin Grok Build manages, and only where a native build can take over,
  // as the record may be older than a build put back by hand
  if (!rec) return null
  const bin = dirname(exe)
  const managed = [join(rec.at, "bin"), process.env.GROK_BIN_DIR].some((d) => d && resolve(d) === resolve(bin))
  const says = String(rec.binary ?? "").toLowerCase() === "agent-host" || String(rec.channel ?? "").toLowerCase() === "unified"
  const r = managed && says ? found(rec.binary ? String(rec.binary) : "the unified build") : null
  return r?.native.length ? r : null
}

// cli is the Grok Build that renews a sign-in and signs one in: the grok
// found (executable), or for the unified build the newest native build in
// downloads. exe is "" when there is none to run; found is the grok found
// and rolled what is known of the unified build it is.
function cli() {
  const found = executable()
  if (!found) return { exe: "", found, rolled: null }
  const rolled = unified(found)
  if (!rolled) return { exe: found, found, rolled: null }
  return { exe: rolled.native[0]?.p ?? "", found, rolled }
}

// rolledOut is what a sign-in that only the unified build is left to
// renew says: what happened, and how to put the native build back and keep
// it. The unified build (Grok Build 2) signs in through Cursor: its login
// opens cursor.com's loginDeepControl, and it keeps a key-bound Cursor
// session for Cursor's servers, not the xAI sign-in Grok's API takes
// (agent-host 2.0.9, plugins#1910). The way back is its own
// `grok update --legacy-stable`, which keeps it off the unified build;
// that is offered only on the rollout, so the installer pinned to the
// version the switch replaced (else 1.0.92, which renewed, plugins#1771)
// is given too.
function rolledOut(found, rolled, what = "renew") {
  const prev = buildName(String(rolled.record?.previous_target ?? "")).match(NATIVE)
  const v = prev ? `1.${prev[2]}.${prev[3]}` : "1.0.92"
  const pin = process.platform === "win32"
    ? `& ([scriptblock]::Create((irm https://x.ai/cli/install.ps1))) -Version ${v}`
    : `curl -fsSL https://x.ai/cli/install.sh | bash -s ${v}`
  const config = join(rolled.record?.at ?? cliHome(), "config.toml")
  const doing = what === "renew" ? "can't renew the xAI sign-in magpie reads" : "can't make the xAI sign-in magpie reads"
  return `Grok Build updated itself to its unified build (${rolled.build} at ${found}). That build signs in through Cursor and keeps a Cursor session that only Cursor's servers take, so it ${doing}, and no native grok-1.x build is left in ${rolled.dirs[0]} to use instead. Go back to the native build with \`grok update --legacy-stable\`, which keeps Grok Build off the unified build; where that isn't offered, put the previous build back with \`${pin}\`, which points ${found} at it again, then keep it by setting auto_update = false in ${config}`
}

// envFor runs the CLI as the user runs it, in the given home. GROK_AUTH_PATH
// goes too: grok 1.0.62 keeps its sign-in at that file instead of
// home/auth.json, where this plugin reads it, so a login with it set
// finished signed in and left nothing here.
function envFor(home) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (["GROK_HOME", "GROK_AUTH_PATH", "GROK_AUTH_PROVIDER_COMMAND", "GROK_AUTH_EXPIRED"].includes(k.toUpperCase())) continue
    env[k] = v
  }
  env.GROK_HOME = home
  return env
}

// look reads the sign-in the CLI keeps in home: the first, by key, with a
// token. With none, why says what the file held instead.
//
// who is the account it is: its email, else its xAI user id (the token's
// subject when the file has none). grok 1.0.62 takes both from the
// sign-in's id_token and writes "email": null when that
// has no email claim (an xAI account signed in through X has none), and
// still says "✓ Signed in" (llllleo9 on 𝕏; seen with grok 1.0.62 in a
// sandbox, signed in against a stand-in auth.x.ai).
function look(home) {
  const file = join(home, "auth.json")
  let text
  try {
    text = readFileSync(file, "utf8")
  } catch (e) {
    return { c: null, why: e?.code === "ENOENT" ? `there is no ${file}` : `${file} can't be read (${e?.code ?? e?.message})` }
  }
  // an empty file, or one that isn't JSON, is most likely one the CLI is
  // writing as it is read (it rewrites auth.json when it renews): torn
  // says the read tells nothing, which read() tries again
  if (!text.trim()) return { c: null, why: `${file} is empty`, torn: true }
  let all
  try {
    all = JSON.parse(text)
  } catch {
    return { c: null, why: `${file} isn't JSON`, torn: true }
  }
  if (!all || typeof all !== "object" || Array.isArray(all)) return { c: null, why: `${file} holds no sign-in` }
  const keys = Object.keys(all).sort()
  for (const k of keys) {
    const c = all[k]
    if (CURSOR_SCOPE.test(k)) continue
    if (c && typeof c.key === "string" && c.key) {
      const t = Date.parse(c.expires_at ?? "")
      const email = typeof c.email === "string" ? c.email : ""
      const sub = cpaClaims(c.key)?.sub
      const user = (typeof c.user_id === "string" && c.user_id) || (typeof sub === "string" ? sub : "")
      const got = { key: c.key, email, user, who: email || user, expires: Number.isFinite(t) ? t : 0, issuer: c.oidc_issuer ?? "" }
      lastGood.set(home, got)
      return { c: got, why: "" }
    }
  }
  const cursor = keys.filter((k) => CURSOR_SCOPE.test(k))
  if (cursor.length) return { c: null, why: `${file} has only Grok Build 2's Cursor sign-in (${cursor.join(", ")}), which Cursor's servers take and Grok's don't`, cursor: true }
  return { c: null, why: keys.length ? `${file} has ${keys.join(", ")}, none with a token` : `${file} holds no sign-in` }
}

// CURSOR_SCOPE names the sign-ins Grok Build 2 (the unified build) keeps in
// auth.json beside, or instead of, the xAI one: a Cursor session
// ("credential_store_form access=cursor::session.key,
// refresh=cursor::session.refresh_token" in agent-host 2.0.9), and the
// Cursor API keys it trades for one. Their key is a token for Cursor's
// servers (api2.cursor.sh), which cli-chat-proxy.grok.com turns away. It
// sorts before the xAI scope ("https://auth.x.ai::…"), so taking the first
// token sent it as the xAI one (plugins#1910).
const CURSOR_SCOPE = /^cursor::/i

// lastGood is each home's last sign-in read whole.
const lastGood = new Map()
const TORN_TRIES = 6
const TORN_WAIT = 100

// read is look, a torn read (auth.json caught mid-write) tried again for
// about half a second; still torn, it is the last sign-in read whole there,
// as the CLI itself keeps its previous credentials when auth.json won't
// read ("auth reload: auth.json unreadable, keeping previous credentials").
// No lock is taken: the CLI's auth.json.lock is a flock it holds while it
// renews, which Node can't take, and a reader holding it could only hold a
// renewal back.
async function read(home) {
  let r = look(home)
  for (let i = 1; r.torn && i < TORN_TRIES; i++) {
    await new Promise((ok) => setTimeout(ok, TORN_WAIT))
    r = look(home)
  }
  if (r.torn && lastGood.has(home)) return { c: lastGood.get(home), why: "" }
  return r
}

// credential is the sign-in in home, null when there is none. A file that
// stays torn, with nothing read there before, is unknown, not "not signed
// in": that is an error saying so.
async function credential(home) {
  const r = await read(home)
  if (r.torn) throw new Error(`Grok Build's sign-in couldn't be read (${r.why}); it may be mid-write, try again in a moment`)
  return r.c
}

// shared is whether home is Grok Build's own, which opening Grok Build
// renews; a home of this plugin's (a second account, an imported one) only
// this plugin's runs of the CLI ever touch.
function shared(home) {
  return resolve(home) === resolve(cliHome())
}

// homeHere is the folder on this computer that holds auth's sign-in. The
// saved sign-in names it by its whole path on the computer it was made on,
// and magpie's sync carries that to the others, where the path need not
// exist (macOS's /Users/… on Linux): there it is the folder of the same
// name among this plugin's own, else a folder here that holds the same
// account, never another one's. One this computer signed in to a different
// account is no stand-in, so with none the error says what to do. What is
// saved stays as it is: written over with this computer's path, the next
// sync would break the computer it came from.
async function homeHere(auth) {
  const home = auth?.refresh
  if (!home || shared(home) || existsSync(home)) return home
  const own = ownHomes()
  const name = home.match(/[\\/]opencode-grok-auth[\\/](\w+)[\\/]?$/)?.[1]
  if (name && existsSync(join(own, name))) return join(own, name)
  const who = String(auth.accountId ?? "").trim().toLowerCase()
  let ended = ""
  let torn = ""
  for (const h of who ? [cliHome(), ...homesIn(own)] : []) {
    const r = await read(h)
    if (r.torn) torn ||= r.why
    if (![r.c?.email, r.c?.user].some((x) => x && x.toLowerCase() === who)) continue
    if (!endedFor(h, r.c.key)) return h
    ended ||= h
  }
  if (ended) return ended
  // one that can't be read now may be the account's: unknown, not signed out
  if (torn) throw new Error(`Grok Build's sign-in couldn't be read (${torn}); it may be mid-write, try again in a moment`)
  throw told(home, "", Object.assign(new Error(notHere()), { final: true }))
}

function homesIn(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(dir, e.name)).sort()
  } catch {
    return []
  }
}

// notHere says the account's sign-in folder isn't on this computer and no
// other here holds the account, and what to do about it.
function notHere() {
  const not = "This Grok account's sign-in folder isn't on this computer (it was signed in on another one, or the folder was removed)"
  const cursor = look(cliHome()).cursor ? "; Grok Build here has only a Cursor sign-in, which Grok doesn't take" : ""
  const { exe, found, rolled } = cli()
  if (rolled && !exe) return `${not}${cursor}. ${rolledOut(found, rolled, "sign in")}`
  return `${not}${cursor}. Sign Grok Build in here to the same account with \`${loginCmd()}\`, or add the account in magpie again on this computer`
}

// loginCmd is the command that signs Grok Build in where this plugin reads
// the sign-in: `grok login`, or, where grok is the unified build, whose
// login makes no xAI sign-in (plugins#1771; a Cursor one, plugins#1910),
// the native build's own.
function loginCmd() {
  const { exe, rolled } = cli()
  return rolled && exe ? `${exe} login` : "grok login"
}

// notSignedIn says a home holds no sign-in, and what makes one. Where
// grok is the unified build and no native build is left, no login run
// here makes one (its login is a Cursor one), so it says how to go back;
// a Cursor sign-in that build left is named (plugins#1910).
function notSignedIn(home) {
  if (!shared(home)) return "Grok is not signed in for this account any more; add the account in magpie again"
  const r = look(home)
  const not = r.cursor ? `Grok is not signed in with xAI: ${r.why}` : "Grok is not signed in"
  const { exe, found, rolled } = cli()
  if (rolled && !exe) return `${not}. ${rolledOut(found, rolled, "sign in")}`
  return `${not}; run \`${loginCmd()}\``
}

// cliSaid is what a `grok models` that renewed nothing said: how it ended
// and what it logged of its renewal (verdict), else its last line. A
// native build run for the unified one (plugins#1771) is named by its own
// name. A failure kept from an earlier run (holding) carries what was said
// then.
function cliSaid(r) {
  if (!r) return ""
  if (typeof r.why === "string") return r.why
  if (r.late) return ` (${r.name ?? "grok"} models was still running after ${waits.renew / 1000}s)`
  const last = r.verdict?.text || (r.stderr || r.stdout || "").replace(ANSI, "").split("\n").map((l) => l.trim()).filter(Boolean).at(-1)?.slice(0, 200)
  const how = !r.err ? "ran and left the same token" : r.err.killed ? "timed out" : `exited ${r.err.code ?? "with an error"}`
  const took = r.ms >= 1000 ? ` in ${Math.round(r.ms / 1000)}s` : ""
  return ` (${r.name ?? "grok"} models ${how}${took}${last ? `: ${last}` : ""})`
}

// passing says a 401 on a token Grok Build left as it was is a refusal
// that passes by itself, not a sign-in to make again: Grok's words aren't
// its judgement of the token (TURNED_AWAY), the token isn't past its end,
// and the CLI didn't fail renewing it (it ran, or was still running). A
// token Grok really turned away, or one the CLI failed to renew, is
// unrenewed as before.
function passing(c, r, said) {
  if (typeof said !== "string" || TURNED_AWAY.test(said)) return false
  if (c.expires && c.expires <= Date.now()) return false
  if (typeof r?.ran === "boolean") return r.ran // a failure kept from an earlier run
  return !r?.err || !!r.err.killed || !!r.late
}

// transient is such a refusal: what Grok said, that the sign-in stands,
// and that it is tried again later.
function transient(c, r, said) {
  const till = c.expires ? `, good till ${new Date(c.expires).toISOString()}` : ""
  const words = said.trim().slice(0, 200) || "an empty 401"
  return Object.assign(
    new Error(`Grok refused the request (${words}) on a sign-in that still holds: Grok Build left the token as it was${till}${cliSaid(r)}. Such a refusal has passed by itself within minutes; the account is tried again then, with no new sign-in needed`),
    { transient: true },
  )
}

// unrenewed is a token Grok turned away, or one past its end, that Grok
// Build, run in its home, didn't replace: the CLI couldn't renew it (xAI's renewal failing, or
// a refresh token used up elsewhere), which signing in with `grok login`
// in ~/.grok doesn't help where the account's home is the plugin's own.
// native is the native build run in place of the unified one, whose
// Grok Build renews nothing when opened (plugins#1771).
function unrenewed(home, r, native = "") {
  if (healing(r)) return Object.assign(new Error(selfHealing(home, r)), { unrenewed: true })
  const how = shared(home)
    ? native
      ? `run ${native} and send it a message, which renews the sign-in magpie reads (Grok Build itself runs its unified build now, which doesn't)`
      : "open Grok Build and send it a message, which renews the sign-in magpie reads"
    : "this account's sign-in is kept apart from Grok Build's own, so opening Grok Build doesn't renew it: add the account in magpie again"
  return Object.assign(new Error(`Grok Build couldn't renew the sign-in${cliSaid(r)}; ${how}`), { unrenewed: true })
}

// healing is whether Grok Build said its renewal failed in a way that
// passes by itself (Failed(SelfHealing): xAI's token endpoint failing or
// slow, or not reached), in the run r or the failure kept from it.
function healing(r) {
  return !!(r?.verdict?.healing || r?.healing)
}

// selfHealing is such a renewal that still fails: what Grok Build logged,
// for how long, and that nothing is to be signed in again. `grok models`
// gives the token exchange about 5 s (grok 1.0.67 against a stand-in
// auth.x.ai that answered after 3.5 s renewed, after 6.5 s didn't), so a
// slow way to auth.x.ai is the usual cause (plugins#1711).
function selfHealing(home, r) {
  const t = loadState(home)
  const mins = t?.since ? Math.round((backoff.now() - t.since) / 60000) : 0
  const lasted = mins >= 1 ? `, failing for ${mins} min` : ""
  return `Grok Build couldn't renew the sign-in${cliSaid(r)}${lasted}. Grok Build counts this as a failure that passes by itself (xAI's sign-in server failing, or not answering in time from here), so it is tried again and nothing needs signing in again; if it goes on, check that this computer reaches auth.x.ai, through the proxy set in magpie where one is needed`
}

// dead is a token Grok turned away even as Grok Build had just renewed it.
function dead(home) {
  return shared(home)
    ? `Grok turned away Grok Build's sign-in even after renewing it; run \`${loginCmd()}\` to sign Grok Build in afresh`
    : "Grok turned away this account's sign-in even after renewing it; add the account in magpie again"
}

// A grok that can't be started at all is a run that failed too: execFile
// throws where the system refuses the file (EUNKNOWN for a grok.exe that
// isn't a program on Windows, ENOEXEC on macOS) rather than calling back,
// which renewals took as their own failure and showed raw (plugins#1773).
// pid is the run's process, whose lines in the CLI's own log are its
// (verdict).
function run(file, args, opts) {
  const at = Date.now()
  return new Promise((resolve) => {
    let child
    const done = (err, stdout, stderr) => resolve({ err, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), ms: Date.now() - at, at, pid: child?.pid })
    try {
      child = execFile(file, args, { timeout: 30000, ...opts }, done)
    } catch (err) {
      done(err, "", "")
    }
  })
}

// verdict is what the run pid of Grok Build logged of its renewal in
// home/logs/unified.jsonl, null when it logged nothing there. The CLI
// tells nothing of it on stdout or stderr: a `grok models` whose renewal
// failed exits 0 with the model list it shows signed out ("You are not
// authenticated." … "  - grok-4.5"), and only its log says why (grok
// 1.0.50, 1.0.67, each against a stand-in auth.x.ai, plugins#1711):
//   auth: silent refresh {"outcome":"Failed(SelfHealing)"} (or Renewed,
//     Failed(ManualLogin), Failed(ProviderLogin))
//   oidc try_refresh_pure token exchange failed {"error":"OIDC token
//     refresh failed: HTTP 503 — …","http_status":503}
//   auth.refresh.transient_failure
//   oidc try_refresh_pure terminal error {"error_code":"invalid_grant",…}
//   auth.refresh.permanent_failure {"reason":"RefreshTokenRejected"}
// An exchange begun ("try_refresh_pure enter") with neither answer is one
// the run gave up waiting for. Only the log's end is read: the run's
// lines are its last.
const LOG_TAIL = 512 * 1024
function verdict(home, pid, at = 0) {
  if (!pid) return null
  let text
  try {
    const fd = openSync(join(home, "logs", "unified.jsonl"), "r")
    try {
      const size = fstatSync(fd).size
      const n = Math.min(size, LOG_TAIL)
      const buf = Buffer.alloc(n)
      readSync(fd, buf, 0, n, size - n)
      text = buf.toString("utf8")
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
  let outcome = "", exchange = "", terminal = "", permanent = "", entered = false, transient = false, seen = false
  for (const line of text.split("\n")) {
    if (!line.includes(`"pid":${pid}`)) continue
    let j
    try {
      j = JSON.parse(line)
    } catch {
      continue
    }
    if (j?.pid !== pid || (at && Date.parse(j.ts) < at - 1000)) continue
    const msg = String(j.msg ?? ""), ctx = j.ctx ?? {}
    if (msg === "auth: silent refresh" && ctx.outcome) (outcome = String(ctx.outcome)), (seen = true)
    else if (msg === "oidc try_refresh_pure enter") (entered = true), (seen = true)
    else if (msg === "oidc try_refresh_pure token exchange failed") (exchange = String(ctx.error ?? "") || `HTTP ${ctx.http_status}`), (seen = true)
    else if (msg === "oidc try_refresh_pure terminal error") (terminal = [ctx.error_code, ctx.error_description].filter(Boolean).join(": ")), (seen = true)
    else if (msg === "auth.refresh.permanent_failure") (permanent = String(ctx.reason ?? "permanent failure")), (seen = true)
    else if (msg === "auth.refresh.transient_failure") (transient = true), (seen = true)
  }
  if (!seen) return null
  const final = /ManualLogin|ProviderLogin/.test(outcome) || !!terminal || !!permanent
  const failed = final || /^Failed/.test(outcome) || transient
  const why = terminal || permanent || exchange || (failed && entered ? "the token exchange with xAI didn't finish in time" : "")
  const text2 = [outcome ? `silent refresh ${outcome}` : "", why].filter(Boolean).join(": ").slice(0, 300)
  return { outcome, final, failed, healing: failed && !final, text: text2 }
}

// within is p, or { late: true } once ms have gone by without it.
function within(p, ms) {
  let t
  return Promise.race([p, new Promise((ok) => (t = setTimeout(() => ok({ late: true }), ms)))]).finally(() => clearTimeout(t))
}

// refreshing runs the CLI's renewals one after another; renewing is the one
// asked for each home, which those who come while it is due or running join
// rather than running the CLI there again.
let refreshing = Promise.resolve()
const renewing = new Map()

// EARLY is Grok Build's setting of how long before its expires_at a token
// is renewed (300 s unless set). A `grok models` renews only a token that
// close to its end: one Grok turned away hours ahead of it is left as it
// was, the run exiting 0 with the model list (grok 1.0.50, 1.0.67, 1.0.92
// and 1.0.97, each against a stand-in auth.x.ai). So a renewal for a token
// Grok turned away sets it (plugins#1778).
const EARLY = "GROK_AUTH_EARLY_INVALIDATION_SECS"

// early is EARLY for a run that renews c now: a minute more than c has
// left, "" for none. It stays under a token's whole life (the JWT's exp
// less iat), so the token the run renews to isn't renewed again on its
// next call; a token turned away within a minute or so of being made gets
// none, as no renewal helps one Grok refuses that fresh (dead). One already
// past its end is renewed as it is.
function early(c, now = Date.now()) {
  const left = Math.ceil((c.expires - now) / 1000)
  if (!(left > 0)) return ""
  const secs = left + 60
  const claims = cpaClaims(c.key)
  const life = Number(claims?.exp) - Number(claims?.iat)
  if (life > 0 && secs >= life - 30) return ""
  return String(secs)
}

// renew has the CLI renew the sign-in in home: a `grok models` there renews
// it as any use of the CLI does once it is near its end. force is a token
// Grok turned away: while home still holds it, the run is told to renew it
// now (EARLY), as the CLI would leave it be. That is decided as the run
// starts, so a run queued behind one that renewed it renews nothing more.
function renew(exe, home, force = "") {
  const k = force ? `${home}\0${force}` : home
  let r = renewing.get(k)
  if (!r) {
    const name = buildName(exe)
    r = refreshing
      .then(() => {
        const env = envFor(home)
        const c = force ? look(home).c : null
        const secs = c?.key === force ? early(c) : ""
        if (secs) env[EARLY] = secs
        return run(exe, ["models"], { cwd: dirname(home), env })
      })
      .then((x) => ({ ...x, name, verdict: verdict(home, x.pid, x.at) }))
      .finally(() => renewing.delete(k))
    refreshing = r.catch(() => {})
    renewing.set(k, r)
  }
  return r
}

// ---- renewals that fail (plugins#1711) -----------------------------------------
//
// A renewal that fails is not run again at once: the home's next run waits
// backoff.base, doubling with each failure in a row up to backoff.cap, and
// whatever asks meanwhile (magpie's auth.refresh, a model list, a request)
// is answered with the failure already met instead of running the CLI. A
// sign-in Grok ended for good (the CLI cleared it, or said it needs a new
// sign-in) is never run again: it is marked signIn "expired", which has
// magpie show the account as one to sign in again, until the home holds a
// token other than the one that failed (signed in again). What a failure
// says goes to magpie's log once for each state (failing, ended), not on
// every try: errors thrown again in a state already told are quiet, and
// auth.refresh and the model list keep those to themselves.
//
// A failure Grok Build says passes by itself (Failed(SelfHealing): xAI's
// token endpoint failing, or not answering within the ~5 s `grok models`
// gives it) is kept quiet for backoff.grace: one that passes in that time
// was noise in magpie's log, ~10 lines a day on a slow way to auth.x.ai.
// One that lasts longer is told once, as one that passes by itself, never
// as a sign-in to make again. A request on a token past its end still
// fails with what was met, quiet or not.
//
// The state is kept in home (STATE), not only in this process: a plugin
// update or restart started it afresh, and every magpie process runs a
// host of its own, so each told the same failure again (three lines in
// 12 s after the 14:59:30 update, plugins#1711). It holds a hash of the
// token, never the token. A state file that can't be read or written
// leaves this process's own (failing).
const backoff = { base: 60 * 1000, cap: 60 * 60 * 1000, grace: 30 * 60 * 1000, now: () => Date.now() }
const failing = new Map() // home → { key, n, next, since, final, healing, why, told }
const STATE = "magpie-renewal.json"

const keyOf = (key) => (key ? createHash("sha256").update(key).digest("hex").slice(0, 16) : "")

function loadState(home) {
  try {
    const t = JSON.parse(readFileSync(join(home, STATE), "utf8"))
    if (t && typeof t === "object" && typeof t.key === "string") return t
  } catch {}
  return failing.get(home) ?? null
}

function saveState(home, t) {
  failing.set(home, t)
  const tmp = join(home, `.${STATE}.${process.pid}.${randomBytes(4).toString("hex")}`)
  try {
    writeFileSync(tmp, JSON.stringify(t))
    renameSync(tmp, join(home, STATE))
  } catch {
    rmSync(tmp, { force: true })
  }
}

function dropState(home) {
  failing.delete(home)
  try {
    rmSync(join(home, STATE), { force: true })
  } catch {}
}

// GONE are the words of a CLI run that ended the sign-in for good: the
// CLI's AuthRemedy that only a new sign-in helps (ManualLogin, ProviderLogin;
// SelfHealing passes by itself), its "the stored login needs a new
// sign-in", and an OAuth refusal of the refresh token. A run that couldn't
// reach xAI says none of these, and is tried again. A run that logged its
// renewal (verdict) is judged by that.
const GONE = /needs a new sign-in|Failed\((ManualLogin|ProviderLogin)|invalid_grant|refresh token (was |has been |is )?(revoked|invalid|expired)|not signed in/i

function gone(r) {
  if (r?.verdict) return r.verdict.final
  if (!r || r.late || !r.err || r.err.killed) return false
  return GONE.test(`${r.stderr}\n${r.stdout}`.replace(ANSI, ""))
}

// holding is home's failure while it holds the CLI back: the sign-in
// there is still the one that failed (key), and it ended for good or its
// next try isn't due. A token other than the one that failed is a new
// state, and the failure is forgotten.
function holding(home, key) {
  const t = loadState(home)
  if (!t) return null
  if (t.key !== keyOf(key)) {
    dropState(home)
    return null
  }
  return t.final || backoff.now() < t.next ? t : null
}

// endedFor is whether home's sign-in key is one Grok ended for good.
function endedFor(home, key) {
  const t = loadState(home)
  return !!t?.final && t.key === keyOf(key)
}

// settle records how a run of the CLI in home went: a token other than was
// renewed it, and so did one left as it was that is still good with
// nothing failed (a run that renews only near the token's end had none to
// do). Anything else is one more failure in a row.
function settle(home, was, c, r) {
  if (c && c.key !== was) return dropState(home)
  if (c && c.expires > Date.now() && r && !r.err && !r.late && !r.verdict?.failed) return dropState(home)
  const key = keyOf(c?.key ?? "")
  const had = loadState(home)
  const t = had?.key === key ? had : { key, n: 0, told: "" }
  t.since ??= backoff.now()
  t.n = (t.n ?? 0) + 1
  t.why = cliSaid(r)
  t.ran = !r?.err || !!r.err.killed || !!r.late
  t.final = !c || gone(r)
  t.healing = !t.final && healing(r)
  t.next = backoff.now() + Math.min(backoff.base * 2 ** (t.n - 1), backoff.cap)
  saveState(home, t)
}

// told is e, the failure of the sign-in key in home, quiet when its state
// was told already, or while it is one that passes by itself younger than
// backoff.grace. One ended for good is marked for a new sign-in.
function told(home, key, e) {
  const k = keyOf(key)
  let t = loadState(home)
  if (!t || t.key !== k) t = { key: k, n: 0, next: 0, told: "", since: backoff.now() }
  if (e.final) {
    t.final = true
    t.healing = false
    e.signIn = "expired"
  }
  if (!t.final && t.healing && backoff.now() - (t.since ?? 0) < backoff.grace) {
    e.quiet = true
    return e
  }
  const state = t.final ? "ended" : "failing"
  if (t.told === state) e.quiet = true
  else t.told = state
  saveState(home, t)
  return e
}

// signInEnded is a sign-in Grok ended for good: what the CLI said, and
// what makes a new one.
function signInEnded(home, r) {
  const how = shared(home) ? `run \`${loginCmd()}\` to sign Grok Build in again` : "add the account in magpie again"
  return Object.assign(new Error(`Grok ended this sign-in${cliSaid(r)}; ${how}. It isn't tried again until then`), { final: true })
}

// token is the CLI's sign-in in home with a token still good. One about to
// expire is first renewed by the CLI in its own home, and so is one Grok
// turned away: rejected is that token (or true for whatever home holds).
// A token on disk other than the one turned away was renewed already and
// is taken as it is; one the CLI's run leaves as it was is unrenewed,
// never "not signed in" nor "expired". said is what Grok answered the
// token turned away with: a refusal that wasn't Grok's judgement of a
// token still good is transient (passing). A renewal for a token turned
// away is waited on waits.renew at most. A renewal that failed lately is
// not run again till its time (holding): what it met is the answer.
async function token(home, rejected = false, said) {
  let c = await credential(home)
  const { exe, found, rolled } = cli()
  const native = rolled ? exe : ""
  const refused = !!c && (rejected === true || (typeof rejected === "string" && c.key === rejected))
  let r
  if (c && exe && (refused || c.expires - Date.now() < REFRESH_MARGIN)) {
    const was = c.key
    const held = holding(home, was)
    if (held) r = held
    else {
      // a token Grok judged (or one turned away with no words) is renewed
      // now; the CLI is left to judge one refused with other words, which
      // has passed by itself (plugins#818)
      const judged = refused && (typeof said !== "string" || TURNED_AWAY.test(said))
      r = refused ? await within(renew(exe, home, judged ? was : ""), waits.renew) : await renew(exe, home)
      c = await credential(home)
      settle(home, was, c, r)
    }
    if (c && endedFor(home, c.key)) throw told(home, c.key, signInEnded(home, r))
    if (c && refused && c.key === was) throw told(home, c.key, passing(c, r, said) ? transient(c, r, said) : unrenewed(home, r, native))
  }
  if (!c) throw told(home, "", Object.assign(new Error(notSignedIn(home)), { final: true }))
  if (!exe && (refused || (c.expires && c.expires <= Date.now()))) {
    throw told(home, c.key, new Error(rolled ? rolledOut(found, rolled) : `Grok turned the sign-in away and there is no Grok Build here to renew it; ${NO_CLI}`))
  }
  if (c.expires && c.expires <= Date.now()) throw told(home, c.key, unrenewed(home, r, native))
  return c
}

let version = { v: CLIENT_VERSION, at: 0 }

// clientVersion is the CLI version the requests say they come from, unless
// the installed one is newer: without it the backend calls the CLI outdated.
async function clientVersion() {
  if (Date.now() - version.at < 10 * 60 * 1000) return version.v
  let v = CLIENT_VERSION
  const exe = executable()
  if (exe) {
    const { err, stdout } = await run(exe, ["--version"], { timeout: 5000 }) // "grok 1.0.41 (4220f3b224a6)"
    const got = !err && stdout.match(/\d+\.\d+\.\d+/)?.[0]
    if (got && newer(got, v)) v = got
  }
  version = { v, at: Date.now() }
  return v
}

function newer(a, b) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

// headers say a request comes from the Grok CLI.
async function sign(headers, key) {
  const v = await clientVersion()
  const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform
  const arch = { arm64: "aarch64", x64: "x86_64", ia32: "386" }[process.arch] ?? process.arch
  headers.set("Authorization", `Bearer ${key}`)
  headers.set("x-grok-client-version", v)
  headers.set("x-xai-token-auth", "xai-grok-cli")
  headers.set("x-grok-client-identifier", "grok-shell")
  headers.set("x-grok-client-mode", "headless")
  headers.set("User-Agent", `grok-shell/${v} (${os}; ${arch})`)
}

// bodyText is a request body handed over as bytes read as the text it
// is, so it can be reshaped; any other body is as it came.
function bodyText(body) {
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new TextDecoder().decode(body)
  return body
}

// objectRoot is a tool's parameters as a plain object at the root, with no
// anyOf, oneOf or allOf there, folded as magpie's built-in folds them
// (provider.ObjectRoot): allOf's branches are all merged; of anyOf's and
// oneOf's object branches, a union itself folded first, the properties are
// merged, a field each of them requires stays required, and the other
// branches go. Branches may be local $refs. A schema already a plain object
// is returned as it came; the caller's own is never changed.
function objectRoot(ps, room = foldRoom()) {
  if (!isObj(ps) || plainRoot(ps)) return ps
  return folding(room, JSON.stringify(ps).length, (work) => foldRoot(ps, ps, 0, work))
}

const plainRoot = (ps) => ps.type === "object" && !["anyOf", "oneOf", "allOf"].some((k) => Object.hasOwn(ps, k))

// foldRoom is what the tools of one request may together have read, compared
// and written while they are folded, over four times the length of each. How
// deep a union is followed has a bound, but not how much that comes to:
// branches that each name the same few $defs, which name more, are five, 25,
// 125, … of them, and 3 KB of schema held the plugin host for minutes. What a
// branch folds to is kept, and past this room a field the branches give says
// nothing of itself.
const foldRoom = () => ({ left: 16 << 20 })

// folding gives f the work a schema of n characters may take, and counts what
// went over its own part out of room.
function folding(room, n, f) {
  const spare = Math.min(64 * 1024 + 60 * n, room.left)
  const work = { left: 4 * n + spare, folded: new Map(), texts: new Map() }
  const out = f(work)
  room.left -= Math.min(spare, Math.max(0, spare - work.left))
  return out
}

function foldRoot(root, ps, depth, work) {
  if (!isObj(ps) || plainRoot(ps)) return ps
  const known = work.folded.get(ps)?.[depth]
  if (known) return known
  const out = { ...ps }
  const props = { ...(isObj(ps.properties) ? ps.properties : {}) }
  const required = new Set(Array.isArray(ps.required) ? ps.required : [])
  const ref = (b) => {
    if (!isObj(b)) return null
    if (typeof b.$ref !== "string" || !b.$ref) return b
    for (const k of ["$defs", "definitions"]) {
      const pre = "#/" + k + "/"
      if (b.$ref.startsWith(pre)) {
        const d = root[k]?.[b.$ref.slice(pre.length)]
        return isObj(d) ? d : null
      }
    }
    return null
  }
  // the branches of a union as they are named, each once: a second naming
  // of the same one adds nothing
  const named = (seen, ...keys) =>
    keys.flatMap((k) => (Array.isArray(ps[k]) ? ps[k] : [])).flatMap((b) => {
      const bm = ref(b)
      if (!bm || seen.has(bm)) return []
      seen.add(bm)
      return [bm]
    })
  // whether there is room left once a branch's names are read too
  const room = (b) => {
    work.left -= 16 * (1 + (isObj(b.properties) ? Object.keys(b.properties).length : 0) + (Array.isArray(b.required) ? b.required.length : 0))
    return work.left >= 0
  }
  const text = (v) => {
    let s = work.texts.get(v)
    if (s === undefined) {
      s = JSON.stringify(v)
      work.left -= s.length
      if (isObj(v)) work.texts.set(v, s)
    }
    return s
  }
  for (const bm of named(new Set(), "allOf")) {
    if (!room(bm)) break
    if (isObj(bm.properties)) for (const [k, v] of Object.entries(bm.properties)) if (!Object.hasOwn(props, k)) props[k] = v
    if (Array.isArray(bm.required)) for (const r of bm.required) required.add(r)
  }
  // a field every branch requires stays required, beside the root's and
  // allOf's own, which no branch can drop; a field the root doesn't define
  // takes each schema the branches give it, as anyOf when they differ
  let common = null
  const from = new Map()
  for (let b of named(new Set(), "anyOf", "oneOf")) {
    if (work.left < 0) break
    // a branch that is itself a union (zod's discriminated create and
    // update in automation_update) is folded first, not dropped
    if (depth < 8 && ["anyOf", "oneOf", "allOf"].some((u) => Object.hasOwn(b, u))) b = foldRoot(root, b, depth + 1, work)
    if (b.type !== "object" && !Object.hasOwn(b, "properties")) continue
    if (!room(b)) break
    for (const [k, v] of Object.entries(isObj(b.properties) ? b.properties : {})) {
      if (Object.hasOwn(props, k)) continue
      if (!from.has(k)) from.set(k, new Map())
      const said = from.get(k)
      if (work.left >= 0 && !said.has(text(v))) said.set(text(v), v)
    }
    const br = new Set(Array.isArray(b.required) ? b.required : [])
    common = common === null ? br : new Set([...common].filter((r) => br.has(r)))
  }
  for (const k of ["allOf", "anyOf", "oneOf"]) delete out[k]
  if (work.left < 0) common = null
  for (const [k, said] of from) {
    const vs = [...said.values()]
    props[k] = work.left < 0 ? {} : vs.length === 1 ? vs[0] : { anyOf: vs }
  }
  for (const r of common ?? []) required.add(r)
  out.type = "object"
  out.properties = props
  if (required.size) out.required = [...required]
  else delete out.required
  if (!work.folded.has(ps)) work.folded.set(ps, [])
  work.folded.get(ps)[depth] = out
  return out
}

// what Codex asks an OpenAI provider for with output token replay on
// (codex-rs/core/src/client.rs)
const OUTPUT_REPLAY = "output.encrypted_content"

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v)

// ITEM_ID is the prefix of the id an input item Grok can't take without
// one is given, by its type. xAI's Responses schema
// (api.x.ai/api-docs/openapi.json) requires "id" on these three input
// items alone; a function_call, reasoning, message, web_search_call,
// mcp_call, code_interpreter_call, file_search_call, image_generation_call,
// shell_call and compaction go without one. Codex keeps each item's id
// optional, and a history it replays can hand back a call with its call_id
// only (plugins#2150: 'input[1]: invalid "custom_tool_call" item: missing
// field `id`'). The prefixes are OpenAI's kinds, as Codex's own ids have
// them (ctc_, tsc_).
const ITEM_ID = new Map([["custom_tool_call", "ctc_"], ["tool_search_call", "tsc_"], ["tool_search_output", "tso_"]])

// itemIDs gives each input item ITEM_ID names that has no id one made from
// its call_id: call_X goes as ctc_X, so a replay of the same history sends
// the same ids, and the call_id that ties the call to its output stays as
// it was. A call_id with characters an id doesn't take, or none at all,
// gives a hash of the item instead; an id another item has already gets
// the hash too. Ids an item has are kept. It reports whether it gave any.
function itemIDs(items) {
  const used = new Set(items.filter((it) => isObj(it) && typeof it.id === "string").map((it) => it.id))
  let gave = false
  for (const it of items) {
    if (!isObj(it) || !ITEM_ID.has(it.type) || typeof it.id === "string" && it.id) continue
    const prefix = ITEM_ID.get(it.type)
    const cid = typeof it.call_id === "string" ? it.call_id : ""
    const rest = cid.includes("_") ? cid.slice(cid.indexOf("_") + 1) : cid
    let id = /^[A-Za-z0-9_-]+$/.test(rest) ? prefix + rest : ""
    if (!id || used.has(id)) {
      const h = createHash("sha256").update(it.type + "\0" + (cid || JSON.stringify(it))).digest("hex").slice(0, 24)
      id = prefix + h
      for (let n = 2; used.has(id); n++) id = `${prefix}${h}_${n}`
    }
    used.add(id)
    it.id = id
    gave = true
  }
  return gave
}

// rewrite leaves out what Grok's backend doesn't take: tools of other
// types (a freeform apply_patch, a namespace of sub-agent tools), a web
// search's external_web_access, a tool_choice naming a dropped type or
// with no tools beside it (magpie sends "none" so when a client turned
// tools off, yetone/magpie#3110; Grok refuses it: "A tool_choice was set on
// the request but no tools were specified"), and a
// reasoning item's "content": null, beside which it can't read the
// encrypted reasoning. A function's parameters with a union at the root
// (Codex desktop's codex_app automation_update) are folded to an object,
// which Grok turns away otherwise: "tool parameter root must be an object
// type" (magpie#1271). Codex's output token replay asks for each message's
// own sealed copy ("output.encrypted_content" in include), which Grok turns
// away: 'Argument not supported: "output.encrypted_content" in "include"
// field' (#524). Only that value goes; reasoning.encrypted_content and the
// tool-output values xAI documents stay. A replayed custom_tool_call or
// tool search item without an id is given one (itemIDs, plugins#2150).
function rewrite(body, xSearch = false) {
  if (typeof body !== "string" || (!xSearch && !body.includes('"tools"') && !body.includes('"tool_choice"') && !body.includes('"reasoning"') && !body.includes('"agent_message"') && !body.includes(`"${OUTPUT_REPLAY}"`) && ![...ITEM_ID.keys()].some((t) => body.includes(`"${t}"`)))) return body
  let m
  try {
    m = JSON.parse(body)
  } catch {
    return body
  }
  if (!m || typeof m !== "object" || Array.isArray(m)) return body
  // Read the client's choice before dropping unsupported tools or choices.
  const search = xSearch && (m.tool_choice == null || m.tool_choice === "auto") &&
    (m.tools == null || Array.isArray(m.tools)) &&
    (m.tool_choice === "auto" || Array.isArray(m.tools) && m.tools.length > 0)
  let dirty = false
  if (Array.isArray(m.tools)) {
    const room = foldRoom()
    m.tools = m.tools.filter((t) => {
      if (!t || typeof t !== "object") return true
      if (!TOOLS.has(t.type)) {
        dirty = true
        return false
      }
      if ("external_web_access" in t) {
        delete t.external_web_access
        dirty = true
      }
      if (t.type === "function") {
        const fn = isObj(t.function) ? t.function : t
        const ps = objectRoot(fn.parameters, room)
        if (ps !== fn.parameters) {
          fn.parameters = ps
          dirty = true
        }
      }
      return true
    })
    if (m.tool_choice && typeof m.tool_choice === "object" && !TOOLS.has(m.tool_choice.type)) {
      delete m.tool_choice
      dirty = true
    }
  }
  // No choice and no tools can mean a translated "none" on older gateways.
  if (search && (m.tool_choice === "auto" || m.tools?.length) && !m.tools?.some((t) => t?.type === "x_search")) {
    m.tools ??= []
    m.tools.push({ type: "x_search" })
    dirty = true
  }
  if (Object.hasOwn(m, "tool_choice") && !(Array.isArray(m.tools) && m.tools.length)) {
    delete m.tool_choice
    dirty = true
  }
  if (Array.isArray(m.input)) {
    m.input = m.input.map((it) => {
      if (!isObj(it) || it.type !== "agent_message" || Object.hasOwn(it, "encrypted_content") ||
          !Array.isArray(it.content) || !it.content.length ||
          !it.content.every((part) => isObj(part) && !Object.hasOwn(part, "encrypted_content") &&
            (part.type === "input_text" && typeof part.text === "string" ||
             part.type === "input_image" && typeof part.image_url === "string"))) return it
      // Grok takes ordinary messages, not Codex's collaboration item.
      // Sealed tasks remain untouched for the gateway's existing guard.
      const from = typeof it.author === "string" ? it.author : ""
      const to = typeof it.recipient === "string" ? it.recipient : ""
      const header = from && to ? `From ${from} to ${to}` : from ? `From ${from}` : to ? `To ${to}` : ""
      dirty = true
      return { type: "message", role: "user", content: header
        ? [{ type: "input_text", text: `${header}\n\n` }, ...it.content] : it.content }
    })
  }
  if (Array.isArray(m.include) && m.include.includes(OUTPUT_REPLAY)) {
    m.include = m.include.filter((v) => v !== OUTPUT_REPLAY)
    if (!m.include.length) delete m.include
    dirty = true
  }
  for (const it of Array.isArray(m.input) ? m.input : []) {
    if (it && it.type === "reasoning" && "content" in it && it.content === null) {
      delete it.content
      dirty = true
    }
  }
  if (Array.isArray(m.input) && itemIDs(m.input)) dirty = true
  return dirty ? JSON.stringify(m) : body
}

// ---- models -------------------------------------------------------------------

// the levels the built-in offered for grok-4.7 before Grok listed any (its
// maker's, as models.dev has them): kept when the list can't be read, so
// a move leaves an agent's reasoning level where it was
const DEFAULT_EFFORTS = ["low", "medium", "high", "xhigh"]

const DEFAULT_MODELS = {
  "grok-4.7": {
    name: "Grok 4.7",
    attachment: true,
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    variants: Object.fromEntries(DEFAULT_EFFORTS.map((e) => [e, { reasoningEffort: e }])),
  },
}

// listModels is what the account can use, as the CLI's backend lists it:
// Responses models only, each with its context window and efforts
// (listed hardest first, kept easiest first).
async function listModels(key) {
  const headers = new Headers()
  await sign(headers, key)
  const res = await fetch(`${BASE}/models`, { headers })
  const text = await res.text()
  // a token Grok turned away before its time: the caller has Grok Build
  // renew it and asks once more (models below)
  if (res.status === 401) throw Object.assign(new Error("Grok turned the sign-in away"), { status: 401, said: text })
  if (!res.ok) throw new Error(`Grok models: ${res.status} ${text.slice(0, 200)}`)
  const out = []
  for (const d of JSON.parse(text)?.data ?? []) {
    if (!d?.id || (d.api_backend && d.api_backend !== "responses")) continue
    const efforts = (d.reasoning_efforts ?? []).map((e) => e?.value).filter(Boolean).reverse()
    out.push(...windowsOf(d, efforts))
  }
  if (!out.length) throw new Error("Grok listed no models")
  return out
}

// labelOf is a window as the picker shows it: 500000 is "500k".
const labelOf = (n) => (n % 1000 === 0 ? `${n / 1000}k` : String(n))

// windowsOf is one model for each context window Grok lists. context_window
// is the default and keeps the plain id (grok-4.7), so a saved agent stays
// where it was. Each other size in context_windows is offered beside it
// (grok-4.7@500k), the way the CLI's /context-window offers it. A list with
// one size, or none, stays one model.
function windowsOf(d, efforts) {
  const name = d.name || d.id
  const fallback = Number(d.context_window) || 0
  const listed = (Array.isArray(d.context_windows) ? d.context_windows : [])
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0)
  const windows = [...new Set(listed.length ? listed : [fallback].filter(Boolean))]
  const base = windows.includes(fallback) ? fallback : windows[0] ?? 0
  const out = [{ id: d.id, apiId: d.id, name, context: base || fallback, window: base, efforts }]
  for (const w of windows) {
    if (w === base) continue
    out.push({ id: `${d.id}@${labelOf(w)}`, apiId: d.id, name: `${name} @ ${labelOf(w)}`, context: w, window: w, efforts })
  }
  return out
}

// modelOf splits a requested id into the model Grok lists and the window
// the id names. grok-4.7 is grok-4.7 at its default window (no header);
// grok-4.7@500k is grok-4.7 at 500000 tokens. The header is what the CLI
// sends as x-grok-context-window. The proxy serves up to its largest
// window either way and refuses past it; the header names the window the
// caller asked to compact against. A window no multiple of 1000 is named
// by its digits alone (grok-4.7@131072), as labelOf writes it.
function modelOf(id) {
  const at = typeof id === "string" ? id.match(/^(.+)@(\d+)(k?)$/) : null
  if (!at || !(Number(at[2]) > 0)) return { model: id, window: 0 }
  return { model: at[1], window: Number(at[2]) * (at[3] ? 1000 : 1) }
}

// ---- sign-in ------------------------------------------------------------------

// opensPage is whether `grok login --device-auth` opens its page in the
// browser itself, which it does wherever it can: on macOS (NSWorkspace) and
// Windows (ShellExecute) always, with nothing to turn it off; on Linux and
// the BSDs through $BROWSER, else xdg-open where a display is. There it is
// given a $BROWSER that opens nothing, and the one who asked (magpie, which
// knows where the user's browser is) opens it; here the sign-in says the
// page is open already, so it isn't opened a second time (andyfmyth on X:
// "每次都会弹两次验证").
const opensPage = () => process.platform === "darwin" || process.platform === "win32"

// login runs `grok login --device-auth` in home and hands on the first link
// it prints; done is settled when the command is.
function login(exe, home) {
  const env = envFor(home)
  if (!opensPage()) env.BROWSER = "true"
  let child
  const tail = []
  let buf = ""
  let found
  const link = new Promise((resolve) => (found = resolve))
  const onData = (chunk) => {
    buf += chunk.toString()
    let i
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, "").replace(ANSI, "").trim()
      buf = buf.slice(i + 1)
      if (line) tail.push(line)
      const u = linkIn(line)
      if (u) found(u)
    }
  }
  const done = new Promise((resolve) => {
    const failed = (e) => {
      tail.push(e.message)
      found("")
      resolve({ ok: false, why: e.message })
    }
    // A broken executable can throw before there is a child to emit error.
    try {
      child = spawn(exe, ["login", "--device-auth"], {
        cwd: homedir(),
        env,
        stdio: ["ignore", "pipe", "pipe"],
      })
    } catch (e) {
      return failed(e)
    }
    child.on("error", failed)
    child.stdout.on("data", onData)
    child.stderr.on("data", onData)
    child.on("close", (code) => {
      const rest = buf.replace(ANSI, "").trim()
      if (rest) {
        tail.push(rest)
        const u = linkIn(rest)
        if (u) found(u)
      }
      found("")
      resolve({ ok: code === 0, why: tail.at(-1) ?? "grok login didn't finish" })
    })
  })
  return { child, link, done, tail }
}

function newHome() {
  const home = join(ownHomes(), randomBytes(9).toString("base64url").replace(/[-_]/g, "").toLowerCase())
  mkdirSync(home, { recursive: true, mode: 0o700 })
  return home
}

// signIn signs in with the CLI's device code: in the CLI's own home when
// that isn't signed in, else in a home of this plugin's, so the CLI's own
// sign-in stays as it is.
async function signIn() {
  // the unified build keeps its own sign-in and writes no auth.json: the
  // native build signs in instead, as it renews (plugins#1771)
  const { exe, found, rolled } = cli()
  if (!exe) throw new Error(rolled ? rolledOut(found, rolled, "sign in") : NO_CLI)
  // a sign-in mid-write is one: the CLI's own home is left be
  const own = await credential(cliHome()).then((c) => !!c, () => true)
  const home = own ? newHome() : cliHome()
  const { child, link, done, tail } = login(exe, home)
  let timer
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, LINK_WAIT, "") })
  const url = await Promise.race([link, timeout])
  clearTimeout(timer)
  if (!url) {
    child?.kill()
    if (own) rmSync(home, { recursive: true, force: true })
    // what it said last is why: where x.ai is out of reach without a
    // proxy, it says it couldn't reach it (𝕏 on Discord)
    const why = tail.at(-1)
    if (!child) throw new Error(`could not start grok login: ${why}`)
    throw new Error(why ? `grok login gave no link to open: ${why}` : "grok login gave no link to open and said nothing: can this machine reach auth.x.ai? Set a proxy in magpie's Settings if it needs one")
  }
  return {
    url,
    // not OpenCode's: the page is open already, by Grok Build itself
    opened: opensPage(),
    instructions: "Approve the sign-in on the page; Grok Build finishes it.",
    method: "auto",
    callback: async () => {
      const r = await done
      const { c, why } = r.ok ? await read(home) : { c: null, why: "" }
      // a sign-in beside the CLI's own needs to know whose it is, so the
      // same account signed in again replaces it instead of adding a second
      if (!c || (own && !c.who)) {
        if (own) rmSync(home, { recursive: true, force: true })
        if (!r.ok) return { type: "failed", error: r.why }
        const said = tail.at(-1) ? ` (it said "${tail.at(-1)}")` : ""
        return {
          type: "failed",
          error: !c
            ? `grok login finished${said}, but left no sign-in where this plugin reads it: ${why}. Run \`grok login\` in a terminal, then add Grok with "Use Grok Build's current sign-in"`
            : `grok login finished${said}, but its sign-in in ${join(home, "auth.json")} names no account (no email, user id or token subject), so it can't be told from the Grok Build sign-in in ${cliHome()}. Sign in to that one with \`grok login\` and add it with "Use Grok Build's current sign-in"`,
        }
      }
      return saved(home, c)
    },
  }
}

function cpaClaims(token) {
  try {
    const part = token.split(".")[1]
    if (!part) return null
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"))
  } catch {
    return null
  }
}

function cpaAuthFromFile(file) {
  let source
  try {
    source = JSON.parse(readFileSync(file, "utf8"))
  } catch {
    throw new Error("CPA Grok account file is not valid JSON")
  }
  if (!source || typeof source !== "object" || Array.isArray(source) || source.type !== "xai" || source.auth_kind !== "oauth" || source.disabled !== false) {
    throw new Error("CPA file is not an enabled xAI OAuth account")
  }
  if (typeof source.access_token !== "string" || !source.access_token || typeof source.refresh_token !== "string" || !source.refresh_token || typeof source.sub !== "string" || !source.sub || typeof source.email !== "string" || !source.email) {
    throw new Error("CPA xAI account is missing its tokens or identity")
  }
  if (typeof source.last_refresh !== "string" || typeof source.expired !== "string") {
    throw new Error("CPA xAI account has invalid token timestamps")
  }
  const createTime = Date.parse(source.last_refresh)
  const expiresAt = Date.parse(source.expired)
  if (!Number.isFinite(createTime) || !Number.isFinite(expiresAt)) {
    throw new Error("CPA xAI account has invalid token timestamps")
  }
  const claims = cpaClaims(source.access_token)
  const audience = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud]
  if (claims?.iss !== "https://auth.x.ai" || !audience.includes(CPA_CLIENT_ID)) {
    throw new Error("CPA token is not for the Grok Build xAI account")
  }
  return {
    key: source.access_token,
    auth_mode: "oidc",
    create_time: new Date(createTime).toISOString(),
    user_id: source.sub,
    email: source.email,
    refresh_token: source.refresh_token,
    expires_at: new Date(expiresAt).toISOString(),
    oidc_issuer: "https://auth.x.ai",
    oidc_client_id: CPA_CLIENT_ID,
  }
}

async function importCPA(inputs) {
  if (!executable()) throw new Error(NO_CLI)
  const rawPath = String(inputs?.path ?? "").trim()
  const file = resolve(rawPath === "~" ? homedir() : rawPath.startsWith("~/") ? join(homedir(), rawPath.slice(2)) : rawPath)
  if (!isFile(file)) throw new Error("choose a CPA Grok account JSON file")
  const auth = cpaAuthFromFile(file)
  return {
    url: "",
    instructions: "The account is ready to import. Stop using it in CPA before continuing; both clients rotate the same refresh token.",
    method: "auto",
    callback: async () => {
      const home = newHome()
      try {
        writeFileSync(join(home, "auth.json"), JSON.stringify({ [CPA_SCOPE]: auth }, null, 2), { mode: 0o600 })
      } catch (error) {
        rmSync(home, { recursive: true, force: true })
        throw error
      }
      return saved(home, await credential(home))
    },
  }
}

// saved is the sign-in as OpenCode keeps it: refresh is the home the CLI
// keeps it in, access the token it had then.
function saved(home, c) {
  return { type: "success", refresh: home, access: c.key, expires: c.expires, accountId: c.who }
}

// current takes the sign-in the CLI already has, as it is.
async function current() {
  if (!executable()) throw new Error(NO_CLI)
  const home = cliHome()
  if (!(await credential(home))) throw new Error(cli().exe ? `${notSignedIn(home)}, or sign in with the device code` : notSignedIn(home))
  const c = await token(home)
  return {
    url: "",
    instructions: c.email ? `Grok Build is signed in as ${c.email}.` : "Grok Build is signed in.",
    method: "auto",
    callback: async () => saved(home, c),
  }
}

// ---- usage ----------------------------------------------------------------------

// How much of the subscription's allowance is gone, as magpie's built-in
// Grok account shows it (internal/provider/grok_usage.go) and the CLI's own
// /usage reads it: the credits of the current period, weekly for
// SuperGrok, and what on-demand spending has used of its cap.

const PERIODS = { DAILY: ["1 day", 24 * 3600], WEEKLY: ["7 days", 7 * 24 * 3600], MONTHLY: ["Month", 30 * 24 * 3600] }
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

// statusText is a refused request's status as magpie says it (Go's
// http.StatusText).
// http.StatusText); one Go has no words for is "HTTP <n>", never empty.
const statusText = (s) =>
  ((GO_TEXT[s] ?? STATUS_CODES[s]) || `HTTP ${s}`)
// where Go's words differ from Node's (509 Go has none for)
const GO_TEXT = { 413: "Request Entity Too Large", 414: "Request URI Too Long", 416: "Requested Range Not Satisfiable", 418: "I'm a teapot", 509: "" }

// netError is a request that got no answer, as Go's http client words it
// (`Get "<url>": …`), with the words magpie's keepLast looks for to keep
// the card it had: no such host, connection refused, timeout, EOF.
function netError(url, e) {
  const m = String(e?.message ?? e)
  const code = String(e?.code ?? e?.cause?.code ?? "")
  let why = m
  if (e?.name === "TimeoutError" || e?.name === "AbortError" || /timed? ?out/i.test(m)) why = "timeout"
  else if (code === "ENOTFOUND" || code === "EAI_AGAIN" || /getaddrinfo|ENOTFOUND|resolve|DNS/i.test(m)) why = "dial tcp: lookup: no such host"
  else if (code === "ECONNREFUSED" || /ECONNREFUSED|Unable to connect|refused/i.test(m)) why = "dial tcp: connection refused"
  else if (/ECONNRESET|socket|closed|fetch failed/i.test(m + code)) why = "EOF"
  return `Get "${url}": ${why}`
}

// jsonError is JSON that won't read, as Go's encoding/json says it.
function jsonError(text) {
  const c = text.trimStart()[0]
  return c === undefined ? "unexpected end of JSON input" : `invalid character '${c}' looking for beginning of value`
}

async function usage(key) {
  const url = `${BASE}/billing?format=credits`
  let res, text
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    })
    if (res.ok) text = await res.text()
  } catch (e) {
    return { error: netError(url, e), windows: [] }
  }
  if (!res.ok) return { error: statusText(res.status), windows: [], status: res.status, said: await res.text().catch(() => "") }
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return { error: jsonError(text), windows: [] }
  }
  const cfg = data?.config ?? {}
  const num = (v) => (typeof v === "number" ? v : 0)
  let [name, span] = ["Allowance", 0]
  let end = cfg.billingPeriodEnd
  if (cfg.currentPeriod) {
    ;[name, span] = PERIODS[String(cfg.currentPeriod.type ?? "").replace(/^USAGE_PERIOD_TYPE_/, "")] ?? ["Allowance", 0]
    end = cfg.currentPeriod.end
  }
  const at = typeof end === "string" && RFC3339.test(end) && !Number.isNaN(Date.parse(end)) ? { resetsAt: end } : {}
  const out = [{ name, used: num(cfg.creditUsagePercent), ...(span ? { span } : {}), ...at }]
  const cap = num(cfg.onDemandCap?.val)
  if (cap > 0) out.push({ name: "On-demand", used: (100 * num(cfg.onDemandUsed?.val)) / cap, ...at, aside: true })
  return { windows: out }
}

// ---- rate limit -------------------------------------------------------------------

// Grok's billing says nothing of a plan's rate limit: a free account's
// credits read 0% used while every request comes back 429. So the account's
// last 429 is kept here, by its CLI home, and usage shows a "Rate limit"
// window spent until the reset the 429 named (Retry-After, or a
// *ratelimit*reset* header), or, when it named none, until a request goes
// through or HOLD_MS has passed. Aside: magpie's gateway already rests an
// account that answered 429; this is only what the card says.
const HOLD_MS = 5 * 60_000
const limited = new Map()

// resetOf is when a 429 says the limit lifts, in ms since the epoch, or 0.
function resetOf(headers, now) {
  const ra = headers.get("retry-after")
  if (ra) {
    const n = Number(ra)
    if (Number.isFinite(n) && n >= 0) return now + n * 1000
    const d = Date.parse(ra)
    if (!Number.isNaN(d)) return d
  }
  for (const [k, v] of headers) {
    if (!/ratelimit.*reset/i.test(k)) continue
    const n = Number(v)
    if (!Number.isFinite(n) || n < 0) continue
    // a time (epoch ms or seconds) or seconds from now
    if (n > 1e12) return n
    if (n > 1e9) return n * 1000
    return now + n * 1000
  }
  return 0
}

// note keeps what a request's answer says of the rate limit.
function note(home, res, now = Date.now()) {
  if (res.status === 429) limited.set(home, { at: now, until: resetOf(res.headers, now) })
  else if (res.ok) limited.delete(home)
}

// rateWindow is the window a recent 429 makes, or none.
function rateWindow(home, now = Date.now()) {
  const l = limited.get(home)
  if (!l) return []
  if (l.until ? l.until <= now : now - l.at >= HOLD_MS) {
    limited.delete(home)
    return []
  }
  const end = l.until || l.at + HOLD_MS
  return [{ name: "Rate limit", used: 100, resetsAt: new Date(end).toISOString(), aside: true }]
}

// kept is res saying magpie is to leave the account's sign-in be.
function kept(res) {
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  headers.set("X-Magpie-Sign-In", "kept")
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

// ---- speech to text -----------------------------------------------------------

// Grok Build's voice dictation sends audio to xAI's own speech-to-text,
// POST api.x.ai/v1/stt, signed as every other request of the CLI is. magpie's
// /v1/audio/transcriptions arrives here as OpenAI's multipart form; xAI's
// takes `file` last, an optional `language`, and no `model` of OpenAI's
// (the one it has is the default, and any other id is a 404).
const STT = "https://api.x.ai/v1/stt"
const STT_FORMATS = ["json", "text", "verbose_json"]

async function sttRequest(body, ctype) {
  let form
  try {
    form = await new Response(body, { headers: { "content-type": ctype } }).formData()
  } catch {
    return { error: "send the audio as multipart/form-data, as OpenAI's /v1/audio/transcriptions takes it: a file and a model" }
  }
  const file = form.get("file")
  if (!(file instanceof Blob)) return { error: "the form has no audio file" }
  const format = String(form.get("response_format") || "json")
  if (!STT_FORMATS.includes(format)) return { error: `Grok's speech to text answers json, text or verbose_json, not ${format}` }
  const out = new FormData()
  const language = form.get("language")
  if (typeof language === "string" && language) out.set("language", language)
  out.set("file", file, file.name || "audio")
  return { form: out, format }
}

// sttAnswer is xAI's answer in the shape OpenAI's takes for the format
// asked: its words are {text, start, end}, OpenAI's {word, start, end}.
async function sttAnswer(res, format) {
  let a
  try {
    a = await res.json()
  } catch {
    return new Response("Grok's speech to text answered something that isn't JSON", { status: 502 })
  }
  const text = typeof a?.text === "string" ? a.text : ""
  const headers = new Headers({ "X-Magpie-Sign-In": "kept" })
  if (format === "text") {
    headers.set("content-type", "text/plain; charset=utf-8")
    return new Response(text, { status: 200, headers })
  }
  headers.set("content-type", "application/json")
  if (format === "json") return new Response(JSON.stringify({ text }), { status: 200, headers })
  const words = Array.isArray(a.words) ? a.words.map((w) => ({ word: w.text, start: w.start, end: w.end })) : []
  return new Response(JSON.stringify({ task: "transcribe", language: a.language, duration: a.duration, text, words }), { status: 200, headers })
}

const failure = (status, message, extra = {}) =>
  new Response(JSON.stringify({ error: { message, type: status === 401 ? "authentication_error" : "invalid_request_error" } }), {
    status,
    headers: { "content-type": "application/json", ...extra },
  })

async function transcribe(home, req, init) {
  if (req.url.includes("/audio/translations")) return failure(400, "Grok's speech to text transcribes; it doesn't translate")
  const raw = init?.body
  const body = typeof raw === "string" ? Buffer.from(raw) : raw
  const ask = body ? await sttRequest(body, req.headers.get("content-type") ?? "") : { error: "the request has no body" }
  if (ask.error) return failure(400, ask.error)
  let c = await token(home)
  const send = async (key) => {
    const headers = new Headers()
    await sign(headers, key)
    return fetch(STT, { method: "POST", headers, body: ask.form, signal: init?.signal })
  }
  let res = await send(c.key)
  if (res.status === 401) {
    const said = (await res.text().catch(() => "")).slice(0, 300)
    try {
      c = await token(home, c.key, said)
    } catch (e) {
      note(home, res)
      return failure(e?.transient ? 503 : 401, `${e.message}${said ? `. Grok said: ${said}` : ""}`, { "X-Magpie-Sign-In": "kept", ...(e?.transient ? { "retry-after": String(RETRY_SECS) } : {}) })
    }
    res = await send(c.key)
  }
  note(home, res)
  if (res.ok) return sttAnswer(res, ask.format)
  const said = (await res.text().catch(() => "")).slice(0, 300)
  let msg = said
  try {
    const j = JSON.parse(said)
    msg = typeof j?.error === "string" ? j.error : (j?.error?.message ?? said)
  } catch {}
  return failure(res.status, `Grok's speech to text: ${msg || res.status}`, { "X-Magpie-Sign-In": "kept" })
}

// ---- the plugin ---------------------------------------------------------------

// A Responses stream that dies before its first byte is asked again, up
// to three attempts in all, before this answer is returned. Each attempt
// shares the request's one 401 renewal. Any remaining HTTP error is returned
// as itself. Once a byte has arrived, response.created and reasoning
// included, it is passed on at once. A later cut is not asked again or rewritten.
// The stream just ends. magpie 0.1.3298 and newer closes a Responses
// stream that ends short as response.failed, with the stream's id,
// created_at and the next sequence_number (yetone/magpie 29bfd5dc8).
// The frame this plugin used to write had created_at and still no
// sequence_number, and Grok Build failed the turn on it. An upstream
// response.failed, error or response.incomplete is passed on unchanged.
// Cancelling stops the upstream read.
const STREAM_TRIES = 3
const CUT = /ECONNRESET|EPIPE|ETIMEDOUT|ECONNABORTED|socket connection was closed|connection lost|unexpected EOF|terminated|other side closed|UND_ERR|network connection|ECONNREFUSED/i

function eventStream(res) {
  const type = res?.headers?.get?.("content-type") || ""
  return res?.status === 200 && !!res?.body && /text\/event-stream/i.test(type)
}

// firstByte reads one chunk. A failure here is still before anything was
// sent, so the caller can ask again. The reader stays open when a chunk
// did arrive: the rest of the body follows it.
async function firstByte(body) {
  const reader = body.getReader()
  try {
    const { done, value } = await reader.read()
    if (done) return { kind: "end", reader }
    return { kind: "byte", value, reader }
  } catch (cause) {
    const reason = String(cause?.message || cause)
    try { await reader.cancel(cause) } catch {}
    return { kind: "cut", reason }
  }
}

function bare(res, stream) {
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(stream, { status: res.status, statusText: res.statusText, headers })
}

// passThrough sends the chunk already read, then one upstream chunk per
// pull. Nothing is buffered past that, and cancel stops the upstream read.
function passThrough(res, reader, first) {
  let lead = first
  let leadWaiting = true
  const stream = new ReadableStream({
    async pull(controller) {
      if (leadWaiting) {
        leadWaiting = false
        if (lead) controller.enqueue(lead)
        lead = undefined
        return
      }
      try {
        const { done, value } = await reader.read()
        if (done) {
          controller.close()
          return
        }
        controller.enqueue(value)
      } catch (cause) {
        const reason = String(cause?.message || cause)
        try { await reader.cancel(cause) } catch {}
        // cancel already closed this stream: nothing more to report
        if (controller.desiredSize === null) return
        console.warn(`[grok-auth] stream failed (${reason.slice(0, 160)})`)
        try { controller.close() } catch {}
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
  return bare(res, stream)
}

function ended(res) {
  return bare(res, new ReadableStream({
    start(controller) { controller.close() },
  }))
}

async function cutRetry(res, again, { tries = STREAM_TRIES } = {}) {
  let current = res
  for (let attempt = 1; attempt <= tries; attempt++) {
    if (attempt > 1) {
      try {
        current = await again()
      } catch (cause) {
        const said = String(cause?.message || cause)
        console.warn(`[grok-auth] retry ${attempt}/${tries} did not start: ${said.slice(0, 160)}`)
        if (!CUT.test(said) || attempt === tries) return ended(res)
        continue
      }
    }
    if (!eventStream(current)) return current
    const read = await firstByte(current.body)
    if (read.kind === "byte") return passThrough(current, read.reader, read.value)
    if (read.kind === "end") {
      try { await read.reader.cancel() } catch {}
      return ended(current)
    }
    const reason = read.reason
    if (!CUT.test(reason) || attempt === tries) {
      console.warn(`[grok-auth] stream failed (${reason.slice(0, 160)})`)
      return ended(current)
    }
    console.warn(`[grok-auth] stream cut before any byte (${reason.slice(0, 140)}); retry ${attempt + 1}/${tries}`)
  }
  return ended(current)
}

export const GrokAuthPlugin = async ({ client, magpie }) => {
  const remember = async (auth, c) => {
    if (auth.access === c.key && auth.expires === c.expires) return
    try {
      await client.auth.set({ path: { id: PROVIDER }, body: { ...auth, access: c.key, expires: c.expires, accountId: c.who || auth.accountId } })
    } catch {}
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: "Grok (SuperGrok)",
        npm: "@ai-sdk/openai",
        api: BASE,
        models: DEFAULT_MODELS,
      }
    },

    auth: {
      provider: PROVIDER,
      options: [
        {
          key: "x_search",
          label: "Native X search",
          description: "Offers X search to Grok when tools are automatic. Keeps existing search filters and explicit tool choices. Grok decides whether to search.",
        },
      ],
      // magpie renews the sign-in LEAD_MS before its end, once for the
      // account, before its requests, models and usage ask for it: the CLI
      // renews it in its home, as before a request, and what it gives is
      // read back. The check before each request stays for OpenCode, which
      // doesn't call this.
      refreshLead: LEAD_MS,
      async refresh(auth) {
        if (auth?.type !== "oauth" || !auth.refresh) return undefined
        let home
        try {
          home = await homeHere(auth)
        } catch (e) {
          if (e.quiet) return undefined // said once already
          throw e
        }
        let c = await credential(home)
        // renewed already (by the CLI, or before a request), the store not
        // yet saying so
        const renewed = c && c.key !== auth.access && c.expires - Date.now() >= LEAD_MS
        const { exe, found, rolled } = cli()
        let r
        // what failed is said to magpie once; said again it is nothing to
        // renew, so magpie's log isn't the same line every try (plugins#1711)
        const fail = (key, e) => {
          told(home, key, e)
          if (e.quiet) return undefined
          throw e
        }
        if (!renewed && exe) {
          const was = c?.key ?? ""
          const held = holding(home, was)
          // failed lately: not run again till its time, nor ever once
          // Grok ended the sign-in
          if (held) return held.final ? fail(was, c ? signInEnded(home, held) : Object.assign(new Error(notSignedIn(home)), { final: true })) : undefined
          r = await renew(exe, home)
          c = await credential(home)
          settle(home, was, c, r)
          if (c && endedFor(home, c.key)) return fail(c.key, signInEnded(home, r))
        }
        // the CLI holds no sign-in there any more (`grok logout`, or one
        // it cleared on a refusal for good): one has to be made again
        if (!c) return fail("", Object.assign(new Error(notSignedIn(home)), { final: true }))
        // the CLI couldn't renew it: tried again later, backing off
        if (exe && c.expires && c.expires <= Date.now()) return fail(c.key, unrenewed(home, r, rolled ? exe : ""))
        // only the unified build is here, which can't renew it (plugins#1771)
        if (!exe && rolled && c.expires && c.expires <= Date.now()) return fail(c.key, new Error(rolledOut(found, rolled)))
        if (c.key === auth.access && c.expires === auth.expires) return undefined
        // magpie saves what this gives
        const out = { access: c.key, expires: c.expires }
        if (c.email && c.email !== auth.accountId) out.accountId = c.email
        return out
      },
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth || auth.type !== "oauth") return {}
        return {
          baseURL: BASE,
          apiKey: "grok",
          async fetch(input, init) {
            const auth = await getAuth()
            if (!auth?.refresh) throw new Error("Grok is not signed in; run `grok login`")
            const home = await homeHere(auth)
            const req = new Request(input, init)
            if (new URL(req.url).pathname.match(/\/audio\/(transcriptions|translations)$/)) return transcribe(home, req, init)
            const search = new URL(req.url).pathname.endsWith("/responses") && magpie?.option?.(PROVIDER, "x_search") === true
            let body = rewrite(bodyText(init?.body), search)
            let parsed = {}
            if (typeof body === "string") {
              try {
                parsed = JSON.parse(body) ?? {}
              } catch {}
            }
            let c = await token(home)
            await remember(auth, c)
            const headers = new Headers(req.headers)
            const asked = modelOf(parsed.model)
            if (asked.model) {
              headers.set("x-grok-model-override", asked.model)
              if (asked.window && typeof body === "string") {
                parsed.model = asked.model
                body = JSON.stringify(parsed)
              }
            }
            if (asked.window) headers.set("x-grok-context-window", String(asked.window))
            if (typeof parsed.prompt_cache_key === "string" && parsed.prompt_cache_key) headers.set("x-grok-conv-id", parsed.prompt_cache_key)
            // Grok Build asks the proxy to watch every Responses stream for a
            // model stuck repeating itself: without these the proxy cuts a
            // loop only after ~4K tokens, and a looser one (a fence or a line
            // over and over) runs to max_output_tokens (yetone/magpie#3594).
            // The values are Grok Build 1.0.67's (doom_loop_recovery's
            // max_threshold is the 64).
            if (new URL(req.url).pathname.endsWith("/responses")) {
              for (const [k, v] of LOOP_CHECKS) if (!headers.has(k)) headers.set(k, v)
            }
            headers.delete("content-length")
            let at = 0 // when the last request went out, signed
            const send = async (key) => {
              await sign(headers, key)
              at = Date.now()
              return fetch(req.url, { ...init, method: req.method, headers, body })
            }
            // Grok's answer goes on as it came, the account kept, as the
            // built-in never marked a Grok account lapsed nor cleared one.
            // A token Grok turns away before its time (it can, ahead of
            // expires_at) is renewed by Grok Build and the request sent once
            // more; one Grok Build couldn't renew is a 401 saying so, and
            // what helps.
            //
            // A 401 that wasn't Grok's judgement of the token, on one Grok
            // Build left as it was and still good, is a refusal that passes
            // by itself (plugins#818): a 503 saying so, with Retry-After,
            // so magpie rests the account a moment and asks the next, and
            // never says to sign in again. How long Grok took to answer is
            // in the words: the wait is Grok's, not the plugin's.
            let triedRenewal = false
            const sendWithRenewal = async () => {
              let res = await send(c.key)
              if (res.status === 401 && !triedRenewal && (typeof body === "string" || body == null)) {
                triedRenewal = true
                const took = Date.now() - at
                const said = (await res.text().catch(() => "")).slice(0, 300)
                try {
                  c = await token(home, c.key, said)
                } catch (e) {
                  note(home, res)
                  const after = took >= 1000 ? ` after ${Math.round(took / 1000)}s` : ""
                  if (e?.transient) {
                    return new Response(JSON.stringify({ error: { message: `${e.message}. Grok answered 401${after}`, type: "server_error", code: "auth_refused_transient" } }), {
                      status: 503,
                      headers: { "content-type": "application/json", "retry-after": String(RETRY_SECS) },
                    })
                  }
                  return new Response(JSON.stringify({ error: { message: `${e.message}${said ? `. Grok said${after}: ${said}` : ""}`, type: "authentication_error", code: "sign_in_unrenewed" } }), {
                    status: 401,
                    statusText: res.statusText,
                    headers: { "content-type": "application/json" },
                  })
                }
                await remember(auth, c)
                res = await send(c.key)
              }
              note(home, res)
              return res
            }
            return kept(await cutRetry(await sendWithRenewal(), sendWithRenewal))
          },
        }
      },
      methods: [
        {
          type: "oauth",
          label: "Sign in with Grok Build (device code)",
          authorize: signIn,
        },
        {
          type: "oauth",
          label: "Use Grok Build's current sign-in",
          authorize: current,
        },
        {
          type: "oauth",
          label: "Import CPA Grok account JSON",
          prompts: [
            {
              type: "text",
              key: "path",
              message: "Path to the CPA xAI account JSON. Stop using this account in CPA after import; its refresh token rotates.",
              placeholder: "~/.cli-proxy-api/xai-<email>.json",
              validate: (v) => (String(v ?? "").trim() ? undefined : "Enter the path to a CPA xAI account JSON file"),
            },
          ],
          authorize: importCPA,
        },
      ],
      // magpie's: how much of the subscription's allowance is gone. A read
      // Grok answered shows the sign-in works, so it clears a mark that says
      // to sign in again; one that failed leaves the account as it is
      async usage(getAuth) {
        const auth = await getAuth()
        let home
        let c
        try {
          if (!auth || auth.type !== "oauth" || !auth.refresh) throw new Error("Grok is not signed in; run `grok login`")
          home = await homeHere(auth)
          c = await token(home)
        } catch (e) {
          return { error: e.message, windows: [], signIn: "kept" }
        }
        await remember(auth, c)
        let u = await usage(c.key)
        // a token turned away is renewed once, as a request's is
        if (u.status === 401) {
          try {
            c = await token(home, c.key, u.said)
          } catch (e) {
            return { error: e.message, windows: [], signIn: "kept" }
          }
          await remember(auth, c)
          u = await usage(c.key)
        }
        delete u.status
        delete u.said
        if (!u.error) u.windows = [...rateWindow(home), ...u.windows]
        return { ...u, signIn: u.error ? "kept" : "renewed" }
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const have = provider?.models ?? {}
        if (!auth || auth.type !== "oauth" || !auth.refresh) return have
        // a list Grok couldn't give is a failure, not the few configured:
        // magpie keeps the list it had. A sign-in failure told once already
        // (plugins#1711) falls back saying nothing, so magpie's log doesn't
        // get the same line on every list
        const quietly = (e) => {
          if (!e?.quiet) throw e
          return { ...have, [Symbol.for("magpie.fellBack")]: true }
        }
        let home
        let c
        try {
          home = await homeHere(auth)
          c = await token(home)
        } catch (e) {
          return quietly(e)
        }
        let list
        try {
          list = await listModels(c.key)
        } catch (e) {
          if (e?.status !== 401) throw e
          // turned away before its time: renewed once, as a request's is
          try {
            c = await token(home, c.key, e.said)
          } catch (e) {
            return quietly(e)
          }
          list = await listModels(c.key).catch((e) => {
            throw e?.status === 401 ? new Error(dead(home)) : e
          })
        }
        const base = have["grok-4.7"] ?? Object.values(have)[0] ?? {}
        const out = {}
        for (const m of list) {
          const was = have[m.id] ?? have[m.apiId] ?? base
          out[m.id] = {
            ...was,
            id: m.id,
            providerID: provider.id,
            name: m.name,
            // the id as offered, window and all: magpie and the AI SDK send
            // api.id as the body's model, and fetch reads the window from it
            // (modelOf) before Grok sees the plain model
            api: { ...(was.api ?? {}), id: m.id, url: BASE, npm: "@ai-sdk/openai" },
            limit: { ...(was.limit ?? {}), context: m.context || was.limit?.context || 0, output: was.limit?.output ?? 0 },
            capabilities: {
              ...(was.capabilities ?? {}),
              reasoning: m.efforts.length > 0 || !!was.capabilities?.reasoning,
              attachment: true,
              toolcall: true,
              input: { ...(was.capabilities?.input ?? {}), text: true, image: true },
            },
            variants: Object.fromEntries(m.efforts.map((e) => [e, { reasoningEffort: e }])),
          }
        }
        return out
      },
    },
  }
}

// for tests
export const _internal = { sttRequest, sttAnswer, rewrite, objectRoot, bodyText, limited, HOLD_MS, windowsOf, modelOf, waits, backoff, cli, early, verdict, STATE }
