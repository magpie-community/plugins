// uosai.js — read and write UOS AI's own model list.
//
// UOS AI (uos-ai-assistant) keeps its providers and models in a SQLite file:
//
//   ${XDG_DATA_HOME:-~/.local/share}/deepin/uos-ai-assistant/db/app
//
//   CREATE TABLE provider (id TEXT PRIMARY KEY, name TEXT NOT NULL,
//                          auth TEXT, provider TEXT NOT NULL, additional TEXT);
//   CREATE TABLE models   (id TEXT PRIMARY KEY, provider TEXT NOT NULL,
//                          model TEXT NOT NULL, params TEXT, additional TEXT);
//
// A provider row is one account: its id, a display name, its `auth` JSON
// ({"api_key": "..."}), which vendor it speaks (`openai_compatible`, ...),
// and its `additional` JSON ({"provider_host": "https://..."}). A model row
// points back at that provider id by `provider`, and its `model` JSON is
// built by ModelsTable::createModel:
//
//   {"arch": 1, "ability": 5, "model_id": "deepseek/deepseek-flash",
//    "name": "deepseek/deepseek-flash", "config": {"context_window": 1048576,
//                                   "reasoning_effort": ["low", "high"]}}
//
// `name` is the model id, not a display name: two providers can offer a model
// under the same friendly name, and the id is what tells them apart in UOS
// AI's list.
//
// `arch` 1 is a language model (ModelArch::MaLanguage); `ability` is a bit
// set (ModelAbility): text 1, image 2, tool call 4, reasoning 8, preserved
// thinking 16.
//
// OaiChatModel appends "/chat/completions" to `provider_host` unless it
// already ends with it, and sends the API key as a bearer token. So a host
// of "http://127.0.0.1:3425" reaches magpie's gateway at
// /v1/chat/completions only when the "/v1" is part of the host.
//
// Everything here is bounded: we touch this file on the user's click, we
// never delete a row we did not write, and every write is recorded so it can
// be undone.

import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import { copyFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"

// The provider id we write. It is a slug, so the rows are easy to find and
// to take back; UOS AI treats it like any other provider id (a UUID).
export const PROVIDER_ID = "magpie-gateway-0000-4000-8000-000000000001"

// The display name UOS AI's model list shows for the account.
export const PROVIDER_NAME = "magpie"

// What UOS AI speaks to reach magpie. This is the OpenAI-compatible vendor
// that takes an arbitrary base URL (the UI's "自定义"/custom entry).
export const PROVIDER_TYPE = "openai_compatible"

// The key magpie's gateway is sent. On this machine the gateway takes any
// key, and one named `magpie-<app-id>` is what makes magpie count UOS AI's
// calls as their own app in Usage (docs/integrating.md).
export const API_KEY = "magpie-uos-ai"

export const ARCH_LANGUAGE = 1

// ModelAbility bits.
export const ABILITY = { text: 1, image: 2, toolCall: 4, reasoning: 8, preservedThinking: 16 }

/** The SQLite file UOS AI keeps its model list in. */
export function uosAiDbPath(env = process.env, home = homedir()) {
  const dataHome = env.XDG_DATA_HOME && env.XDG_DATA_HOME.trim()
    ? env.XDG_DATA_HOME
    : path.join(home, ".local", "share")
  return path.join(dataHome, "deepin", "uos-ai-assistant", "db", "app")
}

// All plugins share one Bun plugin host, so nothing here may run sqlite3
// synchronously: a busy database (UOS AI writing, a lock, a slow disk) would
// freeze every other provider in the host. These helpers return promises and
// the functions that use them are async all the way up to bridge.mjs.
const MAX_SQLITE_OUTPUT = 16 * 1024 * 1024

/**
 * Run sqlite3 and collect its stdout. `opts.input` is written to stdin.
 * `opts.env` replaces the process environment when given. A timeout kills
 * the child and rejects; the error keeps sqlite3's stderr on `.stderr`.
 */
function runSqlite(args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("sqlite3", args, {
      env: opts.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    let stdout = ""
    let stderr = ""
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL")
      } catch {}
      finish(reject, Object.assign(new Error(`sqlite3 timed out after ${opts.timeout ?? 8000}ms`), { stderr }))
    }, opts.timeout ?? 8000)
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (d) => {
      if (stdout.length < MAX_SQLITE_OUTPUT) stdout += d
    })
    child.stderr.on("data", (d) => {
      if (stderr.length < MAX_SQLITE_OUTPUT) stderr += d
    })
    child.on("error", (e) => {
      finish(reject, Object.assign(e, { stderr: stderr || e.message }))
    })
    child.on("close", (code, signal) => {
      if (code === 0) finish(resolve, stdout)
      else {
        const why = signal ? `killed by ${signal}` : `exited with code ${code}`
        finish(reject, Object.assign(new Error(stderr.trim() || `sqlite3 ${why}`), { stderr, code, signal }))
      }
    })
    child.stdin.on("error", () => {})
    if (opts.input != null) child.stdin.end(opts.input)
    else child.stdin.end()
  })
}

