// A business account (Google Workspace, Gemini Enterprise, Google Cloud)
// signs in with `agy login`, not `agy acp --login`, whose personal plans
// alone leave it "not eligible for Antigravity". `agy login` lists the
// account's plans after the code and reads the number of one. A fake agy
// prints them in the format strings of agy 1.6.7; no account, no network.
import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { BUSINESS_LOGIN_AGY_VERSION, businessLoginTooOld, parsePlans, pickBusinessPlan, startLogin } from "./login.mjs"

setDefaultTimeout(30_000)

const PERSONAL = "Google AI Pro"
const ENTERPRISE = "Gemini Enterprise (Project: corp-a)"
const PAYGO = "Pay-as-you-go (corp-b, global)"
const WORKSPACE = "Google Workspace (Managed by corp.example)"
const plansOf = (...labels) => labels.map((label, i) => ({ n: i + 1, label }))

describe("the plans agy lists", () => {
  test("are read by number and name", () => {
    expect(parsePlans(`\nSelect a plan for me@corp.example:\n  1. ${PERSONAL}\n  2. ${ENTERPRISE}\n\nEnter plan number (1-2, or q to cancel): `)).toEqual(plansOf(PERSONAL, ENTERPRISE))
    expect(parsePlans(`Select a plan:\r\n  1. ${PAYGO}\r\n`)).toEqual(plansOf(PAYGO))
    expect(parsePlans("Signed in.")).toEqual([])
  })

  test("the only business plan is taken, beside personal ones too", () => {
    for (const label of [ENTERPRISE, PAYGO, WORKSPACE, "Google AI Ultra for Business", "Gemini Enterprise"]) {
      expect(pickBusinessPlan(plansOf(PERSONAL, label))).toEqual({ n: 2, label })
    }
  })

  test("a personal plan is never taken unasked", () => {
    for (const label of [PERSONAL, "Google AI Ultra", "Antigravity"]) {
      expect(pickBusinessPlan(plansOf(label)).error).toContain(`no business plan for this account; ask your organization's administrator for one. Its plans: ${label}`)
    }
    expect(pickBusinessPlan([]).error).toContain("Its plans: none")
  })

  test("several business plans are named, not chosen from", () => {
    const { error } = pickBusinessPlan(plansOf(ENTERPRISE, PAYGO))
    expect(error).toContain("choose the plan by name")
    expect(error).toContain(ENTERPRISE)
    expect(error).toContain(PAYGO)
  })

  test("a plan is named by a part of its name, or by all of it", () => {
    expect(pickBusinessPlan(plansOf(ENTERPRISE, PAYGO), " CORP-B ")).toEqual({ n: 2, label: PAYGO })
    expect(pickBusinessPlan(plansOf(ENTERPRISE, "Gemini Enterprise"), "gemini enterprise")).toEqual({ n: 2, label: "Gemini Enterprise" })
    expect(pickBusinessPlan(plansOf(ENTERPRISE, PAYGO), "corp").error).toContain('more than one plan matches "corp"')
    expect(pickBusinessPlan(plansOf(ENTERPRISE, PAYGO), "corp-z").error).toContain('no plan matches "corp-z"')
  })
})

test("an agy before the business plans is told apart, one that doesn't say its version is asked", () => {
  expect(businessLoginTooOld("1.5.29", "/bin/agy")).toContain(`agy 1.5.29 (/bin/agy) is too old for the business sign-in`)
  expect(businessLoginTooOld("1.5.29")).toContain("agy update")
  for (const v of [BUSINESS_LOGIN_AGY_VERSION, "1.5.31", "1.6.0", "2.0.0", null, ""]) expect(businessLoginTooOld(v)).toBeNull()
})

