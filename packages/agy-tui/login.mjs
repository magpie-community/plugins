import { spawn } from "node:child_process"
import os from "node:os"
import { oldAgyError } from "./agy-version.mjs"
import { agySpawnSpec } from "./platform.mjs"

// The Google sign-in, run by agy itself (from the agy-cli plugin's
// login.mjs): `agy acp --login` prints Google's sign-in link, then reads
// the code the page shows from stdin, trades it and keeps the token in
// the account's home. The plugin never sees the token. magpie opens the
// link and takes the code in its own field.

export const LOGIN_WAIT_MS = 15 * 60 * 1000
export const LOGIN_START_MS = 30_000
export const LOGIN_FINISH_MS = 60_000

const SIGN_IN_LINK = /https:\/\/accounts\.google\.com\/[^\s"'<>]+/
// An agy with no `agy acp --login` (before 1.5.0): one older still has no
// acp and takes "acp" for a prompt, a later one prints acp's usage.
const NO_LOGIN = /Prompts are read only from|unexpected argument "acp|Usage:/

// The business sign-in is `agy login`: agy's unified track, which has the
// Google Workspace, Gemini Enterprise and Google Cloud plans. `agy acp
// --login` signs in to the personal plans alone, and an account that has
// only a business one is then "not eligible for Antigravity, because it is
// not currently available in your location". After the code, `agy login`
// lists the account's plans and reads the number of one:
//
//   Select a plan for me@corp.example:
//     1. Gemini Enterprise (Project: my-project)
//
//   Enter plan number (1-1, or q to cancel):
//
// An account with one plan may be put on it unasked; the last line names it:
// `Signed in as me@corp.example (Google Workspace).`
export const BUSINESS_LOGIN_AGY_VERSION = "1.5.30"
const PLAN_PROMPT = /Enter plan number \(1-\d+, or q to cancel\):/
const PLAN_TAKEN = /Signed in as \S+ \((.+)\)\.\s*$/
const NO_PLAN = /no plan found for this account/i
// what agy calls a business plan: its kind, then whom it is for, who
// manages it or its project
const BUSINESS_PLAN = /^(?:Pay-as-you-go|Gemini Enterprise|Gemini Team|Google Workspace)\b|\bfor Business\b|\((?:Managed by|Project:) /i

// businessLoginTooOld is why agy at version can't run the business sign-in,
// or null (also for an agy that doesn't say its version: it is asked).
export function businessLoginTooOld(version, file = "") {
  const parts = (v) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? "").trim())?.slice(1).map(Number)
  const have = parts(version)
  if (!have) return null
  const need = parts(BUSINESS_LOGIN_AGY_VERSION)
  const at = need.findIndex((n, i) => n !== have[i])
  return at < 0 || have[at] > need[at] ? null : oldBusinessLogin(version, file)
}

function oldBusinessLogin(version, file) {
  return `${version ? `agy ${version}` : "this agy"}${file ? ` (${file})` : ""} is too old for the business sign-in: it runs "agy login", ` +
    `which has business plans from agy ${BUSINESS_LOGIN_AGY_VERSION} on. Run "agy update" in a terminal, then sign in again.`
}

// parsePlans is the numbered plans `agy login` last listed in text.
export function parsePlans(text) {
  const said = String(text)
  const from = said.lastIndexOf("Select a plan")
  if (from < 0) return []
  return [...said.slice(from).matchAll(/^ {2}(\d+)\. (.+?)\s*$/gm)].map((m) => ({ n: Number(m[1]), label: m[2] }))
}

// pickBusinessPlan is the plan the user named (by a part of its name), or
// the account's only business plan. It never takes a personal plan unasked,
// nor one of several: which plan pays is the user's to say.
export function pickBusinessPlan(plans, named = "") {
  const name = String(named ?? "").trim()
  const want = name.toLowerCase()
  const listed = plans.map((p) => p.label).join("; ") || "none"
  const same = want ? plans.filter((p) => p.label.toLowerCase() === want) : []
  const fit = same.length ? same : plans.filter((p) => (want ? p.label.toLowerCase().includes(want) : BUSINESS_PLAN.test(p.label)))
  if (fit.length === 1) return fit[0]
  if (want) return { error: `${fit.length ? "more than one plan matches" : "no plan matches"} "${name}". This account's plans: ${listed}` }
  if (fit.length) return { error: `this account has more than one business plan; sign in again and choose the plan by name. Its plans: ${listed}` }
  return { error: `Google lists no business plan for this account; ask your organization's administrator for one. Its plans: ${listed}` }
}

let pending = null

function lastLine(text) {
  return String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) ?? ""
}

function stop(child) {
  try { child.stdin?.end() } catch {}
  try { child.kill() } catch {}
}