/** sqlite3 -json rows out of a read-only query, or an empty list. */
async function query(dbFile, sql) {
  let out
  try {
    out = await runSqlite(["-readonly", "-json", dbFile, sql], {
      timeout: 8000,
      // A locked file (UOS AI writing) is retried rather than waited on
      // forever; UOS AI holds the database only for a moment at a time.
      env: { ...process.env, SQLITE_BUSY_TIMEOUT: "3000" },
    })
  } catch (e) {
    const msg = String(e?.stderr ?? e?.message ?? e)
    if (/no such table/i.test(msg)) return []
    if (/unable to open database/i.test(msg)) return []
    throw new Error(`couldn't read UOS AI's database: ${oneLine(msg)}`)
  }
  const text = out.trim()
  if (!text) return []
  return JSON.parse(text)
}

function oneLine(s) {
  return String(s).split("\n").map((l) => l.trim()).filter(Boolean).slice(-1)[0] ?? ""
}

/** Whether sqlite3 is there at all, which every write needs. */
export async function hasSqlite3() {
  try {
    await runSqlite(["--version"], { timeout: 5000 })
    return true
  } catch {
    return false
  }
}

/**
 * What UOS AI has now: whether its database is there, its providers, and
 * the models of the provider we write.
 */
export async function inspect(opts = {}) {
  const dbFile = opts.dbFile ?? uosAiDbPath()
  const out = {
    dbFile,
    installed: false,
    sqlite3: false,
    providers: [],
    ourProvider: null,
    ourModels: [],
  }
  out.sqlite3 = await hasSqlite3()
  if (!existsSync(dbFile)) return out
  out.installed = true
  if (!out.sqlite3) return out

  const providers = await query(dbFile, "SELECT id, name, provider, additional FROM provider")
  const models = await query(dbFile, "SELECT id, provider, model FROM models")
  out.providers = providers.map((p) => ({ id: p.id, name: p.name, provider: p.provider }))
  out.ourProvider = out.providers.find((p) => p.id === PROVIDER_ID) ?? null
  out.ourModels = models
    .filter((m) => m.provider === PROVIDER_ID)
    .map((m) => {
      const parsed = safeJson(m.model) ?? {}
      return { id: m.id, modelId: parsed.model_id ?? "", name: parsed.name ?? "" }
    })
  return out
}

function safeJson(s) {
  if (typeof s !== "string" || !s.trim()) return undefined
  try {
    return JSON.parse(s)
  } catch {
    return undefined
  }
}

/**
 * A magpie model from GET /v1/models as UOS AI's model row for it.
 *
 * `context_window` and the reasoning levels come straight from magpie, so a
 * model added in magpie shows up in UOS AI with the right context size and
 * thinking levels. UOS AI only knows low/medium/high/xhigh/max, so magpie's
 * "none" and anything outside that set are dropped rather than passed on.
 *
 * The row is named by the model id, never by magpie's display name: provider
 * A and provider B can both call a model "GPT-5.4", and the id is what stays
 * unambiguous in UOS AI's list.
 */