describe.skipIf(process.platform === "win32")("with an agy", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-business-")))
  const agy = path.join(tmp, "agy")
  const args = path.join(tmp, "args")
  const picked = path.join(tmp, "picked")
  const saved = {}
  const set = (k, v) => { if (!(k in saved)) saved[k] = process.env[k]; process.env[k] = v }
  const read = (file) => { try { return fs.readFileSync(file, "utf8").trim() } catch { return null } }

  beforeAll(() => {
    // FAKE_PLANS: the plans it lists, one a line; FAKE_TAKEN: the plan it
    // takes unasked; neither: it finds none
    fs.writeFileSync(agy, `#!/bin/sh
case "$1" in
  --help) echo "Usage: agy [flags]"; exit 0 ;;
  --version) echo "\${FAKE_VERSION:-1.6.7}"; exit 0 ;;
  models) [ -n "$FAKE_NO_MODELS" ] && { echo "Error: nothing" >&2; exit 1; }; echo "gemini-3.8-flash  Gemini 3.8 Flash"; exit 0 ;;
esac
echo "$*" >> '${args}'
[ "$1" = "acp" ] && [ "$2" != "--login" ] && exit 1
[ -n "$FAKE_NO_LOGIN" ] && { echo 'Error: unexpected argument "login".'; echo 'Prompts are read only from -p/--print, -i/--prompt-interactive, or stdin, so this argument would have been ignored.'; exit 2; }
signed() {
  mkdir -p "$HOME/.gemini/antigravity-cli/cache"
  echo '{"unified":true,"id_token_email":"me@corp.example","token":{"access_token":"a","refresh_token":"r"}}' > "$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified"
  : > "$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified-session"
  echo '{"consumerOnboardingComplete":false,"enterpriseOnboardingComplete":false,"onboardingComplete":false}' > "$HOME/.gemini/antigravity-cli/cache/onboarding.json"
}
printf 'Open this URL in a browser to sign in with Google:\\n\\n  https://accounts.google.com/o/oauth2/auth?state=test\\n\\n'
printf 'Paste the authorization code (or full callback URL) and press enter: '
read -r code
[ "$code" = "bad" ] && { echo; echo 'Error: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."'; exit 1; }
[ "$1" = "acp" ] && { signed; exit 0; }
if [ -n "$FAKE_TAKEN" ]; then signed; echo; echo "Signed in as me@corp.example ($FAKE_TAKEN)."; exit 0; fi
if [ -z "$FAKE_PLANS" ]; then echo; echo "Error: no plan found for this account; launch 'agy' for other billing options"; exit 1; fi
printf '\\nSelect a plan for me@corp.example:\\n'
i=0
while IFS= read -r plan; do i=$((i+1)); printf '  %d. %s\\n' "$i" "$plan"; done <<PLANS
$FAKE_PLANS
PLANS
printf '\\nEnter plan number (1-%d, or q to cancel): ' "$i"
read -r n
echo "$n" > '${picked}'
[ "$n" = "q" ] && { echo "Error: login cancelled"; exit 1; }
signed
echo "Signed in as me@corp.example."
`, { mode: 0o755 })
    set("XDG_STATE_HOME", path.join(tmp, "state"))
    set("AGY_PATH", agy)
  })
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  beforeEach(() => {
    fs.rmSync(args, { force: true })
    fs.rmSync(picked, { force: true })
  })

  const login = async (env, code = "code", named = "") => {
    const l = await startLogin(agy, { ...process.env, HOME: path.join(tmp, "home"), ...env }, { startMs: 10_000, pickPlan: (plans) => pickBusinessPlan(plans, named) })
    return l.error ? l : l.finish(code, { finishMs: 10_000 })
  }

  test("the business plan's number is given to `agy login`", async () => {
    expect(await login({ FAKE_PLANS: `${PERSONAL}\n${ENTERPRISE}` })).toEqual({ ok: true, plan: ENTERPRISE })
    expect(read(args)).toBe("login --no-browser")
    expect(read(picked)).toBe("2")
  })

  test("a sign-in with no plan to take is called off, and says which there are", async () => {
    const several = await login({ FAKE_PLANS: `${ENTERPRISE}\n${PAYGO}` })
    expect(several.error).toContain("choose the plan by name")
    expect(read(picked)).toBe("q")
    expect(await login({ FAKE_PLANS: `${ENTERPRISE}\n${PAYGO}` }, "code", "corp-b")).toEqual({ ok: true, plan: PAYGO })
    expect((await login({ FAKE_PLANS: PERSONAL })).error).toContain("no business plan")
  })

  test("a plan agy takes unasked is held to the same rule", async () => {
    expect(await login({ FAKE_TAKEN: WORKSPACE })).toEqual({ ok: true, plan: WORKSPACE })
    expect((await login({ FAKE_TAKEN: PERSONAL })).error).toContain("no business plan")
    expect(read(picked)).toBeNull()
  })

  test("no plan at all, a wrong code and an agy with no `agy login` each say so", async () => {
    const none = await login({})
    expect(none.error).toContain("ask your organization's administrator")
    expect(none.error).not.toContain("launch 'agy'")
    expect((await login({ FAKE_PLANS: ENTERPRISE }, "bad")).error).toContain("Google turned the code away")
    const old = await login({ FAKE_NO_LOGIN: "1" })
    expect(old.error).toContain(`"agy login", which has business plans from agy ${BUSINESS_LOGIN_AGY_VERSION} on`)
  })

  describe("the plugin's sign-in methods", () => {
    const onboarding = (id) => JSON.parse(read(path.join(tmp, "state", "agy-tui", "accounts", id, ".gemini", "antigravity-cli", "cache", "onboarding.json")))
    const homes = () => { try { return fs.readdirSync(path.join(tmp, "state", "agy-tui", "accounts")) } catch { return [] } }
    const run = async (env, method, inputs) => {
      const was = {}
      for (const [k, v] of Object.entries(env)) { was[k] = process.env[k]; process.env[k] = v }
      try {
        const { AgyTuiPlugin } = await import("./index.mjs?business-login")
        const a = await (await AgyTuiPlugin()).auth.methods[method].authorize(inputs)
        return a.url ? await a.callback("code") : a
      } finally {
        for (const [k, v] of Object.entries(was)) v === undefined ? delete process.env[k] : (process.env[k] = v)
      }
    }

    test("a business account is kept with its plan, past agy's business first-run screen", async () => {
      const r = await run({ FAKE_PLANS: `${PERSONAL}\n${ENTERPRISE}` }, 1, { planChoice: "auto" })
      expect(r.type).toBe("success")
      expect(r.metadata).toEqual({ agyHome: r.metadata.agyHome, email: "me@corp.example", plan: ENTERPRISE })
      expect(onboarding(r.metadata.agyHome)).toEqual({ consumerOnboardingComplete: true, enterpriseOnboardingComplete: true, onboardingComplete: true })
    })

    test("a plan name counts only when the user chose by name", async () => {
      const both = { FAKE_PLANS: `${ENTERPRISE}\n${PAYGO}` }
      expect((await run(both, 1, { planChoice: "named", planName: "corp-b" })).metadata.plan).toBe(PAYGO)
      expect((await run(both, 1, { planChoice: "auto", planName: "corp-b" })).type).toBe("failed")
    })

    test("a sign-in that fails leaves no account folder", async () => {
      const before = homes()
      expect((await run({ FAKE_PLANS: PERSONAL }, 1, { planChoice: "auto" })).type).toBe("failed")
      expect((await run({ FAKE_PLANS: ENTERPRISE, FAKE_NO_MODELS: "1" }, 1, { planChoice: "auto" })).error).toContain("agy signed in, but")
      expect(homes()).toEqual(before)
    })

    test("the personal sign-in is as it was: `agy acp --login`, no plan asked, no business screen marked", async () => {
      const r = await run({ FAKE_PLANS: ENTERPRISE }, 0)
      expect(r.type).toBe("success")
      expect(read(args).split("\n")[0]).toBe("acp --login")
      expect(read(picked)).toBeNull()
      expect("plan" in r.metadata).toBe(false)
    })
  })
})