// startLogin starts agy's sign-in with env (the account's) and resolves
// with its link and finish, or with why it couldn't start. A second
// sign-in ends the first's agy. With pickPlan it is the business sign-in:
// pickPlan(plans) is the plan of agy's list to take ({ n, label }), or why
// none is ({ error }).
export function startLogin(agy, env, { waitMs = LOGIN_WAIT_MS, startMs = LOGIN_START_MS, pickPlan = null } = {}) {
  if (pending) {
    stop(pending)
    pending = null
  }
  return new Promise((resolve) => {
    let child
    try {
      // a .cmd on Windows goes through cmd.exe, which refuses to spawn it
      // directly (EINVAL) (#2602)
      const spec = agySpawnSpec(agy, pickPlan ? ["login", "--no-browser"] : ["acp", "--login"], process.platform, env ?? process.env)
      child = spawn(spec.file, spec.args, { env, cwd: os.tmpdir(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...spec.options })
    } catch (err) {
      resolve({ error: `couldn't run agy: ${err.message}` })
      return
    }
    pending = child
    let out = ""
    let settled = false
    let exited = null
    const waiters = []
    // where agy's output was when it was given the code, and the plan taken
    let codeAt = -1
    let plan = null
    const settle = (value) => {
      if (settled) return
      settled = true
      clearTimeout(startTimer)
      resolve(value)
    }
    const startTimer = setTimeout(() => {
      stop(child)
      settle({ error: `agy didn't print a sign-in link within ${Math.round(startMs / 1000)}s${lastLine(out) ? ` (${lastLine(out)})` : ""}` })
    }, startMs)
    const waitTimer = setTimeout(() => stop(child), waitMs)
    waitTimer.unref?.()
    const read = (data) => {
      out += data
      const link = SIGN_IN_LINK.exec(out)?.[0]
      if (link) settle({ url: link, finish })
      if (pickPlan && !plan && codeAt >= 0 && PLAN_PROMPT.test(out.slice(codeAt))) {
        plan = pickPlan(parsePlans(out.slice(codeAt)))
        try { child.stdin.write(`${plan.error ? "q" : plan.n}\n`) } catch {}
      }
    }
    child.stdout?.setEncoding("utf8")
    child.stderr?.setEncoding("utf8")
    child.stdout?.on("data", read)
    child.stderr?.on("data", read)
    child.stdin?.on("error", () => {})
    child.on("error", (err) => {
      exited = { code: null, err }
      for (const w of waiters.splice(0)) w()
      settle({ error: `couldn't run agy: ${err.message}` })
    })
    child.on("close", (code) => {
      clearTimeout(waitTimer)
      if (pending === child) pending = null
      exited = exited ?? { code }
      for (const w of waiters.splice(0)) w()
      // an agy too old to sign in says so, with what to run, not its own
      // complaint about the arguments
      if (NO_LOGIN.test(out) && !SIGN_IN_LINK.test(out)) settle({ error: pickPlan ? oldBusinessLogin("", agy) : oldAgyError("", agy) })
      settle({ error: `agy exited before printing a sign-in link${lastLine(out) ? `: ${lastLine(out)}` : ""}` })
    })

    // finish hands agy the code and waits for it to trade it.
    async function finish(code, { signal, finishMs = LOGIN_FINISH_MS } = {}) {
      const value = String(code ?? "").trim()
      if (!value || /[\r\n]/.test(value)) {
        stop(child)
        return { error: "paste the code the sign-in page shows" }
      }
      if (exited) return { error: "this sign-in is over (its link waits 15 minutes); start it again" }
      const before = out.length
      codeAt = before
      const done = new Promise((r) => waiters.push(r))
      let timer
      const late = new Promise((r) => { timer = setTimeout(() => r("late"), finishMs) })
      const onAbort = () => stop(child)
      signal?.addEventListener?.("abort", onAbort, { once: true })
      try {
        child.stdin.write(value + "\n")
        if ((await Promise.race([done, late])) === "late") {
          stop(child)
          return { error: `agy didn't finish the sign-in within ${Math.round(finishMs / 1000)}s` }
        }
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener?.("abort", onAbort)
      }
      if (pickPlan && !plan && exited.code === 0) {
        // the plan agy took unasked is held to the same rule
        const label = PLAN_TAKEN.exec(out.slice(before))?.[1]
        if (label) plan = pickPlan([{ n: 1, label }])
      }
      if (plan?.error) return { error: plan.error }
      if (exited.code === 0) return { ok: true, ...(plan ? { plan: plan.label } : {}) }
      const said = lastLine(out.slice(before)) || lastLine(out)
      if (pickPlan && NO_PLAN.test(said)) return pickPlan([])
      if (/invalid_grant/.test(said)) return { error: `Google turned the code away: mistyped, used already, or from another sign-in page. Start the sign-in again. (${said})` }
      return { error: said || `agy exited with code ${exited.code}` }
    }
  })
}