export function modelRowOf(m) {
  const modelId = String(m?.id ?? "")
  if (!modelId) return null
  const context = Number(m?.context_window ?? m?.context_length ?? 0)
  const levels = (Array.isArray(m?.reasoning_levels) ? m.reasoning_levels : (m?.supported_reasoning_levels ?? []).map((x) => x?.effort))
    .filter((x) => ["low", "medium", "high", "xhigh", "max"].includes(x))

  let ability = ABILITY.text
  if (Array.isArray(m?.modalities?.input) && m.modalities.input.includes("image")) ability |= ABILITY.image
  if (m?.tool_call === true) ability |= ABILITY.toolCall
  if (m?.reasoning === true || levels.length) ability |= ABILITY.reasoning

  const config = {}
  if (Number.isFinite(context) && context > 0) config.context_window = Math.trunc(context)
  if (levels.length) config.reasoning_effort = [...new Set(levels)]

  const rows = {
    arch: ARCH_LANGUAGE,
    ability,
    model_id: modelId,
    name: modelId,
    config,
  }
  if (!Object.keys(config).length) delete rows.config
  return rows
}

/**
 * A stable id for a model row, so re-running updates instead of piling up.
 *
 * The readable slug alone is not enough: `openai/gpt-5.4` and
 * `openai/gpt-5-4` normalize to the same slug, and long ids share a prefix
 * after the 60-character cut. A short digest of the exact model id keeps
 * distinct models from overwriting each other's row.
 */
export function modelRowId(modelId) {
  const id = String(modelId)
  const slug = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60)
  const digest = createHash("sha256").update(id).digest("hex").slice(0, 8)
  return `${PROVIDER_ID}:${slug || "model"}-${digest}`
}

/**
 * The rows we would write for `models` (magpie's GET /v1/models list).
 * Sorted, so a diff between runs reads the same way twice.
 */
export function planRows(models) {
  const seen = new Set()
  const rows = []
  for (const m of models ?? []) {
    const id = String(m?.id ?? "")
    if (!id || seen.has(id)) continue
    seen.add(id)
    const row = modelRowOf(m)
    if (!row) continue
    rows.push({ rowId: modelRowId(id), row })
  }
  return rows.sort((a, b) => a.row.model_id.localeCompare(b.row.model_id))
}

function sqlQuote(s) {
  return "'" + String(s).replace(/'/g, "''") + "'"
}

/** A transaction that writes our provider and its model rows, in one go. */
export function writeSql(rows, opts = {}) {
  const host = opts.host ?? "http://127.0.0.1:3425/v1"
  const name = opts.name ?? PROVIDER_NAME
  const auth = JSON.stringify({ api_key: opts.apiKey ?? API_KEY })
  const additional = JSON.stringify({ provider_host: host })
  const now = Date.now()
  const lines = [
    "PRAGMA busy_timeout=5000;",
    "BEGIN IMMEDIATE;",
    `INSERT INTO provider (id, name, auth, provider, additional) VALUES (${sqlQuote(opts.providerId ?? PROVIDER_ID)}, ${sqlQuote(name)}, ${sqlQuote(auth)}, ${sqlQuote(opts.providerType ?? PROVIDER_TYPE)}, ${sqlQuote(additional)}) ` +
      "ON CONFLICT(id) DO UPDATE SET name=excluded.name, auth=excluded.auth, provider=excluded.provider, additional=excluded.additional;",
  ]
  for (const { rowId, row } of rows) {
    lines.push(
      `INSERT INTO models (id, provider, model, params, additional) VALUES (${sqlQuote(rowId)}, ${sqlQuote(opts.providerId ?? PROVIDER_ID)}, ${sqlQuote(JSON.stringify(row))}, '{}', '{}') ` +
        "ON CONFLICT(id) DO UPDATE SET provider=excluded.provider, model=excluded.model;",
    )
  }
  // Models magpie no longer lists, that we wrote before: take them out.
  const keep = rows.map((r) => r.rowId)
  const keepSql = keep.length ? ` AND id NOT IN (${keep.map(sqlQuote).join(",")})` : ""
  lines.push(`DELETE FROM models WHERE provider = ${sqlQuote(opts.providerId ?? PROVIDER_ID)}${keepSql};`)
  lines.push("COMMIT;")
  return { sql: lines.join("\n"), count: rows.length, at: now }
}

/** Write UOS AI's database, after taking a backup of it. */
export async function apply(rows, opts = {}) {
  const dbFile = opts.dbFile ?? uosAiDbPath()
  if (!existsSync(dbFile)) throw new Error(`UOS AI's database isn't there (${dbFile}); is UOS AI installed?`)
  if (!(await hasSqlite3())) throw new Error("sqlite3 isn't installed; install it (sudo apt install sqlite3) and try again")
  const { sql, count } = writeSql(rows, opts)
  const backup = await backupOf(dbFile)
  try {
    await runSqlite([dbFile], { input: sql, timeout: 15000 })
  } catch (e) {
    const msg = String(e?.stderr ?? e?.message ?? e)
    if (/readonly|unable to open/i.test(msg)) {
      throw new Error(`UOS AI 的数据库不可写：${dbFile}（${oneLine(msg)}）`)
    }
    if (/locked|busy/i.test(msg)) {
      throw new Error("UOS AI 正占用数据库，请关闭 UOS AI 后再试")
    }
    throw new Error(`写入 UOS AI 数据库失败：${oneLine(msg)}`)
  }
  return { count, backup }
}

/**
 * A copy of the database, next to it. UOS AI is holding the file open while
 * we write, so a plain file copy could catch a half-written page; `VACUUM
 * INTO` makes a consistent copy with SQLite's own machinery. When the
 * database's own folder can't take it (a read-only mount, a locked-down
 * system), the copy goes to the user's home instead of failing the write:
 * a backup somewhere beats no backup at the cost of no write at all.
 */
export async function backupOf(dbFile) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const name = `magpie-uos-ai-backup-${stamp}.db`
  const beside = path.join(path.dirname(dbFile), "magpie-backups")
  const home = path.join(homedir(), ".local", "share", "magpie", "uosai-backups")

  for (const dir of [beside, home]) {
    if (!mkdirp(dir)) continue
    const target = path.join(dir, name)
    try {
      await runSqlite([dbFile, `VACUUM INTO ${sqlQuote(target)};`], { timeout: 20000 })
    } catch {
      // Fall back to a plain copy; it is a backup, not the record we undo from.
      try {
        await copyFile(dbFile, target)
      } catch {
        continue
      }
    }
    pruneBackups(dir, 10)
    return target
  }
  return ""
}

function mkdirp(dir) {
  try {
    mkdirSync(dir, { recursive: true })
    return true
  } catch {
    return false
  }
}

function pruneBackups(dir, keep) {
  try {
    const names = readdirSync(dir).filter((n) => n.endsWith(".db")).sort()
    for (const n of names.slice(0, Math.max(0, names.length - keep))) {
      rmSync(path.join(dir, n), { force: true })
    }
  } catch {}
}

/** Take back only the rows we wrote: the provider and its models. */
export async function revert(opts = {}) {
  const dbFile = opts.dbFile ?? uosAiDbPath()
  if (!existsSync(dbFile)) throw new Error(`UOS AI's database isn't there (${dbFile})`)
  if (!(await hasSqlite3())) throw new Error("sqlite3 isn't installed")
  const id = opts.providerId ?? PROVIDER_ID
  const sql = ["PRAGMA busy_timeout=5000;", "BEGIN IMMEDIATE;", `DELETE FROM models WHERE provider = ${sqlQuote(id)};`, `DELETE FROM provider WHERE id = ${sqlQuote(id)};`, "COMMIT;"].join("\n")
  try {
    await runSqlite([dbFile], { input: sql, timeout: 15000 })
  } catch (e) {
    const msg = String(e?.stderr ?? e?.message ?? e)
    if (/readonly|unable to open/i.test(msg)) throw new Error(`UOS AI 的数据库不可写：${dbFile}（${oneLine(msg)}）`)
    throw new Error(`移除 magpie 模型失败：${oneLine(msg)}`)
  }
  return { removed: true }
}
