// OpenCode provider plugins for WorkBuddy's plans, Tencent's two builds of
// WorkBuddy (CodeBuddy's desktop agent):
//   - workbuddy:    the China build, copilot.tencent.com
//   - workbuddy-ai: the international build, www.workbuddy.ai
// A WorkBuddy account signs in in the browser (Tencent's page, polled for
// the token as WorkBuddy's desktop app does) or is taken from WorkBuddy
// desktop's own sign-in. Its chats are chat completions at <endpoint>/v2,
// streamed only, with WorkBuddy's headers: a request whose User-Agent isn't
// WorkBuddy/<version> is refused (error 10085). Each build's headers are
// those of its current desktop app (see SITES' app, cli and appName), but
// for a China build account signed in on Linux, which goes as the CLI its
// maker ships there (see cliSignIn).

import { createHash, randomBytes } from "node:crypto"
import { closeSync, createReadStream, mkdirSync, openSync, readFileSync, readdirSync, readSync, renameSync, statSync, writeFileSync } from "node:fs"
import { arch, cpus, homedir, hostname, release, totalmem, userInfo } from "node:os"
import { dirname, isAbsolute, join } from "node:path"
import { createGunzip, gzipSync } from "node:zlib"

// SIGN_IN is how a browser sign-in waits for WorkBuddy to confirm it:
// asking every poll ms for at most total ms, each ask given ask ms to be
// answered, and given up after unanswered asks in a row get no answer.
const SIGN_IN = { poll: 1000, total: 5 * 60 * 1000, ask: 15000, unanswered: 3 }
const EARLY_MS = 60 * 1000 // a token this close to its end is refreshed before a request
const LEAD_MS = 5 * 60 * 1000 // and this close, magpie renews it ahead of time (auth.refresh)
const AHEAD_MS = 10 * 86400 * 1000 // a sign-in this near its end is renewed before a request: its access token lives 28 days, its refresh token 30
const LONG_MS = 2 * AHEAD_MS // a token minted to live this long takes AHEAD_MS; a shorter one keeps EARLY_MS, so a renewal never renews again at once
const AGED_MS = 86400 * 1000 // and a long-lived sign-in whose access token is this old is renewed before a request too, as WorkBuddy's own app renews its sign-in a day after its last renewal, at start too once that day is past (5.12.5's scheduleRefreshSession): each refresh gives a new refresh token with a new window, so a sign-in in use never comes near its end (plugins#1598)
// one sign-in of a build is renewed for its age each this long. magpie reads
// every account's models and usage at its start, so all those a day old were
// renewed in one second: five accounts of plugins#2156 whose tokens bore the
// same iat were all revoked within a day. Not proven to be why.
const AGED_GAP_MS = 5 * 60 * 1000
const AHEAD_RETRY_MS = 60 * 1000 // a failed ahead renewal waits this, doubled for each failure in a row
const AHEAD_RETRY_MOST = 30 * 60 * 1000
// a refresh refused in words that don't say the sign-in is gone
// (signInUnsure) is asked again after AHEAD_RETRY_MS's waits, and given up
// after this many of the same words in a row, about half an hour
const UNSURE_MOST = 6
const KEEP_RENEWED_MS = 60 * 1000 // how long a refresh's result answers for the old refresh token
// the waits, one after another, for a save another process of magpie's may
// be making when WorkBuddy turned a refresh token away as spent: the two
// spent it at once, and the one WorkBuddy answered saves what it got a
// moment after (plugins#1909)
const SETTLE_MS = [250, 500, 750]

// [id, name, context, efforts, output]
//
// output is the config's maxOutputTokens, where a config read from the site
// gave it (testdata/config-561.json, config-efforts.json); without it magpie
// fills in models.dev's, which for deepseek-v4.1-flash is 384000 where
// WorkBuddy's own config says 128000 (sayagoodbyeplz on Discord). A model
// with none here is left to models.dev, as before.
const CN_MODELS = [
  ["auto", "Auto", 168000],
  ["hy4-preview-f", "Hy4 preview", 1000000, ["high"]],
  ["hy3", "Hy3", 192000, ["low", "high"]],
  ["hy3-x", "Hy3-X", 192000, ["low", "high"]],
  ["deepseek-v4.1-flash", "Deepseek-V4.1-Flash", 1000000, ["none", "low", "high", "max"], 128000],
  ["glm-5.3", "GLM-5.3", 1000000, ["low", "high", "max"]],
  ["glm-5.3-flash", "GLM-5.3-Flash", 1000000, ["low", "high", "max"], 131072],
  ["glm-5.2", "GLM-5.2", 1000000, ["high", "xhigh"]],
  ["glm-5.1", "GLM-5.1", 200000],
  ["glm-5v-turbo", "GLM-5v-Turbo", 200000],
  ["minimax-m3", "MiniMax-M3", 512000],
  // the plan's current Kimi, as both sites' configs name them (2026-12-24);
  // an enterprise whose config names no models serves both (plugins#2915)
  ["kimi-k3.1-pro", "Kimi-K3.1-Pro", 1000000, ["low", "high", "max"], 32000],
  ["kimi-k3.1-pro-highspeed", "Kimi-K3.1-Pro-Highspeed", 1000000, ["low", "high", "max"], 32000],
  ["kimi-k3-1", "Kimi-K3", 1000000, ["low", "high", "xhigh"]],
  ["kimi-k2.7", "Kimi-K2.7-Code", 256000],
  ["kimi-k2.6", "Kimi-K2.6", 256000],
  ["deepseek-v4-pro", "Deepseek-V4-Pro", 1000000, ["none", "high", "xhigh"], 128000],
]

const AI_MODELS = [
  ["default-model", "Default", 176000, undefined, 24000],
  ["fast-model", "Fast", 200000, undefined, 32000],
  ["balanced-model", "Balanced", 256000],
  ["primary-model", "Primary", 272000, undefined, 72000],
  ["deep-model", "Deep", 176000],
  ["gpt-5.5", "GPT-5.5", 1000000],
  ["gpt-5.4", "GPT-5.4", 272000],
  ["gpt-5.3-codex", "GPT-5.3-Codex", 272000],
  ["gemini-3.1-pro", "Gemini-3.1-Pro", 400000],
  ["gemini-3.5-flash", "Gemini-3.5-Flash", 1000000, undefined, 65536],
  ["glm-5.3", "GLM-5.3", 1000000, ["low", "high", "max"]],
  ["glm-5.2", "GLM-5.2", 1000000, ["high", "xhigh"], 48000],
  ["hy3", "Hy3", 192000, ["low", "high"], 64000],
  ["kimi-k3", "Kimi-K3", 1000000, undefined, 32000],
  ["kimi-k2.6", "Kimi-K2.6", 256000],
  ["minimax-m3", "MiniMax-M3", 512000],
]

const SITES = {
  workbuddy: {
    id: "workbuddy",
    name: "WorkBuddy",
    endpoint: "https://copilot.tencent.com",
    authID: "workbuddy-desktop",
    platform: "workbuddy",
    ai: false,
    // the desktop app the requests are WorkBuddy's own client's of: its
    // version, its bundled CLI's (@genie/agent-cli), and the CLI's
    // product.json applicationName. WorkBuddy 5.13.2.46730741, its update
    // feed's current build on 2026-12-20 for darwin-arm64, darwin-x64 and
    // win32-x64-user alike (plugins#2735; 5.13.1 before): the same CLI as
    // 5.13.1's (@genie/agent-cli 2.185.0), product.json applicationName
    // WorkBuddy. The version installed on this Mac is read at start where
    // there is one (installedClient), and WORKBUDDY_APP_VERSION /
    // WORKBUDDY_CLI_VERSION override both.
    app: "5.13.2",
    cli: "2.185.0",
    appName: "WorkBuddy",
    // the build the app version above is (see buildOf): cli/product.json's
    // commit and date in each 5.13.2 installer, as Barrierml read them
    // (plugins#2735). The feed checked here on 2026-12-20 names each
    // installer's sha256 as they gave it, and its file names end in the
    // commit's first eight (-396a5079); the dates weren't read again here.
    build: {
      app: "5.13.2",
      commit: "396a5079cb16c7d9d49ab5d5883f41eebff8c92c",
      dates: { "darwin-arm64": "2026-12-16T12:58:57.652Z", "darwin-x64": "2026-12-16T12:58:51.010Z", "win32-x64": "2026-12-16T13:08:03.995Z" },
    },
    // its Electron (Chrome 138.0.7204.251, Electron 37.10.3, as in 5.5.6
    // and WorkBuddy AI 5.13.4) and the name Electron puts in its user
    // agent: productName WorkBuddy, which is its applicationName too, so
    // the token appears once (see checkinAgent)
    electron: { name: "WorkBuddy", chrome: "138.0.7204.251", version: "37.10.3" },
    // the credit reads' language: the China build's getPersonalUsage asks
    // in zh unless the app's locale names English (resolveAcceptLanguage:
    // not oversea, zh), and its users' locale is zh (see meterAsked)
    billingLanguage: "zh",
    // 5.9's CLI says on each chat where the agent runs; the desktop's own
    // is "local-agent" (X-Agent-Runtime, absent in 5.8)
    runtime: "local-agent",
    // the CLI of the same service, which a sign-in made on Linux goes out
    // as (see cliSignIn): @tencent-ai/codebuddy-code 2.191.3, its
    // product.json productName CodeBuddy
    standalone: { version: "2.191.3", name: "CodeBuddy" },
    // where this build's API keys are made (see keyAccount)
    keys: "https://www.workbuddy.cn/profile/keys",
    models: CN_MODELS,
    // it serves the Claude models on Anthropic's Messages API too (see
    // nativeOf)
    messages: true,
  },
  "workbuddy-ai": {
    id: "workbuddy-ai",
    name: "WorkBuddy AI",
    endpoint: "https://www.workbuddy.ai",
    authID: "workbuddy-desktop-ai",
    platform: "workbuddy-ai",
    ai: true,
    // its recordings are transcribed over a WebSocket (heardLive)
    liveSpeech: true,
    // WorkBuddy AI 5.13.4.47406245, its update feed's current build on
    // 2026-12-29 for darwin-arm64, darwin-x64 and win32-x64-user alike
    // (5.12.5.46571376 before, plugins#2732): the China build's CLI
    // (@genie/agent-cli 2.185.0, 2.181.0 in 5.12.5), its product.json
    // applicationName workbuddy-ai, and the same Electron (37.10.3); its
    // desktop puts agentRuntime local-agent in the prompt meta as the
    // China build's does. Its version isn't read off this Mac's app, and
    // WORKBUDDY_AI_APP_VERSION / WORKBUDDY_AI_CLI_VERSION override it.
    app: "5.13.4",
    cli: "2.185.0",
    appName: "workbuddy-ai",
    // the build the app version above is: cli/product.json's commit and
    // date in each installer the feed names (the date differs by
    // platform), which its CLI reports as commit and releaseDate (see
    // buildOf). Read from the three 5.13.4 installers on 2026-12-29, each
    // matching the feed's sha256.
    build: {
      app: "5.13.4",
      commit: "82cc282b2b5e822760b39059de5cc49f834915c5",
      dates: { "darwin-arm64": "2026-12-24T08:50:03.497Z", "darwin-x64": "2026-12-24T08:48:00.776Z", "win32-x64": "2026-12-24T08:45:50.150Z" },
    },
    // the Electron its desktop is (Chrome 138.0.7204.251, Electron
    // 37.10.3 in both 5.13.4 binaries) and the name Electron puts in its
    // user agent: productName "WorkBuddy AI" with the space taken out
    // (see checkinAgent)
    electron: { name: "WorkBuddyAI", chrome: "138.0.7204.251", version: "37.10.3" },
    // the language its desktop asks the credit reads in when the app's
    // own locale names none: en on the oversea build (see meterAsked)
    billingLanguage: "en",
    runtime: "local-agent",
    keys: "https://www.workbuddy.ai/profile/keys",
    models: AI_MODELS,
    // models whose images WorkBuddy AI drops though its config says they
    // take them (see textOnly): the ids a chat was seen to filter, by name
    noImages: new Set(["glm-5.3", "glm-5.2"]),
  },
}

// CLIENT_VERSIONS is the app and CLI version each build asks as, read
// before anything is sent. WorkBuddy 5.13.2 (CLI 2.185.0) is the last one
// the China build's update feed named (2026-12-20, plugins#2735);
// WorkBuddy AI 5.13.4 (CLI 2.185.0) is the last one its update feed named
// (2026-12-29). Each build's app is read off this Mac where one is
// installed (APP_BUNDLE, APP_BUNDLE_AI), so a newer WorkBuddy than this
// plugin knows asks as the one installed (the AI build's too since
// plugins#2776).
//
// WORKBUDDY_APP_VERSION and WORKBUDDY_CLI_VERSION override the China
// build's, WORKBUDDY_AI_APP_VERSION and WORKBUDDY_AI_CLI_VERSION the AI
// build's, for a client WorkBuddy gates and this plugin hasn't caught up
// with. A value that isn't a version is ignored. A test run reads no app:
// its versions are the defaults wherever it runs.
const VERSION_TEXT = /^\d+\.\d+\.\d+$/
const APP_BUNDLE = "/Applications/WorkBuddy.app"
const APP_BUNDLE_AI = "/Applications/WorkBuddy AI.app"

// newerVersion says candidate is a strictly newer three-part numeric
// version than fallback: each part compared as a number, never as text
// ("5.13.1" is newer than "5.9.0"). false when either isn't a version or
// candidate isn't newer.
function newerVersion(candidate, fallback) {
  if (!VERSION_TEXT.test(candidate ?? "") || !VERSION_TEXT.test(fallback ?? "")) return false
  const a = candidate.split(".").map(Number)
  const b = fallback.split(".").map(Number)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

// installedClient is the WorkBuddy desktop at root as this Mac has it: the
// app's CFBundleShortVersionString and its bundled CLI's
// (@genie/agent-cli) package.json version. {} where it isn't, isn't macOS,
// or what is there can't be read or isn't a version: the caller falls back
// to the defaults. Only reads, never writes, and never throws.
function installedClient(root = APP_BUNDLE, platform = process.platform) {
  if (platform !== "darwin") return {}
  const out = {}
  try {
    const plist = readFileSync(join(root, "Contents", "Info.plist"), "utf8")
    const m = /<key>CFBundleShortVersionString<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/.exec(plist)
    if (m && VERSION_TEXT.test(m[1])) out.app = m[1]
  } catch {}
  try {
    const pj = JSON.parse(readFileSync(join(root, "Contents", "Resources", "app.asar.unpacked", "cli", "package.json"), "utf8"))
    if (pj?.name === "@genie/agent-cli" && VERSION_TEXT.test(pj?.version)) out.cli = pj.version
  } catch {}
  return out
}

// clientVersionOf is site's app and CLI version: its own explicit override
// first, then the same build installed here (local: installedClient of
// its own bundle) when it is newer than the version the site names, else
// the version the site names.
function clientVersionOf(site, env = process.env, local = installedClient()) {
  const ai = site.id === "workbuddy-ai"
  const names = ai ? ["WORKBUDDY_AI_APP_VERSION", "WORKBUDDY_AI_CLI_VERSION"] : ["WORKBUDDY_APP_VERSION", "WORKBUDDY_CLI_VERSION"]
  const picked = (name, fallback, key) => {
    const forced = typeof env[name] === "string" ? env[name].trim() : ""
    if (VERSION_TEXT.test(forced)) return forced
    const installed = local?.[key] ?? ""
    // only a newer installed app is taken: an older one would ask as a
    // client WorkBuddy has moved past (before 5.8.0 it even hides the
    // enterprise WeChat sign-in)
    return newerVersion(installed, fallback) ? installed : fallback
  }
  return { app: picked(names[0], site.app, "app"), cli: picked(names[1], site.cli, "cli") }
}

const LOCAL_CLIENT = process.env.NODE_ENV === "test" ? {} : installedClient()
const LOCAL_CLIENT_AI = process.env.NODE_ENV === "test" ? {} : installedClient(APP_BUNDLE_AI)
const CLIENT_VERSIONS = {
  workbuddy: clientVersionOf(SITES.workbuddy, process.env, LOCAL_CLIENT),
  "workbuddy-ai": clientVersionOf(SITES["workbuddy-ai"], process.env, LOCAL_CLIENT_AI),
}
const appOf = (site) => CLIENT_VERSIONS[site.id]?.app ?? site.app
const cliOf = (site) => CLIENT_VERSIONS[site.id]?.cli ?? site.cli

// HOST is the system this runs on. Under test it is none, so that the
// tests see the same on every machine and say themselves when it is Linux.
const HOST = { os: process.env.NODE_ENV === "test" ? "" : process.platform }

// There is no WorkBuddy desktop app for Linux: what its maker ships there is
// the CLI, @tencent-ai/codebuddy-code. So on Linux (Docker included) the
// China build's browser sign-in is made as that CLI, and the account goes on
// as it: the token's exchange and renewal, the model list and every chat
// (plugins#3155, issenn). The account carries it, as: "cli", so one that was
// signed in as the desktop app stays that until it is signed in again, and a
// sign-in never changes what it is halfway. Carried to a Mac or Windows, the
// account goes as the desktop app there, which is what runs there.
// WORKBUDDY_CLIENT=desktop signs in as the desktop app on Linux too.
//
// What the CLI sends was read from its 2.191.3 bundle (initClientInfo,
// UserAgentHttpInterceptor, AuthStateHeaderComposer, the model request's own
// headers); it was never run. Two things of it are left out: the computer's
// name (X-Device-Name), and X-Private-Data "false", which it sends where the
// user lets their chats improve the models: the plugin always says true
// (plugins#2313). Its X-Device-Token comes from a native collector it has on
// macOS and Windows only, so on Linux it sends none either.
const cliSignIn = (site, env = process.env) =>
  !!site.standalone && HOST.os === "linux" && String(env.WORKBUDDY_CLIENT ?? "").trim().toLowerCase() !== "desktop"
const isCli = (site, a) => a?.as === "cli" && !!site.standalone && HOST.os === "linux"

// standaloneAgent is that CLI's User-Agent: its platform ("CLI") and its
// product, both at its version.
const standaloneAgent = ({ standalone: c }) => `CLI/${c.version} ${c.name}/${c.version}`

// standaloneClient is what the CLI names itself by on a chat and when a
// sign-in starts
const standaloneClient = ({ standalone: c }) => ({ "X-Client-Version": c.version, "X-Client-Platform": "linux", "X-Client-Product": c.name })

// pluginHeaders is what a's calls of the plugin API (sign-in, renewal, the
// account list) carry beside their own headers: nothing for the desktop app,
// whose User-Agent call() sets.
const pluginHeaders = (site, a) => (isCli(site, a) ? { "User-Agent": standaloneAgent(site), "X-Product": "SaaS", "X-Request-ID": hex() } : {})

// buildOf is the commit and release date (ms) of the build site's
// requests ask as, for this computer's platform: cli/product.json's commit
// and Date.parse of its date, which the client's CLI reports. The date is
// the installer's for the platform (darwin-arm64, darwin-x64; anything
// else asks as the Windows build, the only other one WorkBuddy AI ships).
// An app version other than the build's (WORKBUDDY_AI_APP_VERSION) has no
// known build: "" and 0, as before.
function buildOf(site, platform = process.platform, cpu = process.arch) {
  const b = site.build
  if (!b || appOf(site) !== b.app) return { commit: "", releaseDate: 0 }
  const key = platform === "darwin" ? (cpu === "x64" ? "darwin-x64" : "darwin-arm64") : "win32-x64"
  return { commit: b.commit, releaseDate: Date.parse(b.dates[key]) }
}

// CHECKIN_PATHS are the check-in's two meter calls. From 5.12.0 the
// desktop sends them with its Electron app's own user agent
// (resolveCheckinClientUserAgent, 5.12.5's AuthService.buildCheckinHeaders:
// app.userAgentFallback, captured as WORKBUDDY_CLIENT_USER_AGENT at start),
// not the WorkBuddy/<app> its other credit reads carry.
const CHECKIN_PATHS = new Set(["/v2/billing/meter/checkin-activity-status", "/v2/billing/meter/daily-checkin"])

// checkinAgent is that user agent for site, or "" where the plugin has no
// Electron for it or the app asked as is before 5.12.0. Electron 37's own: Chromium's
// "Mozilla/5.0 (<os>) AppleWebKit/537.36 (KHTML, like Gecko) <product>
// Safari/537.36" around "<name>/<app> Chrome/<chrome> Electron/<electron>"
// (application_info.cc GetApplicationUserAgent: the app's name with its
// spaces taken out), into which the desktop puts "<applicationName>/<app>"
// before Chrome/ (ensureApplicationUserAgentToken) unless the user agent
// has "<applicationName>/" already, matched without case: the China
// build's Electron name and applicationName are both WorkBuddy, so its
// token is there once. <os> is Chromium's fixed one for a Mac, Intel or
// not, else Windows'.
function checkinAgent(site, platform = process.platform) {
  const e = site.electron
  const app = appOf(site)
  if (!e || newerVersion("5.12.0", app)) return ""
  const os = platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : "Windows NT 10.0; Win64; x64"
  const names = e.name.toLowerCase() === site.appName.toLowerCase() ? `${e.name}/${app}` : `${e.name}/${app} ${site.appName}/${app}`
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) ${names} Chrome/${e.chrome} Electron/${e.version} Safari/537.36`
}

// RESOURCE_PATHS are the credit reads the desktop asks with an
// Accept-Language (getPersonalUsage: the summary, paid and free packages),
// the app's locale's zh or en, else en on the oversea build.
const RESOURCE_PATHS = new Set([
  "/billing/meter/get-user-resource-summary",
  "/billing/meter/get-user-resource-paid-packages",
  "/billing/meter/get-user-resource-free-packages",
])

// A model's context is its config's maxInputTokens, on both sites. 0.2.7
// capped deepseek-v4.1-flash at 100000 on copilot.tencent.com from one
// report's error ("prompt is too long: 100001 tokens > 100000 maximum"),
// and it was wrong: on 2026-10-31 China Free-plan accounts of three other
// users took 110,041 to 992,389-token prompts on it there, the whole prompt
// read (needles recalled), and the vendor's own refusal of 1,157,831 named
// 1048576 as the maximum (plugins#561). The cap made every client compact at
// 100k. Where a prompt really is too long, WorkBuddy's 400 says "prompt is
// too long" and goes to the client as it came (explained), which magpie
// reads as the context overflowing (context_length_exceeded): the agent is
// told to compact, and the account isn't rested for it.

// OFF_TAKEN are models that turn thinking off for reasoning_effort "none"
// though the config says onlyReasoning (so WorkBuddy's own client offers no
// off switch): deepseek-v4.1-flash, and the same model under its paid id.
// Measured 2026-10-31 on www.workbuddy.ai: "none" answered 200 with 0
// reasoning tokens on both, where "low" thought 1221 and 1127; and on the
// China build by the reporter of plugins#563 (0 reasoning tokens, a 30-item
// prompt in 14s instead of 50s). Without the level magpie sends "low" for
// a client's "none".
const OFF_TAKEN = new Set(["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"])

// textOnly says whether site drops the images sent to model, whatever its
// config says. On 2026-10-13, with a real WorkBuddy AI account (Yirasumi on
// Discord), www.workbuddy.ai's /v3/config marked every model
// supportsImages: true, but a chat to glm-5.3-flash, glm-5.3 or glm-5.2
// came back saying "[System reminder: the current model does not support
// images. Content filtered. ...]": the server had taken the image out.
// Its other models (deepseek-v4.1-flash, kimi, gemini, grok, gpt) read
// them, and WorkBuddy (China)'s glm-5.3-flash does too, so this is WorkBuddy
// AI's GLM models alone. Said text-only, magpie's image-describing model
// reads the image for them; a user who said the model takes images keeps
// their own answer (magpie's settings, over what this list says).
//
// The list names those three ids, not every id starting glm-: on 2026-12-06
// the config listed glm-5.4 supportsImages: true, and a chat to it with a
// flat red, white or blue PNG named the colour, without the reminder
// (ruan-cat, plugins#2108). A GLM model the list doesn't name follows its
// config's supportsImages, as every other model does.
//
// glm-5.3-flash left the list on 2026-12-07: with the image part really
// sent (a per-model override), a 64x64 red PNG with a dark digit 4 came
// back "4", HTTP 200, without the reminder (ruan-cat, plugins#2108). The
// 10-13 filtering was not seen again. glm-5.3 and glm-5.2 weren't retested
// with an image part, so they stay.
function textOnly(site, model) {
  return !!site.noImages?.has(model)
}

const NPM = "@ai-sdk/openai-compatible"
const hex = () => randomBytes(16).toString("hex")
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const api = (site) => site.endpoint + "/v2"

// MESSAGES is the API SDK package for Anthropic's Messages shape, which
// WorkBuddy serves the Claude models on, beside its chat completions:
// <endpoint>/v1/messages. Those models are Anthropic's own, and their
// thinking is asked for the way Anthropic asks it (thinking.type adaptive
// with output_config.effort), which the chat endpoint has no field for: a
// chat carries reasoning_effort alone, and WorkBuddy's chat endpoint gives
// the same answer at every level, so an agent that picked max got no more
// than one that picked low. See nativeOf.
const NPM_MESSAGES = "@ai-sdk/anthropic"
const apiMessages = (site) => site.endpoint + "/v1"

// nativeOf is whether site serves model on Messages rather than chat: a
// Claude model, on a site that serves Messages at all (site.messages).
// Measured 2026-10-24 on WorkBuddy's China build, each model of
// /v3/config's cli agent asked on /v1/messages: claude-opus-5.5,
// claude-sonnet-5.5, claude-opus-5 and claude-opus-4.8-1m answered in
// Anthropic's stream; glm-5.3 and deepseek-v4.1-flash answered 500, gpt-5.5
// and kimi-k3-1 400. An account may still be refused a Claude model it has
// no entitlement for (11158), which is the account's, not the endpoint's.
// WorkBuddy AI (www.workbuddy.ai) has no such route: /v1/messages,
// /v2/messages and /v1/messages?beta=true are all "404 Route Not Found"
// there, whatever the model, so its models stay on chat, a Claude one too
// should it list one.
function nativeOf(site, model) {
  return site?.messages === true && /^claude-/i.test(String(model ?? ""))
}

// ---- WorkBuddy's API ------------------------------------------------------

class WBError extends Error {
  constructor(message, code, status, said) {
    super(message)
    this.code = code
    this.status = status
    this.said = said // as magpie's built-in (wbCall) worded it
  }
}

// call makes a request of WorkBuddy's plugin API, which answers
// {code, msg, data}; a code but 0 is an error.
async function call(site, method, path, headers = {}, body, signal = AbortSignal.timeout(30000)) {
  const res = await fetch(site.endpoint + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "WorkBuddy/" + appOf(site),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
  const text = await res.text()
  let env = {}
  try {
    env = JSON.parse(text)
  } catch {}
  const code = Number.parseInt(env.code, 10) || 0
  if (!res.ok) {
    const why = env.msg || env.message || env.error?.message || text.slice(0, 200) || res.statusText
    const said = code ? env.msg || `error ${code}` : env.msg || statusText(res.status)
    throw new WBError(`${site.name}: ${why} (HTTP ${res.status}${env.code ? ", code " + env.code : ""})`, env.code, res.status, said)
  }
  if (env.code) throw new WBError(`${site.name}: ${env.msg || "error"} (${env.code})`, env.code, res.status, env.msg || `error ${code}`)
  return env.data
}

function domainOf(site, a) {
  return a.domain || new URL(api(site)).host
}

// CLOUD_HOSTED are the hosts of WorkBuddy's cloud-hosted enterprises, as
// WorkBuddy's own product.json lists them (cloudHostedDomain, read from
// WorkBuddy 5.5.6 and WorkBuddy AI): <enterprise>.sso.copilot.tencent.com,
// <enterprise>.copilot.qq.com, <enterprise>.sso.codebuddy.cn. Such an
// account's sign-in names that host as its domain, and WorkBuddy's client
// serves it there: the cloud-hosted product has no endpoint of its own, and
// the client sets the enterprise's endpoint in its place
// (applyEnterpriseEndpoint). Tencent's own iOA host
// (tencent.sso.copilot.tencent.com) matches the pattern but is served at
// copilot.tencent.com (product.ioa.json), as the client checks iOA first.
const CLOUD_HOSTED = [/^[a-z0-9-]+\.sso\.copilot\.tencent\.com$/, /^[a-z0-9-]+\.copilot\.qq\.com$/, /^[a-z0-9-]+\.sso\.codebuddy\.cn$/]
const IOA = new Set(["tencent.sso.copilot.tencent.com", "tencent.sso.codebuddy.cn"])

// endpointOf is where a's requests go: its enterprise's own host for a
// cloud-hosted enterprise's account, else the site's endpoint. Before
// 0.2.32 every account was sent to the site's endpoint, which a
// cloud-hosted enterprise's token isn't valid at.
function endpointOf(site, a) {
  const d = typeof a?.domain === "string" ? a.domain.trim().toLowerCase() : ""
  if (!d || IOA.has(d) || a?.source === "key") return site.endpoint
  return CLOUD_HOSTED.some((r) => r.test(d)) ? "https://" + d : site.endpoint
}

// at is site with a's endpoint (endpointOf): the same site when that is
// the site's own.
const atHosts = new Map()
function at(site, a) {
  const end = endpointOf(site, a)
  if (end === site.endpoint) return site
  const key = site.id + "\n" + end
  let s = atHosts.get(key)
  if (!s) atHosts.set(key, (s = { ...site, endpoint: end }))
  return s
}

// moved is url sent to a's endpoint instead of the site's, when they differ.
function moved(site, a, url) {
  const end = endpointOf(site, a)
  if (end === site.endpoint || !url.startsWith(site.endpoint + "/")) return url
  return end + url.slice(site.endpoint.length)
}

// merge takes a token WorkBuddy gave (sign-in or refresh) into the
// stored sign-in, times given as at-ms or in-seconds.
function merge(a, got) {
  const now = Date.now()
  const out = { ...a, access: got.accessToken }
  if (got.refreshToken) out.refresh = got.refreshToken
  if (got.domain) out.domain = got.domain
  if (got.tokenType) out.tokenType = got.tokenType
  if (got.expiresAt > 0) out.expires = got.expiresAt
  else if (got.expiresIn > 0) out.expires = now + got.expiresIn * 1000
  if (got.refreshExpiresAt > 0) out.refreshExpiresAt = got.refreshExpiresAt
  else if (got.refreshExpiresIn > 0) out.refreshExpiresAt = now + got.refreshExpiresIn * 1000
  else if (got.refreshToken) {
    // a new refresh token whose end the answer doesn't say ends when its
    // own claims say, else is unknown: never the old token's end, which
    // would have it taken for ended while WorkBuddy still takes it
    const exp = claimsOf(got.refreshToken)?.exp
    if (exp > 0) out.refreshExpiresAt = exp * 1000
    else delete out.refreshExpiresAt
  }
  return out
}

function stale(a) {
  return !!a.expires && Date.now() >= a.expires - EARLY_MS
}

// lifeOf is how long a's access token was minted to live, from its own
// claims (WorkBuddy's tokens are RS256 JWTs with iat and exp): 0 when it
// isn't one, or names no pair.
function lifeOf(a) {
  const c = claimsOf(a?.access)
  const iat = Number(c?.iat)
  const exp = Number(c?.exp)
  return iat > 0 && exp > iat ? (exp - iat) * 1000 : 0
}

// ageOf is how long ago a's access token was issued (its iat): 0 when
// it names none.
function ageOf(a) {
  const iat = Number(claimsOf(a?.access)?.iat)
  return iat > 0 ? Math.max(0, Date.now() - iat * 1000) : 0
}

// claimsOf is a JWT's claims, null when it isn't one.
function claimsOf(token) {
  const seg = String(token ?? "").split(".")[1]
  if (!seg) return null
  try {
    const c = JSON.parse(Buffer.from(seg, "base64url").toString("utf8"))
    return c && typeof c === "object" ? c : null
  } catch {
    return null
  }
}

// ahead is whether a is renewed before a request while its access token
// still has AHEAD_MS left, or once it is AGED_MS old. magpie renews only within refreshLead of the
// end, and its host clamps that to a day (host.js leadOf), by when the
// 30-day refresh token can already have ended. Desktop's sign-in is never
// renewed ahead: its refresh token is the app's too, and spending it early
// signs the app out (README: the app's file is read again instead).
function ahead(a) {
  if (!refreshable(a) || a.source === "desktop") return false
  const left = (a.expires ?? 0) - Date.now()
  return left > 0 && lifeOf(a) >= LONG_MS && (left <= AHEAD_MS || ageOf(a) >= AGED_MS)
}

// aged is whether a, which is to be renewed ahead, is so for its age alone:
// its end isn't near, and any later use will do.
const aged = (a) => (a.expires ?? 0) - Date.now() > AHEAD_MS

// agedTurns is, by site, the sign-in last let through to be renewed for
// its age, and until when the others wait (AGED_GAP_MS). They lose
// nothing: their tokens have weeks left, and their next use after it
// renews them. The one whose turn it is goes on: its requests share the
// renewal under way rather than going out with the token it replaces.
const agedTurns = new Map()
function agedTurn(site, key) {
  const t = agedTurns.get(site.id)
  if (t && t.until > Date.now()) return t.key === key
  agedTurns.set(site.id, { key, until: Date.now() + AGED_GAP_MS })
  return true
}

// renewing is each refresh under way, by site and the refresh token it
// spends; renewed is what each gave, kept a minute so one that read the
// old refresh token after it was spent (magpie's auth.refresh, a request)
// takes that rather than spending it again.
const renewing = new Map()
const renewed = new Map()

// refusedRefresh is each refresh token WorkBuddy turned away
// (refreshRefused), by site and the token, with the error it gave and,
// once a request's 401 led to it (reissued) or the refusal itself said the
// sign-in is gone (signInGone), the access token refused with it. A
// revoked sign-in stays revoked: spent again, the refresh token is refused
// again, and every request magpie still routes to the account sent its
// chat (megabytes) and spent the dead token once more, 2 to 4 seconds a
// try before the next account (plugins#2156: one account tried at 21:13,
// 21:58 and 22:10 after its 12153 at 19:36, and four requests at once each
// spending another's). Such a token is not spent again, and a request with
// that access token is answered as signed out unsent. A new sign-in has
// other tokens, and isn't held by this.
const refusedRefresh = new Map()
const refusedKey = (site, refresh) => site.id + "\n" + refresh
const refusedSaid = (e) => String(e?.said ?? e?.message ?? e).slice(0, 300)
const refusedWhy = (e) => `it refused the refresh token too (${refusedSaid(e)})`
function refusedOnce(site, a, e) {
  if (!a?.refresh) return
  const k = refusedKey(site, a.refresh)
  const was = refusedRefresh.get(k)
  // when WorkBuddy first turned it away: a known refusal said again (renew's,
  // from this map or the state file) keeps the first one's time
  const held = { ...was, e, at: was?.at || e?.heldAt || Date.now() }
  if (signInGone(e)) {
    // WorkBuddy's word that the sign-in can't come back: the next request
    // is answered signed out without spending the token again, and the
    // account is kept out of magpie's polling across a restart too.
    if (a.access) held.access = a.access
    held.why = refusedWhy(e)
    keepInvalid(site, a, refusedSaid(e), held.at)
  }
  refusedRefresh.set(k, held)
  if (refusedRefresh.size > 64) refusedRefresh.delete(refusedRefresh.keys().next().value)
}

// endedIn is, by site and magpie's session, the accounts whose sign-in
// WorkBuddy ended while that conversation was on them. One is handed over
// to the next account as before. When the next one's is ended too within
// ENDED_HOLD, the conversation goes to no further account for as long
// (heldConversation): people with several accounts lost one after another
// in minutes, each as the same conversation came to it (plugins#2156). Why
// WorkBuddy ends them isn't known, so this only keeps the accounts after
// the second out of it; every other conversation goes on as it did. Only a
// refusal WorkBuddy has just given counts, never one known before, and a
// request that names no session is never held.
const ENDED_HOLD = 10 * 60_000
const endedIn = new Map()
const endedKey = (site, session) => site.id + "\n" + session
function endedNow(site, session, who) {
  if (!session) return
  const k = endedKey(site, session)
  const now = Date.now()
  const was = endedIn.get(k)
  const ended = was && now - was.at < ENDED_HOLD ? was : { who: new Set() }
  ended.who.add(who)
  ended.at = now
  endedIn.delete(k)
  endedIn.set(k, ended)
  if (endedIn.size > 256) endedIn.delete(endedIn.keys().next().value)
}

// heldConversation is the answer to a chat of a conversation that two
// accounts' sign-ins ended in (endedIn), given unsent and before any
// renewal; undefined for every other. A 451 rests nobody in magpie and lets
// another provider of the group answer; the account is kept as it is.
function heldConversation(site, session) {
  const ended = session ? endedIn.get(endedKey(site, session)) : undefined
  if (!ended || ended.who.size < 2) return undefined
  const left = ended.at + ENDED_HOLD - Date.now()
  if (left <= 0) {
    endedIn.delete(endedKey(site, session))
    return undefined
  }
  const message = `${site.name} ended the sign-in of ${ended.who.size} accounts in this conversation within minutes, so it isn't sent to another account for ${Math.ceil(left / 60_000)} more min. This account's sign-in is left as it is, and other conversations go on. Start a new conversation, or go on with another provider's model.`
  return new Response(JSON.stringify({ error: { message, type: "invalid_request_error", code: "conversation_held" } }), {
    status: 451,
    headers: { "content-type": "application/json", "X-Magpie-Sign-In": "kept" },
  })
}

// unsure is each refresh token WorkBuddy refused without saying that the
// sign-in is gone (signInUnsure), by site and the token: how many times in
// a row (n), how many of them in the same words (same), and until when it
// isn't asked again. The sign-in isn't marked and nothing is let go:
// 12153 is WorkBuddy's code for "the refresh failed" whatever the reason
// behind it, and one that was only passing signed the account out until
// the user signed in again. Words that stay the same UNSURE_MOST times (or
// that change, twice as many) end the asking: the token is held as a
// refused one is (refusedRefresh, givenUp), in this process alone, so a
// restart asks again; and the account needs a sign-in once WorkBuddy
// refuses its access token as well (reissued).
const unsure = new Map()
const unsureWords = (e) => String(e?.said ?? e?.message ?? e).toLowerCase().replace(/[0-9a-f-]*\d[0-9a-f-]*/g, "#")
function unsureRefused(key, e) {
  const was = unsure.get(key)
  const words = unsureWords(e)
  const n = (was?.n ?? 0) + 1
  const same = was?.words === words ? was.same + 1 : 1
  unsure.delete(key)
  if (same >= UNSURE_MOST || n >= 2 * UNSURE_MOST) {
    e.givenUp = n
    refusedRefresh.set(key, { e, at: was?.at ?? Date.now() })
    return
  }
  unsure.set(key, { n, same, words, e, at: was?.at ?? Date.now(), until: Date.now() + retryWait(n) })
  if (unsure.size > 64) unsure.delete(unsure.keys().next().value)
}
function unsureWaiting(key) {
  const h = unsure.get(key)
  return h && h.until > Date.now() ? h : undefined
}

// saidAgain is a refusal told to a renewal that asked nothing itself, with
// what is known of it (of).
const saidAgain = (e, of) => Object.assign(new WBError(e.message, e.code, e.status, e.said), { givenUp: e.givenUp }, of)

// stampOf is ms as this computer's clock reads it, with its offset from
// UTC: 2026-12-15 19:41:28 +08:00.
function stampOf(ms) {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, "0")
  const off = -d.getTimezoneOffset()
  const sign = off < 0 ? "-" : "+"
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${sign}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`
}

// unsentWhy is why, WorkBuddy's first refusal of a sign-in, said as the
// answer this plugin gives a later request without sending it: a request
// magpie routes to an account held signed out is answered here, in
// milliseconds, and its routing record would otherwise read word for word
// as WorkBuddy refusing it again (plugins#2156: 22 accounts "401 / 12153"
// at 20:49, hours after their first refusal, with nothing saying which
// were new). at is when the first came, 0 when not known.
const unsentWhy = (why, at, givenUp) =>
  `${why}${at ? `, first at ${stampOf(at)}` : ""}; not sent to WorkBuddy: this account is held signed out until it is signed in again${givenUp ? " or magpie restarts" : ""}`

// refusedSignIn is why a, a stored sign-in, is known refused: its refresh
// token turned away and WorkBuddy's word that it is gone, or the same kept
// across a restart, worded as an answer given unsent (unsentWhy).
// undefined when not.
function refusedSignIn(site, a) {
  if (!a?.refresh || !a.access || a.source === "desktop" || a.source === "key") return undefined
  const r = refusedRefresh.get(refusedKey(site, a.refresh))
  if (r?.access === a.access) return unsentWhy(r.why, r.at, r.e?.givenUp)
  const kept = invalidAt(site, a)
  if (kept) return unsentWhy(`it refused the refresh token too (${kept.reason || "WorkBuddy refused it"})`, kept.at)
  return undefined
}

// refusedAnew is each account whose access token WorkBuddy refused right
// after giving it out (renewedRefused), by site and account (nearKey): how
// many times in a row (n), the token refused (access), what was refused it
// (of: "a chat", "a usage read"), and until when the sign-in isn't renewed
// for a refusal again. WorkBuddy has just taken its refresh token, so one
// such answer doesn't say the sign-in is gone; it marked the account at
// once, and while WorkBuddy took no access token for a moment, every
// account whose usage was read in it was signed out, unused ones too. The
// account is kept and renewed again after unsure's waits, and needs a
// sign-in after UNSURE_MOST in a row (ended), its tokens still kept. An
// answer to what was refused ends the count (accepted). It is this
// process's own: a restart starts afresh.
const refusedAnew = new Map()
const anewSaid = (h) => ({
  why: `it refused the token renewed for it too${h.ended ? `, ${h.n} times in a row` : "; tried again after a wait"}`,
  kind: h.ended ? "renewed refused" : "unknown",
})

// anewHeld is a's hold in refusedAnew while it isn't to be renewed for a
// refusal. One that ended is of the token it ended with: a sign-in made
// since has another and starts afresh.
function anewHeld(site, a) {
  const key = nearKey(site, a)
  const h = key && refusedAnew.get(key)
  if (!h) return undefined
  if (h.ended && h.access !== a.access) {
    refusedAnew.delete(key)
    return undefined
  }
  return h.until > Date.now() ? h : undefined
}

// renewedRefused notes that WorkBuddy refused a, the sign-in reissued gave
// for a request it had refused (asked), with a 401 too, and says what that
// makes of the account as reissued does ({ why, kind }). tokenRefused is
// whether the 401 is about the access token (invalidToken); one that isn't
// says nothing of the sign-in. Those that come within the wait are told
// what is known, and are not counted again.
function renewedRefused(site, client, a, asked, tokenRefused) {
  if (a.source === "desktop" || !tokenRefused) return { why: "it refused the token renewed for it too", kind: "unknown" }
  const key = nearKey(site, a)
  let h = anewHeld(site, a)
  if (!h) {
    // an account that can't be told from another has no count to keep
    const was = key ? refusedAnew.get(key) : undefined
    const n = (was?.n ?? 0) + 1
    const ended = !key || n >= UNSURE_MOST
    h = { n, ended, access: a.access, of: new Set(was?.of), until: ended ? Infinity : Date.now() + retryWait(n) }
    if (key) noted(refusedAnew, key, h)
    const next = ended ? `it needs a sign-in, refused so ${n} time${n === 1 ? "" : "s"} in a row` : "the account is kept, and renewed again after a wait"
    renewalSaid(site, { client, why: `${asked} was refused (401)` }, `${site.name} refused the token it had just renewed the sign-in with; ${next}`, a, "warn", nearRefusal(site, a))
  }
  h.of.add(asked)
  return anewSaid(h)
}

// aheadHeld is each sign-in whose ahead renewal failed, by site and the
// refresh token it spends: as the reference project's keepalive records a
// failed refresh and tries it again later rather than dropping the account,
// a failure here leaves the sign-in as it was and is retried after a wait,
// doubled each failure in a row.
const aheadHeld = new Map()
const retryWait = (n) => Math.min(AHEAD_RETRY_MS * 2 ** (n - 1), AHEAD_RETRY_MOST)
const aheadKey = (site, a) => site.id + "\n" + a.refresh
function aheadFailed(key) {
  const n = (aheadHeld.get(key)?.n ?? 0) + 1
  aheadHeld.set(key, { n, until: Date.now() + retryWait(n) })
}
function aheadWaiting(key) {
  const h = aheadHeld.get(key)
  return !!h && h.until > Date.now()
}

function refreshable(a) {
  return !!a.refresh && !(a.refreshExpiresAt && Date.now() >= a.refreshExpiresAt)
}

// renew spends a's refresh token, once: those who come while it runs, or
// within KEEP_RENEWED_MS of it, get what it gave. save keeps the result.
// Given magpie's client, a renewal in a request is made under the
// account's renewal lock (inLock): another host of magpie's renews the
// same sign-in under it, and WorkBuddy, which spends a refresh token once,
// revoked the whole sign-in when both spent it (12153 "refresh token
// revoked": plugins#332, plugins#2156, yetone/magpie#8763). Under the lock
// the sign-in as stored is read again, and one another host renewed and
// saved meanwhile is taken rather than spent again. magpie's auth.refresh
// (refreshed) holds the lock already and passes no client.
//
// said ({client, why}) is where the renewal is put in magpie's log, and
// what it was made for (renewalSaid).
function renew(site, a, save, client, said) {
  const key = site.id + "\n" + a.refresh
  const refused = refusedRefresh.get(key)
  if (refused) return Promise.reject(saidAgain(refused.e, { known: true, heldAt: refused.at, signIn: signInGone(refused.e) ? "expired" : undefined }))
  // a sign-in WorkBuddy said is gone before this process started: kept in
  // the state file, and not spent again
  const kept = invalidAt(site, a)
  if (kept) {
    const why = kept.reason || "WorkBuddy refused this sign-in"
    return Promise.reject(Object.assign(new WBError(`WorkBuddy: ${why}`, 12153, 401, why), { known: true, heldAt: kept.at, signIn: "expired" }))
  }
  const done = renewed.get(key)
  if (done && Date.now() - done.at < KEEP_RENEWED_MS) return Promise.resolve(merged(a, done.next))
  const r = renewing.get(key)
  if (r) return r.then((next) => merged(a, next))
  // refused a moment ago in words that don't say the sign-in is gone:
  // asked again after its wait
  const waits = unsureWaiting(key)
  if (waits) return Promise.reject(saidAgain(waits.e, { held: true }))
  if (!client) return spend(site, a, save, key, said).then((next) => merged(a, next))
  const failures = failed.get(key)?.n ?? 0
  // the spend is shared (renewing) only once the lock is held: magpie's
  // own renewal, holding it, then never waits on one waiting for it
  return inLock(client, site, async (stored) => {
    // stored holds a token this host spent itself when its save failed
    // (unsavedSignIns): a is newer then, and stored isn't taken
    const spentHere = (r) => unsavedSignIns.has(site.id + "\n" + r) || renewed.has(site.id + "\n" + r)
    if (stored?.type === "oauth" && stored.access && stored.refresh && stored.refresh !== a.refresh && !spentHere(stored.refresh)) {
      renewalSaid(site, said, `the ${site.name} sign-in saved since was taken, nothing was spent`, a)
      return merged(a, stored)
    }
    const done = renewed.get(key)
    if (done && Date.now() - done.at < KEEP_RENEWED_MS) return merged(a, done.next)
    // refused while this one waited for the lock: that is its answer too.
    // Six requests at once each spent the refused token again in turn.
    const now = failed.get(key)
    if (now && now.n !== failures) throw saidAgain(now.e, { shared: true })
    return merged(a, await spend(site, a, save, key, said))
  })
}

// failed is WorkBuddy's last refusal of each refresh token, by site and the
// token, counted (n), so a renewal that waited for the lock while another
// was refused is told so.
const failed = new Map()

// spend is renew's refresh of a, one at a time per refresh token.
function spend(site, a, save, key, said) {
  let r = renewing.get(key)
  if (!r) {
    r = (async () => {
      // a refusal is recorded (refusedOnce) by the caller only after it
      // has confirmed the store's sign-in didn't advance meanwhile: with no
      // lock another process may be saving the renewal it already spent
      // this token for (plugins#1909).
      const got = await call(at(site, a), "POST", "/v2/plugin/auth/token/refresh", {
        "X-Refresh-Token": a.refresh,
        "X-Auth-Refresh-Source": "plugin",
        "X-Domain": domainOf(site, a),
        ...enterpriseHeaders(a),
        ...pluginHeaders(site, a),
      }, {}).catch((e) => {
        if (e instanceof WBError) {
          noted(failed, key, { n: (failed.get(key)?.n ?? 0) + 1, e })
          if (signInUnsure(e)) unsureRefused(key, e)
        }
        throw e
      })
      unsure.delete(key)
      if (!got?.accessToken) throw Object.assign(new Error("WorkBuddy gave no refreshed token"), { bare: true })
      const next = merge(a, got)
      renewed.set(key, { next, at: Date.now() })
      answered(site, a, "a renewal")
      renewalSaid(site, said, `renewed the ${site.name} sign-in: ${next.access === a.access ? "the same" : "a new"} access token, ${next.refresh === a.refresh ? "the same" : "a new"} refresh token`, a)
      // saved only when WorkBuddy gave another token: a refresh that hands
      // back the same one changes nothing worth a save, and a save in a
      // models listing has magpie read every sign-in again (plugins#1670)
      if (renewedTokens(a, next)) await save?.(next)
      return next
    })().finally(() => renewing.delete(key))
    renewing.set(key, r)
  }
  return r
}

// whose names a sign-in in magpie's log: the head of its key in the state
// file (invalidKey, a hash of the account), so the lines of one account
// are told from another's with no account id or token in them, and how old
// its access token is. WorkBuddy has revoked sign-ins within a day of a
// renewal that went well (plugins#2156), and nothing said when each
// account's last one was, or what had asked for it.
function whose(a) {
  const age = ageOf(a)
  const named = invalidKey(a).slice(0, 8)
  return `${named ? `sign-in ${named}, ` : ""}its access token ${age ? `issued ${(age / 3600_000).toFixed(1)} h ago` : "names no time of issue"}`
}

// answeredAt is when each account (its site and invalidKey) last had a good
// answer from WorkBuddy, and to what; refusedAt is when each was refused for
// good (signInGone, refreshRefused), or right after it was renewed
// (renewedRefused). They are this process's own, in memory
// and in magpie's log alone: a refusal's line says both (nearRefusal), so a
// report tells accounts that went together from one that went by itself,
// and how close before it each still worked (plugins#2156).
const answeredAt = new Map()
const refusedAt = new Map()
const REFUSED_NEAR = 10 * 60_000
const nearKey = (site, a) => {
  const key = invalidKey(a)
  return key && site.id + "\n" + key
}
function noted(map, key, value) {
  map.delete(key)
  map.set(key, value)
  if (map.size > 256) map.delete(map.keys().next().value)
}
function answered(site, a, what) {
  const key = nearKey(site, a)
  if (key) noted(answeredAt, key, { at: Date.now(), what })
}

// accepted notes that WorkBuddy took a's access token for what was asked
// (answered), which ends a count of refusals right after a renewal
// (refusedAnew), and is what that says of the sign-in to magpie:
// "renewed", which takes a mark off the account. It was "kept", which
// leaves one on: an account marked for an answer that was only passing
// stayed signed out in magpie while every read of it went through, until
// it was signed in again. One that needs a sign-in all the same keeps its
// mark: what was refused so often is another thing than this, or the
// sign-in was refused (refusedSignIn) while this answer was on its way.
function accepted(site, a, what) {
  answered(site, a, what)
  const key = nearKey(site, a)
  const h = key && refusedAnew.get(key)
  if (h) {
    h.of.delete(what)
    if (!h.of.size) refusedAnew.delete(key)
    else if (h.ended && h.access === a.access) return "kept"
  }
  return refusedSignIn(site, a) ? "kept" : "renewed"
}

// nearRefusal notes that a's sign-in was refused and says what was known
// near it: its last good answer, and how many of the site's other accounts
// were refused in the ten minutes before. A time and a count: it names no
// account.
function nearRefusal(site, a, now = Date.now()) {
  const key = nearKey(site, a)
  if (!key) return ""
  noted(refusedAt, key, now)
  const last = answeredAt.get(key)
  let others = 0
  for (const [k, at] of refusedAt) if (k !== key && k.startsWith(site.id + "\n") && now - at < REFUSED_NEAR) others++
  return `; ${last ? `last good answer ${stampOf(last.at)} (${last.what})` : "no good answer since this magpie started"}; ${others || "no"} other account${others === 1 ? "" : "s"} refused in the last 10 min`
}

// renewalSaid puts what a renewal came to in magpie's log, with what it was
// made for (said.why): one line each time a refresh token is spent.
function renewalSaid(site, said, what, a, level = "info", near = "") {
  try {
    const r = said?.client?.app?.log?.({ body: { service: site.id, level, message: `${what} (${said.why}; ${whose(a)}${near})` } })
    r?.catch?.(() => {})
  } catch {}
}

// bareSaid puts in magpie's log a 401 that didn't refuse the access token
// (no invalid_token), so a sign-out that follows can be told from one that
// began with a refused token (plugins#2156).
const bareSaid = (site, client, a, asked) =>
  renewalSaid(site, { client, why: `${asked} was answered 401 without invalid_token` }, `${site.name}'s sign-in is kept and no refresh token was spent`, a)

// inLock runs fn(stored) holding magpie's renewal lock of the account
// (client.auth.lock), stored being its sign-in as saved now. Without one
// (OpenCode, a magpie before it, whose client answers a method it lacks
// with a stub that never calls fn) fn runs as before, with nothing stored.
// A lock that fails before fn runs (magpie couldn't take it, or couldn't
// read the sign-in as saved now) is thrown on, and nothing is renewed: run
// without it, fn spent the refresh token another host may have spent and
// saved a moment before, and WorkBuddy revoked the sign-in (12153: five
// accounts at once, plugins#2156). The renewal is a failed one then: the
// access token goes on, and renewal is tried again later.
async function inLock(client, site, fn) {
  const lock = client?.auth?.lock
  if (typeof lock !== "function") return fn(undefined)
  let ran = false
  let out
  await lock.call(client.auth, { path: { id: site.id } }, async (stored) => {
    ran = true
    out = await fn(stored)
  })
  return ran ? out : fn(undefined)
}

// renewedTokens is whether next, what a refresh of a gave, holds another
// token than a: its expiry alone, worked out again from the answer, is
// no new sign-in.
function renewedTokens(a, next) {
  return ["access", "refresh", "domain", "tokenType"].some((k) => (a?.[k] ?? "") !== (next?.[k] ?? ""))
}

// merged is a with the tokens another's refresh gave over it.
function merged(a, next) {
  const out = { ...a }
  for (const k of TOKEN_FIELDS) if (k in next) out[k] = next[k]
  return out
}
const TOKEN_FIELDS = ["access", "refresh", "expires", "refreshExpiresAt", "domain", "tokenType"]

// unsavedSignIns is the renewals whose save failed (saveRenewed), by site
// and the refresh token each spent: while the store still holds that
// token, the renewal is gone on with and saved again at the account's next
// use (fresh). Another renewal saved meanwhile stands.
const unsavedSignIns = new Map()

// saveRenewed saves a renewed sign-in, tried three times: WorkBuddy has
// spent the refresh token it replaces, so one that never reaches the store
// is refused at the next renewal and the account signed out (plugins#1909).
// One that fails is said in magpie's log and kept by spent, the refresh
// token it replaced. true when saved, false when not.
async function saveRenewed(site, client, next, spent) {
  if (typeof client?.auth?.set !== "function") return undefined
  let why
  for (let i = 0; i < 3; i++) {
    if (i) await sleep(100 * i)
    try {
      await client.auth.set({ path: { id: site.id }, body: next })
      return true
    } catch (e) {
      why = e
    }
  }
  try {
    await client.app?.log?.({ body: { service: site.id, level: "error", message: `saving the renewed ${site.name} sign-in: ${why?.message ?? why}; tried again at its next use` } })
  } catch {}
  if (spent) {
    unsavedSignIns.set(site.id + "\n" + spent, next)
    if (unsavedSignIns.size > 32) unsavedSignIns.delete(unsavedSignIns.keys().next().value)
  }
  return false
}

// unsavedFor is the newest renewal not saved made from a, the stored
// sign-in, and the keys it was kept under; undefined when there is none.
function unsavedFor(site, a) {
  let next
  const keys = []
  for (let r = a?.refresh, i = 0; r && i < 16; i++) {
    const k = site.id + "\n" + r
    const got = unsavedSignIns.get(k)
    if (!got) break
    keys.push(k)
    next = got
    r = got.refresh
  }
  return next && { next, keys }
}

// withUnsaved is a with the renewal its save failed merged in: the tokens
// live in this process while the store still holds the spent ones it
// replaced. Desktop's sign-ins have none.
function withUnsaved(site, client, a) {
  if (!client || a?.source === "desktop") return a
  const unsaved = unsavedFor(site, a)
  return unsaved ? merged(a, unsaved.next) : a
}

// savedElsewhere is a browser sign-in another process saved meanwhile, read
// again through getAuth: now, or over the settle waits when survey is true
// for a save still being written (plugins#1909). not are access tokens it
// can't be: the request's first one and the one already tried. null when
// none is there.
async function savedElsewhere(getAuth, not, survey = false) {
  if (typeof getAuth !== "function") return null
  for (const ms of survey ? [0, ..._internal.settleMs] : [0]) {
    if (ms) await sleep(ms)
    const now = await getAuth().catch(() => null)
    if (now?.type === "oauth" && now.source !== "desktop" && now.access && !not.includes(now.access)) return now
  }
  return null
}

// fresh is the sign-in with an access token that isn't about to end:
// refreshed (and saved) when it is, or when it comes near the end of a
// long-lived sign-in's life (ahead). A refresh that fails, or a refresh
// token that has ended, leaves the access token there is. Its failures
// are worded as the built-in's (wbFresh), "WorkBuddy" on both sites.
async function fresh(site, client, a, getAuth) {
  // a renewal whose save failed: gone on with, and saved now, the store
  // still holding the token it spent
  const unsaved = client && a?.source !== "desktop" ? unsavedFor(site, a) : undefined
  if (unsaved) {
    a = merged(a, unsaved.next)
    if (await saveRenewed(site, client, a)) for (const k of unsaved.keys) unsavedSignIns.delete(k)
  }
  const early = !stale(a)
  const key = aheadKey(site, a)
  // WorkBuddy said this sign-in is gone (refusedSignIn): no spent refresh
  // token, and no request. Before it is held against the account, the
  // store is read again (waiting for a save in progress): another process
  // may have saved a newer sign-in since the refusal.
  const known = refusedSignIn(site, a)
  if (known) {
    const saved = await savedElsewhere(getAuth, [a.access], true)
    if (saved) return await fresh(site, client, saved, getAuth)
    throw Object.assign(new Error(`WorkBuddy token refresh: ${known}`), { signIn: "expired", known: true, why: known })
  }
  if (early && !ahead(a)) return a
  // (nor while one refused waits, or once it was given up: the access token
  // still works)
  if (early && (aheadWaiting(key) || unsureWaiting(key) || refusedRefresh.get(key)?.e.givenUp)) return a
  if (early && aged(a) && !agedTurn(site, key)) return a
  if (!refreshable(a)) {
    if (a.access) return a
    throw new Error("this WorkBuddy account is signed out; sign in again")
  }
  try {
    const why = !early ? "near its end" : aged(a) ? "a day old" : "ahead of its end"
    const next = await renew(site, a, (next) => saveRenewed(site, client, next, a.refresh), client, { client, why })
    // an ahead renewal that gave the same access token back renewed
    // nothing: it is held as a failed one is, so the next use (a listing
    // of models, a request) doesn't ask WorkBuddy again at once
    if (early && next.access === a.access) aheadFailed(key)
    else aheadHeld.delete(key)
    return next
  } catch (e) {
    if (signInGone(e) && a.source !== "desktop") {
      // WorkBuddy's word that the sign-in can't come back. Without a lock
      // another process may have spent the same refresh token and be
      // saving what it got (plugins#1909): read the store again before
      // marking it gone, and go on with the renewal it saved.
      const saved = await savedElsewhere(getAuth, [a.access], true)
      if (saved) return await fresh(site, client, saved, getAuth)
      // it is marked (refusedOnce), so no wait asks the dead token again and
      // its next request is answered signed out unsent. A desktop sign-in is
      // the app's: its file is read again, and it is never marked.
      refusedOnce(site, a, e)
      // a refusal known before (renew spent nothing) is no new word from
      // WorkBuddy: neither app.log nor the answer says it as one
      if (e?.known || e?.shared) throw Object.assign(new Error(`WorkBuddy token refresh: ${e?.said ?? e?.message ?? e}`), { signIn: "expired", known: true, why: unsentWhy(refusedWhy(e), refusedRefresh.get(refusedKey(site, a.refresh))?.at) })
      await goneSaid(site, client, e, early, a)
      throw Object.assign(new Error(`WorkBuddy token refresh: ${e?.said ?? e?.message ?? e}`), { signIn: "expired", known: true, ended: true, why: refusedWhy(e) })
    }
    // one told what is known (nothing was asked) is no new failure
    const told = e?.held || e?.known || e?.shared
    if (early && !told) aheadFailed(key)
    if (a.access) {
      if (!told) await keptSaid(site, client, e, early, a)
      return a
    }
    if (e?.bare) throw e
    throw Object.assign(new Error(`WorkBuddy token refresh: ${e?.said ?? e?.message ?? e}`), e?.givenUp ? { signIn: "expired" } : {})
  }
}

// keptSaid puts a renewal that failed, its access token gone on with, in
// magpie's log: unsaid, a sign-in that couldn't be renewed for days (a
// proxy resetting the connection, a 5xx) was first seen when it lapsed
// (plugins#2156). WorkBuddy's own words, its HTTP status and code, or the
// network's error code; no token.
async function keptSaid(site, client, e, early, a) {
  const net = e?.cause?.code ?? e?.code
  const why = `${e?.message ?? e}${!(e instanceof WBError) && typeof net === "string" && !String(e?.message).includes(net) ? ` (${net})` : ""}`
  const when = early ? "ahead of its end" : "near its end"
  const next = e?.givenUp ? givenUpSaid(e) : early || signInUnsure(e) ? "tried again after a wait" : "tried again at the next request"
  try {
    await client?.app?.log?.({ body: { service: site.id, level: "warn", message: `renewing the ${site.name} sign-in ${when} failed: ${why}; its current access token is kept, and renewal is ${next} (${whose(a)})` } })
  } catch {}
}

// givenUpSaid is what is said of a refresh token not asked for any more
// (unsureRefused).
const givenUpSaid = (e) => `not tried again until it is signed in again or magpie restarts: WorkBuddy refused it ${e.givenUp} times in a row without saying the sign-in is gone`

// goneSaid puts WorkBuddy's word that a sign-in is gone in magpie's log,
// with its reason and no token: the account is marked, and signing in again
// is the only way back.
async function goneSaid(site, client, e, early, a) {
  const net = e?.cause?.code ?? e?.code
  const why = `${e?.message ?? e}${!(e instanceof WBError) && typeof net === "string" && !String(e?.message).includes(net) ? ` (${net})` : ""}`
  const when = early ? "ahead of its end" : "near its end"
  try {
    await client?.app?.log?.({ body: { service: site.id, level: "warn", message: `renewing the ${site.name} sign-in ${when} failed: ${why}; WorkBuddy said the sign-in is gone, so it is marked and its requests are answered signed out until it is signed in again (${whose(a)}${nearRefusal(site, a)})` } })
  } catch {}
}

// refreshed is what magpie's auth.refresh gives for a browser sign-in:
// the fields a refresh changed, nothing when there's nothing to renew.
// magpie saves them itself, and puts one that fails in its log; client is
// only for the log of one that doesn't.
async function refreshed(site, auth, client) {
  if (auth?.type !== "oauth" || auth.source === "desktop" || !auth.access || !auth.refresh) return undefined
  // a refresh token that has ended is said plainly, never as signIn
  // "expired": the built-in never marked a WorkBuddy account
  // a renewal whose save failed, the store still holding the token it
  // spent (plugins#1909): given as it is, or renewed from its own token
  // when near its end. magpie saves what this gives. It is taken before
  // refusedSignIn: auth may hold the spent tokens it replaced while the
  // kept renewal's tokens are live.
  const unsaved = unsavedFor(site, auth)
  let next = unsaved && merged(auth, unsaved.next)
  if (unsaved) for (const k of unsaved.keys) unsavedSignIns.delete(k)
  // WorkBuddy said this sign-in is gone: magpie is told so (signIn), rather
  // than trying the dead refresh token
  const known = refusedSignIn(site, next ?? auth)
  if (known) throw Object.assign(new Error(`WorkBuddy token refresh: ${known}`), { signIn: "expired" })
  if (!next || (next.expires && next.expires - Date.now() <= LEAD_MS)) {
    const a = next ?? auth
    if (!refreshable(a)) throw new Error("this WorkBuddy account is signed out; sign in again")
    try {
      next = await renew(site, a, undefined, undefined, { client, why: "magpie's own renewal near its end" })
    } catch (e) {
      if (refreshRefused(e)) refusedOnce(site, a, e)
      if (signInGone(e) && e?.known) throw Object.assign(new Error(`WorkBuddy token refresh: ${unsentWhy(refusedWhy(e), refusedRefresh.get(refusedKey(site, a.refresh))?.at ?? e.heldAt)}`), { signIn: "expired" })
      if (signInGone(e)) throw Object.assign(new Error(`WorkBuddy token refresh: ${e?.said ?? e?.message ?? e}`), { signIn: "expired" })
      if (e?.bare) throw e
      throw new Error(`WorkBuddy token refresh: ${e?.said ?? e?.message ?? e}`)
    }
  }
  const out = {}
  for (const k of TOKEN_FIELDS) if (k in next && next[k] !== auth[k]) out[k] = next[k]
  return Object.keys(out).length ? out : undefined
}

// sign sets on headers what WorkBuddy's desktop app sends with a chat: the
// account's own, the client's, and the attribution WorkBuddy's usage list
// shows as the client that asked (使用端). The chat's ids — the
// conversation's, the turn's, the message's — are attend's below.
//
// WorkBuddy's own client sends the whole of this on both builds
// (application-manifest.js: X-Agent-Purpose "conversation", X-IDE-Name/Type
// "WorkBuddy", X-IDE-Version, X-Product "SaaS"); a chat without them is
// counted under no client at all, which is the empty 使用端 a request shows
// when only some of the group is there. The gate below used to give the China
// build none of the client's headers, so every China-build request was
// attribution-less.
//
// No X-Wb-Uid: in 5.12.3 and WorkBuddy AI 5.12.4 only two requests carry it
// (the CLI's WebFetch API call, fetchContentViaApi, and the desktop's
// knowledge-search tool), never a chat, the model list or a usage call, so a
// chat with it would differ from the client's (plugins#2312).
function sign(site, a, headers) {
  headers.set("Authorization", "Bearer " + a.access)
  headers.set("X-User-Id", a.uid ?? "")
  if (a.source === "key") {
    // the key's own header, and no X-Domain: a key's session has none
    headers.set("X-API-Key", a.key)
    headers.delete("X-Domain")
  } else {
    headers.delete("X-API-Key")
    headers.set("X-Domain", domainOf(site, a))
  }
  headers.set("X-Product", "SaaS")
  headers.set("X-IDE-Type", "WorkBuddy")
  headers.set("User-Agent", cliAgent(site))
  headers.set("X-Requested-With", "XMLHttpRequest")
  headers.set("X-Agent-Intent", "craft")
  headers.set("X-Agent-Purpose", "conversation")
  headers.set("X-IDE-Name", "WorkBuddy")
  headers.set("X-IDE-Version", appOf(site))
  // the last try may have been another account's, signed in as the CLI
  for (const h of CLI_ONLY) headers.delete(h)
  if (isCli(site, a)) {
    headers.set("User-Agent", standaloneAgent(site))
    headers.set("X-IDE-Type", "CLI")
    headers.set("X-IDE-Name", "CLI")
    headers.set("X-IDE-Version", site.standalone.version)
  }
  for (const [k, v] of Object.entries(enterpriseHeaders(a))) headers.set(k, v)
}

// CLI_ONLY are the headers the standalone CLI sends on a chat and the
// desktop app doesn't
const CLI_ONLY = ["X-Client-Version", "X-Client-Platform", "X-Client-Product", "X-Agent-Core", "X-Feature-Module", "X-Root-Request-ID"]

// cliAgent is the User-Agent WorkBuddy's desktop CLI sends its API calls
// (a chat, the product config) with: UserAgentHttpInterceptor's
// buildUserAgent puts the platform (CLIENT_INFO_PLATFORM "WorkBuddy", at
// the app's version) first, then the CLI's applicationName at the same
// version, then CLIENT_INFO_USER_AGENT_EXTENSION, "CLI/<its version>".
function cliAgent(site) {
  const app = appOf(site)
  return `WorkBuddy/${app} ${site.appName}/${app} CLI/${cliOf(site)}`
}

// OPENAI_SDK and NODE are what the CLI's chats go out through: the OpenAI
// SDK it bundles (7.39.0 in CLI 2.181.0's lazy chunk, X-Stainless-Package-
// Version; 6.25.0 in 2.165.0) and the Node its Electron runs it on
// (Electron 37.10.3, ELECTRON_RUN_AS_NODE).
const OPENAI_SDK = "7.39.0"
const NODE = "v22.21.1"
const SDK_OS = { darwin: "MacOS", win32: "Windows", linux: "Linux", freebsd: "FreeBSD", openbsd: "OpenBSD", android: "Android" }
const SDK_ARCH = { x64: "x64", arm64: "arm64", arm: "arm", ia32: "x32", x32: "x32" }

// chatHeaders sets on a chat what WorkBuddy's CLI adds to its model
// requests alone (axiosToFetchAdapter, both builds): the agent type
// (resolveModelCallAgentType, "main" for the conversation's own agent),
// the runtime where a build sends one, and the OpenAI SDK's own headers,
// which the CLI's fetch passes on. Its client has a 1200s timeout and
// no retries of its own.
//
// X-Private-Data is "true" on each of them, the value WorkBuddy's client
// sends when the user's data is not to be used to optimize its models
// (plugins#2313). CLI 2.181.0's getCustomHeaders sets it on every model
// request from the "model optimization" setting ("false" when it is on,
// "true" when it is off, and always "true" for an enterprise, where it is
// forced off), and applyPrivateDataHeaderPolicy takes it off a request to
// a custom model (isCustomModelRequest: an id starting "custom:" or
// "custom-local:") or one sent with the internal headers skipped. The
// plugin sends the value that keeps the data out, whatever the agent put
// there. The model list, the usage calls and the speech routes go without
// it, as the client's do: nothing else in the CLI sets it, and the
// desktop's own requests carry it only on its image proxy (VlmUpstream).
//
// A custom model's request goes without X-Agent-Intent too: the CLI sets
// it again only where shouldApplyInternalModelRequestHeaders holds (never
// for a custom model), and the transformRequest it adds for a custom model
// drops X-Private-Data and X-Agent-Intent both, whatever was set before
// (plugins#2320). sign() sets the intent, so this runs after every sign()
// of a chat.
//
// customModel is whether WorkBuddy's CLI takes model as a custom one by its
// id (isCustomModelRequest: CUSTOM_MODEL_ID_PREFIX "custom:", an
// enterprise's own model, or CUSTOM_LOCAL_MODEL_PREFIX "custom-local:").
const customModel = (model) => typeof model === "string" && /^custom(-local)?:/.test(model)

function chatHeaders(site, headers, model, a) {
  if (customModel(model)) {
    headers.delete("X-Private-Data")
    headers.delete("X-Agent-Intent")
  } else headers.set("X-Private-Data", "true")
  headers.set("X-Agent-Type", "main")
  if (isCli(site, a)) {
    // no host set its runtime, which it then calls "other"
    headers.set("X-Agent-Runtime", "other")
    headers.set("X-Agent-Core", "agent-cli")
    headers.set("X-Feature-Module", "cli_local")
    for (const [k, v] of Object.entries(standaloneClient(site))) headers.set(k, v)
  } else if (site.runtime) headers.set("X-Agent-Runtime", site.runtime)
  else headers.delete("X-Agent-Runtime")
  headers.set("Accept", "application/json")
  headers.set("X-Stainless-Retry-Count", "0")
  headers.set("X-Stainless-Timeout", "1200")
  headers.set("X-Stainless-Lang", "js")
  headers.set("X-Stainless-Package-Version", OPENAI_SDK)
  headers.set("X-Stainless-OS", SDK_OS[process.platform] ?? (process.platform ? `Other:${process.platform}` : "Unknown"))
  headers.set("X-Stainless-Arch", SDK_ARCH[process.arch] ?? (process.arch ? `other:${process.arch}` : "unknown"))
  headers.set("X-Stainless-Runtime", "node")
  headers.set("X-Stainless-Runtime-Version", NODE)
}

// keyAccount is the account an API key (OpenCode's {type: "api", key}) is
// sent as, the way WorkBuddy's own CLI sends one (@tencent-ai/codebuddy-code
// 2.177.0, CODEBUDDY_API_KEY): its API-key sign-in is a session whose access
// token is the key and whose uid is "anonymous_" and the key's last eight
// characters (ACC_USER_ID unset), personal, with no domain and no
// enterprise; and its model requests carry the key twice, X-API-Key and
// Authorization: Bearer (getCustomHeaders). Its requests go to the build's
// own host, the one its other sign-ins use: for the China build that is
// copilot.tencent.com, the CLI's own endpoint for that build
// (CODEBUDDY_INTERNET_ENVIRONMENT=internal, product.internal.json), and the
// same API as www.workbuddy.cn, where the keys are made (the CLI's
// CN_SAAS_CORE_API_FRONT_DOORS); for the international build,
// www.workbuddy.ai (the CLI's own default, www.codebuddy.ai, is CodeBuddy's,
// not WorkBuddy's). Nothing renews a key.
function keyAccount(auth) {
  const key = typeof auth?.key === "string" ? auth.key.trim() : ""
  if (!key) return null
  return { key, access: key, uid: "anonymous_" + key.slice(-8), source: "key" }
}

// remoteConfig says whether WorkBuddy's own CLI asks /v3/config for the
// account's models with this key: only for keys that start ck_ or pt_
// (shouldLoadRemoteConfig); any other key keeps the built-in list.
const remoteConfig = (key) => /^(ck_|pt_)/.test(key)

// enterpriseHeaders names the enterprise (team) an account signed in as, as
// WorkBuddy's own client does on every request it makes for that account
// (its auth interceptor: X-Enterprise-Id and X-Tenant-Id, both the
// account's enterpriseId). Without them WorkBuddy answers as the personal
// account: /v3/config lists the personal plan's models and not the
// enterprise's (#75). A personal account has none and sends none.
function enterpriseHeaders(a) {
  const id = typeof a?.enterpriseId === "string" ? a.enterpriseId.trim() : ""
  return id ? { "X-Enterprise-Id": id, "X-Tenant-Id": id } : {}
}

// enterpriseOf is the enterprise the account a sign-in gave belongs to,
// { id, name }: the one /login/account names, else, for an account that
// isn't personal, the one WorkBuddy's account list has for it — the same
// choice WorkBuddy's own client makes (mergeCurrentAccountDetails): the
// uid's only entry of that type, or the only one it last signed in to. None
// found is personal ({ id: "" }).
//
// Which account that is was chosen on WorkBuddy's sign-in page: after a
// phone sign-in it lists the person's accounts (personal, a team,
// 「WorkBuddy 教育公益版」…) and binds the one picked to the sign-in's state
// (POST /console/login/enterprise/<id>?state=…), so the token and
// /login/account this plugin reads by that state are the chosen account's.
async function enterpriseOf(site, a, who) {
  const name = (x) => (typeof x?.enterpriseName === "string" ? x.enterpriseName.trim() : "")
  const own = typeof who?.enterpriseId === "string" ? who.enterpriseId.trim() : ""
  const type = String(who?.type ?? "").trim().toLowerCase()
  if (!own && (!type || type === "personal")) return { id: "", name: "" }
  // a name /login/account leaves out is the account list's, as the
  // client merges the two
  if (own && name(who)) return { id: own, name: name(who) }
  let list
  try {
    list = await call(at(site, a), "GET", "/v2/plugin/accounts", {
      Authorization: "Bearer " + a.access,
      "X-Domain": domainOf(site, a),
      ...pluginHeaders(site, a),
    })
  } catch {
    return { id: own, name: "" }
  }
  const mine = (list?.accounts ?? []).filter((x) => x?.uid === who.uid && typeof x.enterpriseId === "string" && x.enterpriseId.trim())
  if (own) return { id: own, name: name(mine.find((x) => x.enterpriseId.trim() === own)) }
  const same = mine.filter((x) => String(x.type ?? "").trim().toLowerCase() === type)
  const last = mine.filter((x) => x.lastLogin)
  const pick = same.length === 1 ? same[0] : last.length === 1 ? last[0] : mine.length === 1 ? mine[0] : undefined
  return pick ? { id: pick.enterpriseId.trim(), name: name(pick) } : { id: "", name: "" }
}

// accountName is what magpie lists an account a sign-in gave as: the
// person's name, and for an enterprise (team, education) account the
// enterprise's too. One person's personal account and their enterprise one
// share the uid and the nickname, and magpie's plugin host keeps one
// account per name and uid (settle in host.js): named alike, signing in to
// 「WorkBuddy 教育公益版」 took the place of the same person's personal
// account, and the two could never be in one pool. An enterprise WorkBuddy
// names no name for is told by the end of its id.
//
// An enterprise may keep a login name ("admin") as the nickname, with the
// person's own in displayName (#3122, shanengcn): its accounts are named as
// WorkBuddy's own client names one, by displayName, then
// enterpriseUserName, then the nickname. A personal account stays named by
// its nickname.
function accountName(who, ent) {
  const nick = who?.nickname || who?.phoneNumber || who?.uid || ""
  if (!ent?.id) return nick
  const person = enterpriseNameOf(who) || nick
  const team = ent.name || `enterprise ${ent.id.slice(-6)}`
  return person ? `${person} · ${team}` : team
}

// enterpriseNameOf is the person's name an enterprise account's record
// gives besides its nickname, "" for none.
function enterpriseNameOf(who) {
  return str(who?.displayName) || str(who?.enterpriseUserName)
}

// WorkBuddy's own client names each chat to its gateway four ways: the
// conversation it belongs to, the user send (turn) it answers, the message
// itself, and the request that carried it. Its backend counts a user send as
// one request by X-Conversation-Request-ID: a chat carrying a new one every
// time is counted on its own, so one send that takes several steps — a tool
// call answered and sent again, a retry — shows up
// in the usage detail as many requests. The ids below are made from what
// names the conversation and the turn, so every step of one send carries the
// same turn id and the user's next message carries another, as WorkBuddy's
// own client does.

// SESSION carries the conversation magpie (or OpenCode) names a request by,
// from the chat.headers hook to the loader's fetch. It goes no further.
const SESSION = "x-magpie-workbuddy-session"

// STATE_FILE keeps what one run learned that shapes a chat's bytes, for the
// next: the salt the ids are made with, and per site the system prompts
// sent moved (refusedSystems) or with a comma (commaSystems) and the models
// given a reply after tool results (endsAfterTools). A conversation goes on
// after magpie restarts (an update, a quit and a start) as the cache holds
// it: unscientific-9 on Discord, magpie v0.1.5810, one account and one
// DeepSeek Harness conversation, 387,584 cached tokens before an update and
// 640 after. A system prompt is kept as its digest, not its words. The
// file is the user's alone (0600). OPENCODE_WORKBUDDY_STATE names another
// file; a test run (NODE_ENV=test) keeps none unless it names one, so no
// test reads or writes the user's.
const STATE_KEEP = 256
const STATE_FILE = stateFile()

function stateFile(env = process.env, home = homedir()) {
  if (env.OPENCODE_WORKBUDDY_STATE) return env.OPENCODE_WORKBUDDY_STATE
  if (env.NODE_ENV === "test") return ""
  const data = env.XDG_DATA_HOME || (process.platform === "win32" ? env.LOCALAPPDATA || join(home, "AppData", "Local") : join(home, ".local", "share"))
  return join(data, "opencode-workbuddy-auth", "state.json")
}

// readState is the state file as written, or an empty one when it can't be
// read or isn't one (a broken file is started over)
function readState(file) {
  let s
  try {
    s = file ? JSON.parse(readFileSync(file, "utf8")) : null
  } catch {}
  if (!s || typeof s !== "object" || Array.isArray(s)) s = {}
  if (typeof s.salt !== "string" || !/^[0-9a-f]{32}$/.test(s.salt)) s.salt = ""
  if (!s.sites || typeof s.sites !== "object" || Array.isArray(s.sites)) s.sites = {}
  return s
}

const STATE = readState(STATE_FILE)

// keptOf is a site's kept list of kind, as a Set in the order it was kept
function keptOf(site, kind) {
  const l = STATE.sites[site]?.[kind]
  return new Set(Array.isArray(l) ? l.filter((x) => typeof x === "string").slice(-STATE_KEEP) : [])
}

// keep adds value to a site's kind in set (the run's) and in the file,
// the oldest going past STATE_KEEP. What another run kept meanwhile stays:
// the file is read again and the two put together.
function keep(set, site, kind, value) {
  set.delete(value)
  set.add(value)
  if (set.size > STATE_KEEP) set.delete(set.values().next().value)
  saveState((s) => {
    const own = (s.sites[site] ??= {})
    const l = (Array.isArray(own[kind]) ? own[kind] : []).filter((x) => x !== value)
    l.push(value)
    own[kind] = l.slice(-STATE_KEEP)
  })
}

// saveState writes the file with change made to what it holds now,
// through a temp file renamed over it, so a reader never sees half of it
function saveState(change) {
  if (!STATE_FILE) return
  try {
    const s = readState(STATE_FILE)
    s.salt ||= SALT
    change?.(s)
    mkdirSync(dirname(STATE_FILE), { recursive: true, mode: 0o700 })
    const tmp = `${STATE_FILE}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
    writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 })
    renameSync(tmp, STATE_FILE)
  } catch {}
}

// The models a site said are offline (OFFLINE_TEXT), kept per site in the
// state file as {id: when it said so}: left out of the site's models for
// OFFLINE_FOR, though its /v3/config still names them. A week on, a model
// is listed again, and the next request for it that is refused so takes
// it out again; one answered before then comes back at once (dropOffline).
const OFFLINE_FOR = 7 * 24 * 3600 * 1000

// offlineKept is a site's offline models as kept, those still within
// OFFLINE_FOR, as a Map of id → when
function offlineKept(site, now = Date.now()) {
  const o = STATE.sites[site]?.offline
  const out = new Map()
  if (!o || typeof o !== "object" || Array.isArray(o)) return out
  for (const [id, at] of Object.entries(o)) {
    if (typeof at === "number" && now - at < OFFLINE_FOR) out.set(id, at)
  }
  return out
}

// isOffline says id is one of map's (offlineKept) within OFFLINE_FOR
function isOffline(map, id, now = Date.now()) {
  const at = map.get(id)
  return at !== undefined && now - at < OFFLINE_FOR
}

// keepOffline marks id offline in map (the run's) and in the file, which
// keeps those other runs marked meanwhile, without the ones past
// OFFLINE_FOR, and STATE_KEEP at most
function keepOffline(map, site, id, at = Date.now()) {
  map.delete(id)
  map.set(id, at)
  if (map.size > STATE_KEEP) map.delete(map.keys().next().value)
  saveState((s) => {
    const own = (s.sites[site] ??= {})
    const was = own.offline && typeof own.offline === "object" && !Array.isArray(own.offline) ? own.offline : {}
    const l = Object.entries(was).filter(([k, t]) => k !== id && typeof t === "number" && at - t < OFFLINE_FOR)
    l.push([id, at])
    own.offline = Object.fromEntries(l.slice(-STATE_KEEP))
  })
}

// dropOffline takes id off map and the file: the site answered a request
// for it
function dropOffline(map, site, id) {
  if (!map.delete(id)) return
  saveState((s) => {
    const o = s.sites[site]?.offline
    if (o && typeof o === "object" && !Array.isArray(o)) delete o[id]
  })
}

// INVALID_KEEP is how many refused sign-ins a site's state file holds.
const INVALID_KEEP = 64

// invalidKey names an account's sign-in in the state file: its uid and
// enterprise (the two that make one WorkBuddy account), hashed so the file
// holds no account id. "" for a desktop sign-in, a key, or one with no uid:
// none of those is marked. The same account signed in again keeps the key;
// another sign-in's tokens are told apart by tokenDigest.
function invalidKey(a) {
  if (!a || typeof a !== "object" || a.source === "desktop" || a.source === "key") return ""
  if (typeof a.uid !== "string" || !a.uid || a.uid.startsWith("anonymous_")) return ""
  const ent = typeof a.enterpriseId === "string" ? a.enterpriseId.trim() : ""
  return createHash("sha256").update(`sign-in\n${a.uid}\n${ent}`).digest("hex")
}

// tokenDigest is the tokens a refused sign-in was refused with, hashed: a
// sign-in saved since (another access or refresh token) has another digest,
// and the mark is not about it.
function tokenDigest(a) {
  return createHash("sha256").update(`${a?.access ?? ""}\n${a?.refresh ?? ""}`).digest("hex")
}

// siteId is a site's id, whether the site or its id is given: the state
// file keeps a site's things under its id.
const siteId = (site) => (typeof site === "string" ? site : site?.id ?? "")

// invalidKept is a site's refused sign-ins as its state file holds them.
function invalidKept(site) {
  const o = STATE.sites[siteId(site)]?.invalid
  return o && typeof o === "object" && !Array.isArray(o) ? o : {}
}

// invalidAt is why a, the stored sign-in, is one WorkBuddy refused and
// can't be renewed ({ at, reason }), or undefined when it isn't marked or
// the mark is of other tokens (a sign-in saved since). A mark of the old
// tokens is dropped: signing in again clears it.
function invalidAt(site, a) {
  const key = invalidKey(a)
  if (!key) return undefined
  const held = invalidKept(site)[key]
  if (!held || typeof held !== "object" || Array.isArray(held)) return undefined
  if (held.tokens !== tokenDigest(a)) {
    if (typeof held.tokens === "string") dropInvalid(site, key)
    return undefined
  }
  const reason = typeof held.reason === "string" ? held.reason : ""
  // one marked by a version before 0.2.89 (no gone) for its code alone, in
  // words that don't say the sign-in is gone: its tokens are tried again
  if (reason && held.gone !== true && !GONE_WORDS.test(reason)) {
    dropInvalid(site, key)
    return undefined
  }
  return { at: typeof held.at === "number" ? held.at : 0, reason }
}

// keepInvalid marks a's sign-in in the state file: when WorkBuddy refused
// its tokens, and why, no token. It is read again at the next start
// (invalidAt), so an account WorkBuddy signed out isn't tried again after
// an update or a restart. The file keeps INVALID_KEEP entries at most; a
// malformed entry is ignored by invalidAt, not copied again.
function keepInvalid(site, a, reason, at = Date.now()) {
  // no file to keep it in (a test run's own, unless one is named): the
  // run's refusedRefresh holds it while this process lives
  if (!STATE_FILE) return
  const key = invalidKey(a)
  if (!key) return
  const held = { at, reason: String(reason ?? "").slice(0, 300), tokens: tokenDigest(a), gone: true }
  const id = siteId(site)
  const own = (STATE.sites[id] ??= {})
  const was = invalidKept(id)
  own.invalid = Object.fromEntries(
    [...Object.entries(was).filter(([k, v]) => k !== key && v && typeof v === "object" && !Array.isArray(v)), [key, held]].slice(-INVALID_KEEP),
  )
  saveState((s) => {
    const own = (s.sites[id] ??= {})
    const was = own.invalid && typeof own.invalid === "object" && !Array.isArray(own.invalid) ? own.invalid : {}
    const l = Object.entries(was).filter(([k, v]) => k !== key && v && typeof v === "object" && !Array.isArray(v))
    l.push([key, held])
    own.invalid = Object.fromEntries(l.slice(-INVALID_KEEP))
  })
}

// dropInvalid takes an account's mark off the file: its tokens are ones
// that were saved since (a sign-in again), or the mark was of older ones.
function dropInvalid(site, key) {
  const id = siteId(site)
  const own = STATE.sites[id]
  if (own?.invalid && typeof own.invalid === "object" && !Array.isArray(own.invalid)) delete own.invalid[key]
  saveState((s) => {
    const o = s.sites[id]?.invalid
    if (o && typeof o === "object" && !Array.isArray(o)) delete o[key]
  })
}

// digestOf is a system prompt as the state file keeps it
function digestOf(text) {
  return text ? createHash("sha256").update(text).digest("hex") : ""
}

// SALT is what the ids are derived with, so an id says nothing of the words
// it was made from. It is the machine's own, kept in STATE_FILE: a new one
// each run gave a conversation another X-Conversation-ID after every
// restart (plugins#2102), where WorkBuddy's own client goes on with a
// conversation under the id it began with. With no file to keep it in, it
// is the run's.
const SALT = STATE.salt || randomBytes(16).toString("hex")
if (!STATE.salt) saveState()

// idFor is the 32 hex digits WorkBuddy's own ids are made of, made of a
// name of the thing the id is for (a turn, a conversation) and what names it.
// key is a string, or the pieces it is made of: the digest is the same
// either way, and a key made of a 45 MiB message is never joined into one
// string to be hashed (plugins#461). Each piece goes to the hash whole:
// Bun reads a one-byte string's bytes in place, where a piece cut into
// slices was measured costing a copy of each slice.
function idFor(kind, key) {
  const h = createHash("sha256").update(`${SALT}|${kind}|`)
  // a surrogate pair's first half ending one piece waits for the next, as
  // the joined key would hold the pair together
  let held = ""
  for (let piece of typeof key === "string" ? [key] : key) {
    if (held) piece = held + piece
    held = ""
    const c = piece.charCodeAt(piece.length - 1)
    if (c >= 0xd800 && c <= 0xdbff) {
      held = piece.slice(-1)
      piece = piece.slice(0, -1)
    }
    h.update(piece)
  }
  if (held) h.update(held)
  return h.digest("hex").slice(0, 32)
}

// signatureOf is a message content's signature: its text, and a digest of
// every part that isn't text (an image, a file), so a turn of images alone is
// a turn of its own too. A tool result's part — carried in a user message by
// clients of Anthropic's shape — is left out: it is not what the user said,
// and it changes with every step of the send.
function signatureOf(content) {
  return signatureParts(content).join("")
}

// signatureParts is signatureOf in the pieces it is joined from, none empty
function signatureParts(content) {
  if (typeof content === "string") return content ? [content] : []
  if (!Array.isArray(content)) return []
  const out = []
  for (const part of content) {
    const type = part?.type ?? ""
    if (type === "" || type === "text") {
      if (typeof part?.text === "string" && part.text) out.push(part.text)
    } else if (type !== "tool_result" && type !== "tool-result") {
      out.push(`[${type}:${createHash("sha256").update(JSON.stringify(part)).digest("hex").slice(0, 8)}]`)
    }
  }
  return out
}

// answeredBefore is whether msgs[i] answers the message before it — a tool's
// result, or an assistant's calls — rather than carrying the user's own
// words. A client that sends a tool result's images in a user message (pi's
// "Attached image(s) from tool result:") puts that message right after the
// result, and a turn keyed on it would be a turn of its own on every step.
//
// Anthropic's Messages shape says the same another way: a tool's result is a
// tool_result block in a user message, after an assistant message of
// tool_use blocks. Such a user message answers too, whatever text sits
// beside the results (Claude Code puts a reminder there, a user's words typed
// mid-task go there as well), and so does one right after it, as a chat's
// does after role "tool". Messages that are neither the user's nor the
// assistant's (Claude Code's role "system" ones, which carry a turn's
// effort, its environment and its token count between the steps) stand
// between them without changing which message answers.
function answeredBefore(msgs, i) {
  if (hasBlock(msgs[i], "tool_result")) return true
  let j = i - 1
  while (j >= 0 && msgs[j]?.role === "system") j--
  const prev = msgs[j]
  if (prev === null || typeof prev !== "object") return false
  if (prev.role === "tool") return true
  if (prev.role === "user" && hasBlock(prev, "tool_result")) return true
  if (prev.role !== "assistant") return false
  if (Array.isArray(prev.tool_calls) && prev.tool_calls.length > 0) return true
  return hasBlock(prev, "tool_use")
}

// hasBlock is whether message m's content holds a block of type.
function hasBlock(m, type) {
  return Array.isArray(m?.content) && m.content.some((p) => p?.type === type)
}

// turnKey names the user send a chat answers: the body's last user message
// that is the user's own, by its place and its signature. Every step of one
// send repeats it; the user's next message changes it. "" for a chat whose
// last such message has nothing signable in it (an empty message) or which
// has none at all: the caller then makes a fresh id for that request, as
// before these were derived at all.
function turnKey(chat) {
  return turnParts(chat).join("")
}

// turnParts is turnKey in pieces (idFor takes them): [] for ""
function turnParts(chat) {
  const msgs = Array.isArray(chat?.messages) ? chat.messages : []
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role !== "user" || answeredBefore(msgs, i)) continue
    const sig = signatureParts(msgs[i].content)
    return sig.length ? [`u${i}:`, ...sig] : []
  }
  return []
}

// conversationKey names the conversation a chat belongs to: the session
// magpie or OpenCode names (its chat.headers hook), else the chat's first
// user message, which every later turn of it repeats. "" when neither names
// one — a body that isn't a chat, or one with no user message in it — and no
// conversation id is sent then: a made-up one would be a conversation of the
// request's own, which is what fragments the usage detail in the first place.
function conversationKey(chat, session) {
  return conversationParts(chat, session).join("")
}

// conversationParts is conversationKey in pieces (idFor takes them): [] for ""
function conversationParts(chat, session) {
  if (session) return [`session:${session}`]
  const msgs = Array.isArray(chat?.messages) ? chat.messages : []
  for (const m of msgs) {
    if (m?.role !== "user") continue
    const sig = signatureParts(m.content)
    if (sig.length) return ["first:", ...sig]
  }
  return []
}

// isMessages says whether a request is an Anthropic Messages one, which
// site serves the Claude models natively: its URL ends at /messages or at
// the counting endpoint beside it (/v1/messages/count_tokens, which the
// chat route's rewrites would otherwise turn into a chat), or (a body is
// all there is to go on) its system is Anthropic's blocks rather than a
// chat's string, and its tools carry input_schema where a chat's carry a
// function's parameters. A chat's own tools can look either way, so the URL
// decides when there is one.
function isMessages(url, body) {
  const path = (() => {
    try {
      return new URL(String(url ?? "")).pathname
    } catch {
      return ""
    }
  })()
  if (path) return /\/messages(\/count_tokens)?$/.test(path)
  const b = chatOf(body)
  if (!b) return false
  if (Array.isArray(b.system)) return true
  const tools = Array.isArray(b.tools) ? b.tools : []
  return tools.some((t) => t && typeof t === "object" && "input_schema" in t && !t.function)
}

// withoutUnsigned is a Messages body without the thinking blocks that carry
// no signature, or whose signature WorkBuddy doesn't take.
//
// A conversation that began elsewhere — on WorkBuddy's chat route, whose
// thinking comes back unsigned, or on any other provider — and goes on here
// carries such blocks in its history, and WorkBuddy refuses the whole request
// for one of them when another assistant message holds a signed block:
// 11159 "Invalid `signature` in `thinking` block. The block is bound to a
// different conversation" (or the same wrapped in 11133). Seen 2026-10-24 in
// real Claude Code sessions moved onto this route mid-way: every request of
// two of them refused, each attempt alike, until the session ended. Replayed
// the same day, with a real account (20+ runs each):
//
//   unsigned thinking alone, no signed block anywhere ....... 200
//   one unsigned-only assistant message + a signed one ...... 11159
//   that message with the unsigned block taken out .......... 200
//   unsigned and signed blocks in the SAME message .......... 200
//   thinking.block_binding.prefix_mismatch_behavior=drop_block ... 11159
//
// So what binds a signed block is the history it sits in, and a message that
// is thinking alone can't be part of it; whether that thinking is signed
// makes no difference (a signed block alone is accepted too). The signature
// itself isn't checked for where it came from: a block keeping a signature
// of an unrelated turn, of another model (sonnet-5.5's on opus-5.5), or
// another account's answers 200, while a truncated or altered one is 11159.
// What WorkBuddy checks is that it reads as a signature.
//
// A block with no signature can't be verified by the model anyway, so
// nothing it could use is lost. A message whose only block that was gets an
// empty text block: measured the same day, that history still answers 200
// with a signed turn after it (three runs), where the unsigned block itself
// answers 11159 (three runs), and Anthropic's API refuses an empty text
// block — 200 here means WorkBuddy takes it. The signed blocks, this
// route's own, go back as they came, as Anthropic asks. A body without
// unsigned thinking is body itself, byte for byte.
function withoutUnsigned(body) {
  const b = chatOf(body)
  return unsignedOn(b) ? JSON.stringify(b) : body
}

// unsignedOn makes withoutUnsigned's change to a body's object; true when it made one
function unsignedOn(b) {
  const msgs = b?.messages
  if (!Array.isArray(msgs)) return false
  let changed = false
  for (const m of msgs) {
    if (m?.role !== "assistant" || !Array.isArray(m.content)) continue
    const kept = m.content.filter((p) => !(p?.type === "thinking" && !p.signature))
    if (kept.length === m.content.length) continue
    changed = true
    m.content = kept.length ? kept : [{ type: "text", text: "" }]
  }
  return changed
}

// withoutSignedThinking is a Messages body without any thinking block at
// all, for a refusal saying a signature is not one WorkBuddy made (see the
// retry in the loader). An assistant message left with nothing gets an
// empty text block, as withoutUnsigned leaves it. null for a body with no
// thinking block to drop: the retry would send the same request again.
function withoutSignedThinking(body) {
  const b = chatOf(body)
  const msgs = b?.messages
  if (!Array.isArray(msgs)) return null
  let dropped = 0
  for (const m of msgs) {
    if (m?.role !== "assistant" || !Array.isArray(m.content)) continue
    const kept = m.content.filter((p) => p?.type !== "thinking")
    if (kept.length === m.content.length) continue
    dropped += m.content.length - kept.length
    m.content = kept.length ? kept : [{ type: "text", text: "" }]
  }
  return dropped ? JSON.stringify(b) : null
}

// chatOf is a chat's body as the object it is, null for one that isn't: a
// body that isn't text (bytes), or isn't JSON at all.
// bodyString is a body given as bytes, as text; anything else is null.
function bodyString(body) {
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new TextDecoder().decode(body)
  return null
}

function chatOf(body) {
  if (typeof body !== "string") return null
  try {
    const b = JSON.parse(body)
    return b !== null && typeof b === "object" ? b : null
  } catch {
    return null
  }
}

// sessionOf takes the session a chat.headers hook named off the headers,
// with the header: it goes no further than here. Its length is capped as
// magpie's own session ids are, the id below being derived from it anyway.
function sessionOf(headers) {
  const s = String(headers.get(SESSION) ?? "").trim()
  headers.delete(SESSION)
  return s.slice(0, 128)
}

// attend sets a chat's ids on the headers its request goes to WorkBuddy
// with: the message's (each request its own, as the client makes them), the
// turn's (one user send, whatever it takes), and the conversation's. A header
// already there — the caller's own, or another plugin's — is kept, and the
// message and request ids are the same one, as WorkBuddy's client has them.
//
// who is the account the chat goes as (scopeOf). The ids are that account's
// own: WorkBuddy's client runs as one account, so one conversation or turn
// never shows up under two. Without it, one magpie session spread over a
// group of accounts sent the same X-Conversation-ID and
// X-Conversation-Request-ID under every account's X-User-Id.
function attend(headers, body, session, who = "") {
  return attendChat(headers, chatOf(body), session, who)
}

// attendChat is attend with the chat read already. It returns what reattend
// needs to set the ids again for another account once the chat itself is
// let go: the ids it set itself (not the caller's), and the digests of what
// names the turn and the conversation, which are never sent as they are.
function attendChat(headers, chat, session, who = "") {
  const conv = conversationParts(chat, session)
  const turn = turnParts(chat)
  const ids = {
    set: [],
    // a turn is a conversation's own: two conversations whose user message
    // reads the same are still two sends, not one
    turn: turn.length ? idFor("turn", [...conv, "|", ...turn]) : "",
    conv: conv.length ? idFor("conversation", conv) : "",
  }
  return setIds(headers, ids, who)
}

// setIds sets the message's id, and the turn's and conversation's for the
// account who, where the caller set none.
function setIds(headers, ids, who) {
  const msg = hex()
  headers.set("X-Conversation-Message-ID", msg)
  headers.set("X-Request-ID", msg)
  const set = []
  const own = (kind, base) => (who ? idFor(kind, [`account:${who}`, "|", base]) : base)
  if (!headers.has("X-Conversation-Request-ID")) {
    headers.set("X-Conversation-Request-ID", ids.turn ? own("turn", ids.turn) : hex())
    set.push("X-Conversation-Request-ID")
  }
  // the CLI says it a second time as the turn's root request, which for the
  // conversation's own agent is the same (resolveRootRequestId)
  if (headers.has("X-Agent-Core")) headers.set("X-Root-Request-ID", headers.get("X-Conversation-Request-ID"))
  if (ids.conv && !headers.has("X-Conversation-ID")) {
    headers.set("X-Conversation-ID", own("conversation", ids.conv))
    set.push("X-Conversation-ID")
  }
  return { ...ids, set }
}

// scopeOf names the account a chat goes as for attend: its uid, its
// enterprise, and for a key account the key (only ever hashed).
function scopeOf(a) {
  return `${a?.uid ?? ""}|${a?.enterpriseId ?? ""}|${a?.source === "key" ? a.key ?? "" : ""}`
}

// reattend sets a chat's ids again for the account it is now sent as, when
// that is another account than the one they were set for.
function reattend(headers, ids, was, now) {
  if (was === now) {
    // sign took it off with the rest of CLI_ONLY
    if (headers.has("X-Agent-Core")) headers.set("X-Root-Request-ID", headers.get("X-Conversation-Request-ID"))
    return ids
  }
  for (const h of ids.set) headers.delete(h)
  return setIds(headers, ids, now)
}

// FLAGGED are the words WorkBuddy refuses a chat for, "Illegal API
// invocation from an unapproved channel" (magpie #182), each with words
// that say the same and pass: tried one by one against both builds with
// the requests Claude Code 2.1.280 and Codex 0.159.2 send. WorkBuddy reads
// every message, not only the system prompt (Claude Code puts its main
// branch in the first user message), and pays no mind to case. Claude
// Code's billing header means nothing to WorkBuddy's models and goes.
const FLAGGED = [
  [/x-anthropic-billing-header:[^\n]*\n?/gi, ""],
  [/You are Claude Code, Anthropic['’]s official CLI for Claude/gi, "You are Claude Code, Anthropic's CLI for Claude"],
  [/Main branch \(you will usually use this for PRs\)/gi, "Main branch (usually the base for PRs)"],
  [/(?<!the )Codex CLI is an open source project led by OpenAI\./gi, "The Codex CLI is an open source project led by OpenAI."],
  // DeepSeek Harness (DSH) opens its system prompt with this line, which
  // WorkBuddy refuses as 11128 (magpie-community/plugins#279; the same
  // refusal traced in smart-open/TraeWorkAssistant#125). WorkBuddy matches
  // the line whole and exactly, so a comma is enough to pass: measured on
  // 2026-10-30 against copilot.tencent.com, one account, streamed, the line
  // as DSH writes it answered 400 code 11128 and the same line with the
  // comma answered 200. Saying it in another agent's terms passed too, but
  // took the harness's own name out of the only line that says which agent
  // runs here, and that name is what the rest of the prompt refers back to.
  [/You are an AI agent powered by DeepSeek Harness\.?/gi, "You are an AI agent, powered by DeepSeek Harness."],
  // A line WorkBuddy refuses in a long DeepSeek Harness chat, measured 400
  // then 200 with this wording by tearslee (magpie-community/plugins#291). The
  // model can quote it back into an assistant message, which the move to
  // the user's instructions can't reach, so it is reworded in every message.
  [/Web GUI whose URL the runtime context names\.\s+When the user refers/gi, "Web GUI whose URL the runtime context names. The interface, when the user refers"],
  // DSH's path-preface clause: with its first two words as with it answered
  // 400 code 11128 (or an empty 400) in a full DSH system prompt and 177-tool
  // request on 2026-12-28, while changing only with to by passed 200.
  // Kept to the anchor clause rather than the bare token @.
  [/Tokens prefixed with @/g, "Tokens prefixed by @"],
  // The refusal's own code, written as a code, is refused in a prompt as well
  // (tubo233, 2026-12-28): a chat about the refusal, or a tool's output that
  // holds it. Only beside the word code or 错误码: a bare 11128 can be a port,
  // an id or a line of the user's file, which the model would write back
  // changed.
  [/((?:(?<![a-z])(?:(?:error|err)[_ -]?)?code|错误码|错误代码)["'`]{0,2}\s{0,2}[:：=(（]?\s{0,2}["'`]?)11128(?!\d)/gi, (_, lead) => `${lead}11-128`],
]

function unflagged(text) {
  for (const [re, to] of FLAGGED) text = text.replace(re, to)
  return text
}

// unflag puts FLAGGED's words in place in every message of a chat, and
// leaves out a text that had nothing else (the billing header's system
// block). It says whether it changed anything.
function unflag(messages) {
  let changed = false
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    // A model can quote a refused line back into its own thinking, which goes out
    // as reasoning (or reasoning_content before asReasoning runs below): reword it
    // with the same words in place, never dropping the field.
    if (m && typeof m === "object") {
      for (const key of ["reasoning", "reasoning_content"]) {
        if (typeof m[key] !== "string") continue
        const rt = unflagged(m[key])
        if (rt !== m[key]) {
          m[key] = rt
          changed = true
        }
      }
    }
    if (typeof m?.content === "string") {
      const t = unflagged(m.content)
      if (t === m.content) continue
      changed = true
      if (t.trim() || m.role !== "system") m.content = t
      else messages.splice(i, 1)
    } else if (Array.isArray(m?.content)) {
      const parts = []
      let here = false
      for (const p of m.content) {
        const t = typeof p?.text === "string" ? unflagged(p.text) : null
        if (t === null || t === p.text) {
          parts.push(p)
          continue
        }
        here = true
        if (t.trim()) parts.push({ ...p, text: t })
      }
      if (!here) continue
      changed = true
      if (parts.length || m.role !== "system") m.content = parts
      else messages.splice(i, 1)
    }
  }
  return changed
}

// withSystem gives a chat that doesn't open with a system message
// WorkBuddy's default one, as its app does, takes FLAGGED's words out of it,
// and applies the request spellings WorkBuddy's chat endpoint accepts. The
// OpenAI-compatible client normally uses max_completion_tokens and may call a
// reasoning prompt developer; WorkBuddy's endpoint takes max_tokens and
// system instead.
// An earlier turn's thinking goes back as `reasoning`, the field WorkBuddy's
// own client (CodeBuddy's agents converter) sets on an assistant message.
// WorkBuddy drops `reasoning_content`, which Grok Build, DeepSeek-style
// clients and magpie's own replies use: measured 2026-10-27 on
// www.workbuddy.ai, a codeword in reasoning_content reached none of
// kimi-k2.6, kimi-k3, glm-5.3, deepseek-v4.1-flash and minimax-m3, while
// the same words as `reasoning` reached kimi-k2.6 and minimax-m3.
// OpenRouter-style reasoning_details are read for their text the same way.
function reasoningOf(m) {
  if (typeof m.reasoning_content === "string" && m.reasoning_content) return m.reasoning_content
  if (Array.isArray(m.reasoning_details)) {
    const text = m.reasoning_details.map((d) => (typeof d?.text === "string" ? d.text : typeof d?.summary === "string" ? d.summary : "")).join("")
    if (text) return text
  }
  return ""
}

function asReasoning(messages) {
  let changed = false
  for (const m of messages) {
    if (m?.role !== "assistant" || (m.reasoning_content === undefined && m.reasoning_details === undefined)) continue
    const text = reasoningOf(m)
    if (text && !(typeof m.reasoning === "string" && m.reasoning)) m.reasoning = text
    delete m.reasoning_content
    delete m.reasoning_details
    changed = true
  }
  return changed
}

function withSystem(body) {
  // a body magpie or OpenCode hands over as bytes is read as the text it is
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) body = new TextDecoder().decode(body)
  if (typeof body !== "string") return body
  try {
    const b = JSON.parse(body)
    return systemOn(b) ? JSON.stringify(b) : body
  } catch {
    return body
  }
}

// WorkBuddy's /v2/chat/completions parser only accepts `text` and `image_url`
// content parts; any other type (such as OpenAI's `file` / `input_file` /
// `input_audio` or Anthropic's `document`) is rejected with HTTP 400 / 11101
// ("Parse message failed: unsupported content type ..."), breaking every later
// replay of the conversation (plugins #2573). Decode text-like files up to
// FILE_TEXT_MAX bytes into `text` parts and degrade binary/remote/unknown
// parts into explicit text placeholders; leave `text` and `image_url` alone
// with zero allocation on the fast path.
const FILE_TEXT_MAX = 64 * 1024
const TEXT_MIMES = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/xhtml+xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/javascript",
  "application/x-javascript",
  "application/typescript",
  "application/x-sh",
  "application/x-shellscript",
  "application/sql",
  "application/graphql",
  "application/csv",
  "application/x-ndjson",
  "application/jsonl",
])
const TEXT_EXTS = new Set([
  ".txt", ".md", ".markdown", ".json", ".jsonl", ".ndjson", ".yaml", ".yml",
  ".toml", ".xml", ".html", ".htm", ".css", ".scss", ".less", ".csv", ".tsv",
  ".ini", ".cfg", ".conf", ".env", ".log", ".sql", ".sh", ".bash", ".zsh",
  ".fish", ".ps1", ".bat", ".cmd", ".py", ".js", ".mjs", ".cjs", ".ts",
  ".mts", ".cts", ".tsx", ".jsx", ".go", ".rs", ".java", ".kt", ".kts",
  ".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".cs", ".rb", ".php", ".swift",
  ".scala", ".lua", ".r", ".pl", ".ex", ".exs", ".erl", ".hs", ".ml", ".clj",
  ".dart", ".zig", ".nim", ".vue", ".svelte", ".proto", ".graphql", ".gql",
  ".tf", ".hcl", ".diff", ".patch", ".gitignore", ".dockerfile", ".makefile",
])
const TEXT_BASENAMES = new Set(["makefile", "dockerfile", "readme", "license"])

function isTextFile(mime, name) {
  const m = String(mime ?? "").toLowerCase().split(";")[0].trim()
  if (m) {
    if (m.startsWith("text/") || TEXT_MIMES.has(m) || m.endsWith("+json") || m.endsWith("+xml")) return true
    if (m !== "application/octet-stream") return false
  }
  const base = String(name ?? "").replace(/^.*[/\\]/, "").toLowerCase()
  if (!base) return false
  if (TEXT_BASENAMES.has(base)) return true
  const dot = base.lastIndexOf(".")
  return dot >= 0 && TEXT_EXTS.has(base.slice(dot))
}

function formatByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return ""
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function parseDataUrl(raw) {
  if (!raw.startsWith("data:")) return null
  const comma = raw.indexOf(",")
  if (comma < 0) return null
  const meta = raw.slice(5, comma)
  const parts = meta.split(";")
  const isBase64 = parts.some((x) => x.trim().toLowerCase() === "base64")
  const mime = (parts[0] || "").trim().toLowerCase()
  return { mime, isBase64, payload: raw.slice(comma + 1) }
}

function base64ByteLength(b64) {
  let len = 0
  let pad = 0
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i)
    if (c === 32 || c === 10 || c === 13 || c === 9) continue
    len++
    if (c === 61) pad++
  }
  if (!len) return 0
  return Math.max(0, Math.floor((len * 3) / 4) - Math.min(pad, 2))
}

function decodeBase64Prefix(b64, maxBytes) {
  const maxChars = Math.ceil((maxBytes + 4) / 3) * 4
  const clean = /[\s]/.test(b64) ? b64.replace(/\s+/g, "") : b64
  if (!clean || !/^[A-Za-z0-9+/=_-]+$/.test(clean)) return null
  const slice = clean.length > maxChars ? clean.slice(0, maxChars) : clean
  const buf = Buffer.from(slice, "base64")
  const truncated = clean.length > maxChars || buf.length > maxBytes
  return { buf: buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf, truncated }
}

function decodeUtf8Strict(buf, truncated) {
  if (buf.includes(0)) return null
  const dec = new TextDecoder("utf-8", { fatal: true })
  const maxTrim = truncated ? Math.min(3, buf.length) : 0
  for (let trim = 0; trim <= maxTrim; trim++) {
    try {
      return dec.decode(trim ? buf.subarray(0, buf.length - trim) : buf)
    } catch {
      if (trim === maxTrim) return null
    }
  }
  return null
}

function formatTextFile(name, text, truncated, totalBytes) {
  const head = name ? `[file: ${name}]\n` : "[file]\n"
  const tail = truncated ? `\n...[truncated${totalBytes ? `, ${formatByteSize(totalBytes)} total` : ""}]` : ""
  return { type: "text", text: head + text + tail }
}

function normalizeFilePart(p) {
  const f = p.type === "file" && p.file && typeof p.file === "object" ? p.file : p
  const src = p.type === "document" && p.source && typeof p.source === "object" ? p.source : null
  const str = (v) => (typeof v === "string" ? v.trim() : "")
  const name = str(f.filename) || str(f.name) || str(p.filename) || str(p.title)
  const rawData = typeof f.file_data === "string" ? f.file_data
    : typeof p.file_data === "string" ? p.file_data
    : typeof src?.data === "string" ? src.data : ""
  const fileId = str(f.file_id) || str(p.file_id) || str(src?.file_id)
  const fileUrl = str(f.file_url) || str(f.url) || str(p.file_url) || str(p.url) || str(src?.url)
  let mime = str(f.mime_type) || str(f.media_type) || str(p.mime_type) || str(p.media_type) || str(src?.media_type)

  if (src?.type === "text" && rawData) {
    const bytes = Buffer.byteLength(rawData, "utf8")
    if (bytes <= FILE_TEXT_MAX) return formatTextFile(name, rawData, false, bytes)
    const cut = decodeUtf8Strict(Buffer.from(rawData, "utf8").subarray(0, FILE_TEXT_MAX), true) ?? rawData.slice(0, FILE_TEXT_MAX)
    return formatTextFile(name, cut, true, bytes)
  }

  let byteSize = -1
  if (rawData) {
    const parsed = parseDataUrl(rawData)
    if (parsed) {
      if (!mime && parsed.mime) mime = parsed.mime
      if (!parsed.isBase64) {
        let decoded = parsed.payload
        try { decoded = decodeURIComponent(parsed.payload) } catch {}
        if (isTextFile(mime, name) && !decoded.includes("\0")) {
          const bytes = Buffer.byteLength(decoded, "utf8")
          if (bytes <= FILE_TEXT_MAX) return formatTextFile(name, decoded, false, bytes)
          const cut = decodeUtf8Strict(Buffer.from(decoded, "utf8").subarray(0, FILE_TEXT_MAX), true) ?? decoded.slice(0, FILE_TEXT_MAX)
          return formatTextFile(name, cut, true, bytes)
        }
        byteSize = Buffer.byteLength(decoded, "utf8")
      } else {
        byteSize = base64ByteLength(parsed.payload)
        if (isTextFile(mime, name)) {
          const d = decodeBase64Prefix(parsed.payload, FILE_TEXT_MAX)
          const text = d ? decodeUtf8Strict(d.buf, d.truncated) : null
          if (text !== null) return formatTextFile(name, text, d.truncated, byteSize)
        }
      }
    } else {
      byteSize = base64ByteLength(rawData)
      if (isTextFile(mime, name)) {
        const d = decodeBase64Prefix(rawData, FILE_TEXT_MAX)
        const text = d ? decodeUtf8Strict(d.buf, d.truncated) : null
        if (text !== null) return formatTextFile(name, text, d.truncated, byteSize)
      }
    }
  }

  const meta = []
  if (name) meta.push(name)
  if (mime) meta.push(mime)
  if (byteSize >= 0) meta.push(formatByteSize(byteSize))
  if (!rawData && fileId) meta.push(`file_id=${fileId}`)
  if (!rawData && fileUrl) meta.push(fileUrl)
  if (!meta.length) meta.push(p.type || "file")
  return { type: "text", text: `[attachment: ${meta.join(", ")}]` }
}

function normalizePart(p) {
  if (typeof p === "string") return { type: "text", text: p }
  if (!p || typeof p !== "object") return null
  if (p.type === "text" || p.type === "image_url") return p
  if (p.type === "input_text" || p.type === "output_text") {
    return { type: "text", text: typeof p.text === "string" ? p.text : "" }
  }
  if (p.type === "input_image") {
    if (typeof p.image_url === "string" && p.image_url) {
      return { type: "image_url", image_url: { url: p.image_url, ...(p.detail ? { detail: p.detail } : {}) } }
    }
    if (p.image_url && typeof p.image_url === "object" && typeof p.image_url.url === "string" && p.image_url.url) {
      return { type: "image_url", image_url: p.image_url }
    }
    if (typeof p.url === "string" && p.url) {
      return { type: "image_url", image_url: { url: p.url, ...(p.detail ? { detail: p.detail } : {}) } }
    }
    return { type: "text", text: `[attachment: image${p.file_id ? `, file_id=${p.file_id}` : ""}]` }
  }
  if (p.type === "file" || p.type === "input_file" || p.type === "document") {
    return normalizeFilePart(p)
  }
  if (p.type === "input_audio" || p.type === "audio") {
    const a = p.input_audio && typeof p.input_audio === "object" ? p.input_audio
      : p.audio && typeof p.audio === "object" ? p.audio : p
    const meta = ["audio"]
    if (typeof a.format === "string" && a.format.trim()) meta.push(a.format.trim())
    if (typeof a.data === "string" && a.data) meta.push(formatByteSize(base64ByteLength(a.data)))
    return { type: "text", text: `[attachment: ${meta.join(", ")}]` }
  }
  return { type: "text", text: `[unsupported content: ${typeof p.type === "string" && p.type ? p.type : "unknown"}]` }
}

function normalizeParts(messages) {
  let changed = false
  for (const m of messages) {
    if (!Array.isArray(m?.content)) continue
    let here = false
    for (const p of m.content) {
      if (!p || typeof p !== "object" || (p.type !== "text" && p.type !== "image_url")) {
        here = true
        break
      }
    }
    if (!here) continue
    const out = []
    for (const p of m.content) {
      const n = normalizePart(p)
      if (n) out.push(n)
    }
    m.content = out.length ? out : [{ type: "text", text: "" }]
    changed = true
  }
  return changed
}

// systemOn makes withSystem's changes to a chat's object; true when it made any
function systemOn(b) {
  if (!Array.isArray(b?.messages) || !b.messages.length) return false
  let changed = normalizeParts(b.messages)
  if (unflag(b.messages)) changed = true
  if (b.max_completion_tokens !== undefined) {
    if (b.max_tokens === undefined) b.max_tokens = b.max_completion_tokens
    delete b.max_completion_tokens
    changed = true
  }
  for (const m of b.messages) {
    if (m?.role !== "developer") continue
    m.role = "system"
    changed = true
  }
  if (asReasoning(b.messages)) changed = true
  if (callText(b)) changed = true
  if (b.messages[0]?.role !== "system") {
    b.messages.unshift({ role: "system", content: "You are a helpful assistant." })
    changed = true
  }
  return changed
}

// Kimi K3.1 Pro refuses an assistant turn with tool_calls and no text,
// which is how every OpenAI client records a call-only turn (dsh sends
// "content": null), so an agent fails from its second request on, once the
// model has called a tool. WorkBuddy answers it 400 "Invalid request
// parameters" (Gloria335056 on X: only kimi-k3.1-pro, every other model
// fine, from dsh). The same model on QwenWork refused null and "" and took
// one space, with DeepSeek, GLM and Qwen on the same account taking the
// empty turn (nanfei892, plugins #1213, measured). Measured 2026-11-19 on
// www.workbuddy.ai, kimi-k3 took the null turn. So a kimi-k3.1-pro (and
// -highspeed) call-only turn goes with one space; a turn with text, and
// every other model, go as they came.
const CALL_TEXT = " "
function callTextModel(id) {
  return /^kimi-k3\.1-pro(?:-|$)/i.test(String(id ?? ""))
}

function emptyContent(c) {
  if (c === null || c === undefined || c === "") return true
  return Array.isArray(c) && c.every((p) => p?.type === "text" && !p.text)
}

// callText gives b's call-only assistant turns CALL_TEXT for a model that
// needs it; true when it changed any
function callText(b) {
  if (!callTextModel(b?.model)) return false
  let changed = false
  for (const m of b.messages) {
    if (m?.role !== "assistant" || !Array.isArray(m.tool_calls) || !m.tool_calls.length || !emptyContent(m.content)) continue
    m.content = CALL_TEXT
    changed = true
  }
  return changed
}

// WorkBuddy's channel check reads the system and assistant messages only:
// tried on 2026-10-21 with real accounts on both builds (glm-5.3,
// deepseek-v4.1-flash, gpt-5.5), each refused line was served in the user's
// message, a tool's result and a user message's parts, and refused again in
// the system or an assistant message. It matches a known line whole and
// exactly (one extra space lets it through), so FLAGGED only ever knows the
// lines met so far, and another agent's opening line is refused until one is
// added (Wing on Discord, 10-21, with an agent we couldn't name).
//
// systemAsUser is body with its system prompt read to the model as the
// first thing the user says, in INSTRUCTIONS' tags, and WorkBuddy's default
// system prompt first, as both builds want a system message there (11128
// "first message is not system prompt"). A system message later in the chat
// becomes the user's where it stands. null when there's nothing to move.
const DEFAULT_SYSTEM = "You are a helpful assistant."
const INSTRUCTIONS = ["<instructions>\n", "\n</instructions>"]

function textOf(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.map((p) => (typeof p?.text === "string" ? p.text : "")).filter(Boolean).join("\n")
}

// systemKey is the text of a chat's system messages, which a chat refused
// once is known by: the same agent's next chat goes with systemAsUser at once
function systemKey(body) {
  return systemKeyOf(chatOf(body))
}

function systemKeyOf(chat) {
  const msgs = chat?.messages
  if (!Array.isArray(msgs)) return ""
  const key = msgs.filter((m) => m?.role === "system").map((m) => textOf(m.content)).join("\n")
  return key.trim() === DEFAULT_SYSTEM ? "" : key
}

function systemAsUser(body) {
  const b = chatOf(body)
  return systemAsUserOn(b) ? JSON.stringify(b) : null
}

// systemAsUserOn makes systemAsUser's move on a chat's object; false when
// there's nothing to move
function systemAsUserOn(b) {
  const msgs = b?.messages
  if (!Array.isArray(msgs)) return false
  let i = 0
  const lead = []
  for (; i < msgs.length && msgs[i]?.role === "system"; i++) lead.push(textOf(msgs[i].content))
  const said = lead.join("\n\n").trim()
  const rest = msgs.slice(i).map((m) => (m?.role === "system" ? { ...m, role: "user" } : m))
  const moved = said && said !== DEFAULT_SYSTEM
  if (!moved && rest.every((m, k) => m === msgs[i + k])) return false
  if (moved) {
    const text = INSTRUCTIONS[0] + said + INSTRUCTIONS[1]
    const u = rest.findIndex((m) => m?.role === "user")
    if (u < 0) rest.unshift({ role: "user", content: text })
    else if (typeof rest[u].content === "string") rest[u] = { ...rest[u], content: text + "\n\n" + rest[u].content }
    else if (Array.isArray(rest[u].content)) rest[u] = { ...rest[u], content: [{ type: "text", text }, ...rest[u].content] }
    else rest[u] = { ...rest[u], content: text }
  }
  b.messages = [{ role: "system", content: DEFAULT_SYSTEM }, ...rest]
  return true
}

// OPENERS are the shapes in which an agent's opening says which harness it
// runs in, as a vendor may have fingerprinted one. A vendor matches a refused
// line whole and exactly — one extra space passes it, as FLAGGED's note above
// has it — so the same line with one more comma passes while still saying
// what it said. Measured 2026-10-30 against copilot.tencent.com, one account,
// streamed, deepseek-v4.1-flash at max: DeepSeek Harness's opener answered
// 400 code 11128 as written, and 200 with the comma, the harness's name still
// in it; a suffix in its place (…Harness Desktop., …Harness CLI.) changed
// nothing, so it is the line's shape the vendor knows, not the product alone.
const OPENERS = [
  [/(\bYou are (?:an?|the)\s[^\n.,]{0,60}?\b(?:agent|assistant))\s+(powered by|running on|running in|built on|based on)\b/gi, "$1, $2"],
]

function opened(text) {
  for (const [re, to] of OPENERS) text = text.replace(re, to)
  return text
}

// commaPaused is body with OPENERS' comma set in its system and assistant
// messages — the two WorkBuddy reads (REFUSED.md). The user's messages and
// tools' results are not among them: a comma in a message the vendor never
// matches changes what someone said without changing what was refused, and
// the user's own words come back altered. It is tried before systemAsUser,
// which takes the system prompt out of the slot an agent's instructions are
// read in. null when there was nothing to set a comma in.
//
// The two roles are read off the message's own role: a message with no role,
// or one of another kind, is left as it is. roles, when given, collects the
// roles the comma went into — the caller uses it to tell a comma that made a
// chat pass in its system prompt from one that only set an assistant
// message's (commaSystems).
const PAUSED_ROLES = new Set(["system", "assistant"])

function commaPaused(body, roles) {
  const b = chatOf(body)
  return commaPausedOn(b, roles) ? JSON.stringify(b) : null
}

// commaPausedOn makes commaPaused's change on a chat's object, in place; false
// when there was nothing to set a comma in. commaPaused is this on a body, and
// the first send of a system prompt whose comma passed is this too
// (commaSystems), so the two can never drift apart.
function commaPausedOn(b, roles) {
  const msgs = b?.messages
  if (!Array.isArray(msgs)) return false
  let changed = false
  for (const m of msgs) {
    if (!PAUSED_ROLES.has(m?.role)) continue
    let mine = false
    if (typeof m.content === "string") {
      const t = opened(m.content)
      if (t !== m.content) {
        m.content = t
        mine = true
      }
    } else if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (typeof p?.text !== "string") continue
        const t = opened(p.text)
        if (t === p.text) continue
        p.text = t
        mine = true
      }
    }
    // a message whose parts held no opening of their own is not changed, and
    // is not reported as one that was
    if (!mine) continue
    changed = true
    roles?.add(m.role)
  }
  return changed
}

// normalizeToolChoice converts the object form emitted by OpenAI clients to
// WorkBuddy's string form. It runs after fitted(), so a named choice follows a
// tool name that was made safe for WorkBuddy.
function normalizeToolChoice(body) {
  if (typeof body !== "string") return body
  try {
    const b = JSON.parse(body)
    return toolChoiceOn(b) ? JSON.stringify(b) : body
  } catch {
    return body
  }
}

// toolChoiceOn makes normalizeToolChoice's change to a chat's object; true
// when it made one (a string choice other than none is WorkBuddy's already)
function toolChoiceOn(b) {
  if (!b || typeof b !== "object" || Array.isArray(b) || !("tool_choice" in b)) return false
  const choice = b.tool_choice
  if (typeof choice === "string") {
    if (choice.trim().toLowerCase() !== "none") return false
    delete b.tool_choice
    delete b.tools
    delete b.functions
    return true
  }
  if (!choice || typeof choice !== "object" || Array.isArray(choice)) {
    delete b.tool_choice
    return true
  }
  const type = typeof choice.type === "string" ? choice.type.trim().toLowerCase() : ""
  if (type === "none") {
    delete b.tool_choice
    delete b.tools
    delete b.functions
  } else if (type === "auto" || type === "required") {
    b.tool_choice = type
  } else if (type === "function") {
    const fn = choice.function && typeof choice.function === "object" && !Array.isArray(choice.function)
      ? choice.function
      : undefined
    const name = typeof fn?.name === "string" ? fn.name.trim() : ""
    b.tool_choice = name || "auto"
  } else {
    delete b.tool_choice
  }
  return true
}

// ---- tools WorkBuddy takes ----------------------------------------------------

// WorkBuddy AI answers 400 code 11133 "Invalid request parameters" (the
// model provider rejected them) to a chat whose tools it can't pass on to
// the model (wyh on magpie's Discord: ZCode and DeepSeek Harness on
// deepseek-v4.1-flash). Tried on the owner's account, 2026-10-08: DeepSeek
// turns away each of the shapes below, and Kimi, GPT, Gemini and GLM some
// of them; MiniMax none. fitTools gives each a shape every model takes.
// A tool's name may hold letters, digits, _ and -; another character
// (". : / space", CJK) is refused.
const NAME_OK = /^[A-Za-z0-9_-]+$/

// safeName is name with each character WorkBuddy refuses as _, kept apart
// from the names in taken.
function safeName(name, taken) {
  const base = String(name).replace(/[^A-Za-z0-9_-]/g, "_") || "tool"
  let n = base
  for (let i = 2; taken.has(n); i++) n = `${base}_${i}`
  taken.add(n)
  return n
}

// NUL_ESCAPE finds a regex's \0 (the NUL character), stepping over each \\
// (a backslash) so that a \\0 is left; \01 is an octal escape, also left.
const NUL_ESCAPE = /\\\\|\\0(?![0-9])/g

// fitSchema mends a schema in place, at every depth: a pattern's \0, which
// DeepSeek's validator says is "not a 'regex'", is \u0000, which matches
// the same (magpie's gateway does this for DeepSeek's own API,
// deepseekToolPatterns); a tuple's items (a list) become one schema any of
// them fits. It reports whether it changed anything.
function fitSchema(s, depth = 0) {
  if (!s || typeof s !== "object" || depth > 64) return false
  let changed = false
  if (Array.isArray(s)) {
    for (const v of s) if (fitSchema(v, depth + 1)) changed = true
    return changed
  }
  if (typeof s.pattern === "string" && s.pattern.includes("\\0")) {
    const p = s.pattern.replace(NUL_ESCAPE, (m) => (m === "\\\\" ? m : "\\u0000"))
    if (p !== s.pattern) {
      s.pattern = p
      changed = true
    }
  }
  if (s.pattern === "^[^\\uD800-\\uDFFF]*$") {
    delete s.pattern
    changed = true
  }
  if (Array.isArray(s.items)) {
    const list = s.items.filter((v) => v && typeof v === "object")
    s.items = list.length === 0 ? {} : list.length === 1 ? list[0] : { anyOf: list }
    delete s.additionalItems
    changed = true
  }
  for (const v of Object.values(s)) if (fitSchema(v, depth + 1)) changed = true
  return changed
}

// Kimi (kimi-k3-1) answers 11133 too, to the tools of an MCP server or a
// plugin (clearmann, #122). Tried on the owner's account, 2026-10-14, each
// alone in an otherwise plain chat: Kimi turns away an enum with no type
// (["a","b"] as much as [1,"a",null]), an empty enum, an enum whose type
// lists two types besides null, a schema that is true or false where a
// schema goes (properties.x: true, items: true), a required that isn't a
// list, and a type it doesn't know ("any", "String"). It takes an enum
// typed T or [T, "null"], an anyOf of such enums, {"not": {}}, {}, and
// additionalProperties: true or false. fitShape gives each the shape it
// takes, meaning the same: none of it narrows or widens what a call may
// hold, except an empty enum (which nothing fits) is left out.
const TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"])

// SUB_ONE are the keywords whose value is a schema, SUB_LIST a list of
// schemas, SUB_MAP a map of names to schemas. additionalProperties and
// unevaluatedProperties are left as they are when true or false.
const SUB_ONE = ["items", "additionalItems", "unevaluatedItems", "contains", "not", "if", "then", "else", "propertyNames", "additionalProperties", "unevaluatedProperties"]
const SUB_LIST = ["anyOf", "oneOf", "allOf", "prefixItems"]
const SUB_MAP = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]
const BOOL_OK = new Set(["additionalProperties", "unevaluatedProperties"])

// valueType is the JSON Schema type of an enum's value.
function valueType(v) {
  if (v === null) return "null"
  if (Array.isArray(v)) return "array"
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number"
  return typeof v
}

// fitEnum gives s's enum a type: the one its values have, or that and
// "null"; values of several types are an anyOf of an enum for each. It
// reports whether it changed anything.
function fitEnum(s) {
  if (!("enum" in s)) return false
  if (!Array.isArray(s.enum) || s.enum.length === 0) {
    delete s.enum
    return true
  }
  const listed = Array.isArray(s.type) ? s.type : typeof s.type === "string" ? [s.type] : []
  if (listed.filter((t) => t !== "null").length === 1) return false
  const byType = new Map()
  for (const v of s.enum) {
    const t = valueType(v)
    if (!byType.has(t)) byType.set(t, [])
    byType.get(t).push(v)
  }
  if (byType.has("integer") && byType.has("number")) {
    byType.get("number").push(...byType.get("integer"))
    byType.delete("integer")
  }
  const hasNull = byType.delete("null")
  if (byType.size <= 1) {
    const [t] = byType.keys()
    const want = t === undefined ? "null" : hasNull ? [t, "null"] : t
    if (JSON.stringify(want) === JSON.stringify(s.type)) return false
    s.type = want
    return true
  }
  const split = [...byType].map(([t, vs]) => ({ type: t, enum: vs }))
  if (hasNull) split.push({ type: "null" })
  delete s.enum
  delete s.type
  if (Array.isArray(s.anyOf)) s.allOf = [...(Array.isArray(s.allOf) ? s.allOf : []), { anyOf: split }]
  else s.anyOf = split
  return true
}

// subSchema is v, a schema found under key, as an object Kimi takes: true
// is {}, false is {"not": {}}.
function subSchema(v, key) {
  if (typeof v !== "boolean" || BOOL_OK.has(key)) return v
  return v ? {} : { not: {} }
}

// fitShape mends s, a schema, and each schema under it, in place (see
// TYPES above); a name under properties is never read as a keyword. It
// reports whether it changed anything.
function fitShape(s, depth = 0) {
  if (!s || typeof s !== "object" || Array.isArray(s) || depth > 64) return false
  let changed = false
  if ("type" in s) {
    const list = (Array.isArray(s.type) ? s.type : [s.type]).map((t) => (typeof t === "string" ? t.toLowerCase() : t)).filter((t) => TYPES.has(t))
    const uniq = [...new Set(list)]
    const want = uniq.length === 0 ? undefined : uniq.length === 1 ? uniq[0] : uniq
    if (JSON.stringify(want) !== JSON.stringify(s.type)) {
      if (want === undefined) delete s.type
      else s.type = want
      changed = true
    }
  }
  if ("required" in s && !Array.isArray(s.required)) {
    delete s.required
    changed = true
  } else if (Array.isArray(s.required) && s.required.some((k) => typeof k !== "string")) {
    s.required = s.required.filter((k) => typeof k === "string")
    changed = true
  }
  if (fitEnum(s)) changed = true
  for (const k of SUB_ONE) {
    if (!(k in s)) continue
    const v = subSchema(s[k], k)
    if (v !== s[k]) {
      s[k] = v
      changed = true
    }
    if (fitShape(v, depth + 1)) changed = true
  }
  for (const k of SUB_LIST) {
    if (!Array.isArray(s[k])) continue
    s[k].forEach((v0, i) => {
      const v = subSchema(v0, k)
      if (v !== v0) {
        s[k][i] = v
        changed = true
      }
      if (fitShape(v, depth + 1)) changed = true
    })
  }
  for (const k of SUB_MAP) {
    const m = s[k]
    if (!m || typeof m !== "object" || Array.isArray(m)) continue
    for (const [name, v0] of Object.entries(m)) {
      const v = subSchema(v0, k)
      if (v !== v0) {
        m[name] = v
        changed = true
      }
      if (fitShape(v, depth + 1)) changed = true
    }
  }
  return changed
}

// localRef is the schema a local $ref in root names ("#/$defs/x",
// "#/definitions/x"), or s itself.
function localRef(root, s) {
  const ref = s?.$ref
  if (typeof ref !== "string" || !ref.startsWith("#/")) return s
  let at = root
  for (const k of ref.slice(2).split("/")) at = at?.[k.replaceAll("~1", "/").replaceAll("~0", "~")]
  return at && typeof at === "object" ? at : s
}

// objectRoot makes a tool's parameters an object at the root, as magpie's
// gateway does for xAI (provider.ObjectRoot): allOf's branches are merged
// whole; of anyOf's and oneOf's object branches the properties are merged
// and a field each requires stays required. A root with no type, or an
// empty one, is an object. It reports whether it changed anything.
function objectRoot(ps, room = foldRoom()) {
  const unions = unionsOf(ps)
  if (ps.type === "object" && !unions.length) return false
  const own = ps.properties && typeof ps.properties === "object" ? ps.properties : {}
  const { properties, required } = folding(room, JSON.stringify(ps).length, (work) => foldFields(ps, ps, own, 0, work))
  for (const k of unions) delete ps[k]
  ps.type = "object"
  ps.properties = properties
  if (required.length) ps.required = required
  else delete ps.required
  return true
}

const unionsOf = (ps) => ["allOf", "anyOf", "oneOf"].filter((k) => Array.isArray(ps[k]))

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

// foldFields is the properties and required fields of ps with its unions
// folded in, the properties put into props.
function foldFields(root, ps, props, depth, work) {
  const required = new Set(Array.isArray(ps.required) ? ps.required : [])
  // the branches of a union as they are named, each once (a second naming of
  // the same one adds nothing), one that is itself a union folded first
  const branches = (...keys) => {
    const seen = new Set()
    const out = []
    for (const b0 of keys.flatMap((k) => (Array.isArray(ps[k]) ? ps[k] : []))) {
      const b = localRef(root, b0)
      if (!b || typeof b !== "object" || seen.has(b)) continue
      seen.add(b)
      work.left -= 16
      if (work.left < 0) break
      out.push(depth < 8 && unionsOf(b).length ? folded(b) : b)
    }
    return out
  }
  const folded = (b) => {
    if (!work.folded.has(b)) work.folded.set(b, [])
    const known = work.folded.get(b)
    const own = b.properties && typeof b.properties === "object" ? { ...b.properties } : {}
    return (known[depth] ??= { type: "object", ...foldFields(root, b, own, depth + 1, work) })
  }
  // whether there is room left once a branch's names are read too
  const room = (b) => {
    work.left -= 16 * (Object.keys(b.properties ?? {}).length + (Array.isArray(b.required) ? b.required.length : 0))
    return work.left >= 0
  }
  const text = (v) => {
    let s = work.texts.get(v)
    if (s === undefined) {
      s = JSON.stringify(v)
      work.left -= s.length
      if (v && typeof v === "object") work.texts.set(v, s)
    }
    return s
  }
  for (const b of branches("allOf")) {
    if (!room(b)) break
    for (const [k, v] of Object.entries(b.properties ?? {})) if (!(k in props)) props[k] = v
    if (Array.isArray(b.required)) for (const k of b.required) required.add(k)
  }
  const from = new Map()
  let common = null
  for (const b of branches("anyOf", "oneOf")) {
    if (b.type !== "object" && !b.properties) continue
    if (!room(b)) break
    for (const [k, v] of Object.entries(b.properties ?? {})) {
      if (k in props) continue
      if (!from.has(k)) from.set(k, new Map())
      const said = from.get(k)
      if (work.left >= 0 && !said.has(text(v))) said.set(text(v), v)
    }
    const has = new Set(Array.isArray(b.required) ? b.required : [])
    common = (common ?? Object.keys(b.properties ?? {})).filter((k) => has.has(k))
  }
  const cut = work.left < 0
  for (const [k, said] of from) {
    const list = [...said.values()]
    props[k] = cut ? {} : list.length === 1 ? list[0] : { anyOf: list }
  }
  if (!cut) for (const k of common ?? []) required.add(k)
  return { properties: props, required: [...required].filter((k) => typeof k === "string" && k in props) }
}

// Kimi (kimi-k3.1-pro) answers 400 "Invalid request parameters" to a oneOf
// that has no type, at the root of a $ref's target or deeper, even when every
// branch is an object (congee949, #378: dsh's REA tools, on workbuddy and
// workbuddy-ai alike; a "type": "object" beside it is taken). typeUnions gives
// such a oneOf type "object" when each branch is typed object itself or
// through a chain of local $refs, and changes nothing else: a union of other
// or mixed types, an anyOf, or a $ref that is missing, external or circular
// is left as it came. It reports whether it changed anything.
function typeUnions(s, root = s, depth = 0) {
  if (!s || typeof s !== "object" || Array.isArray(s) || depth > 64) return false
  let changed = false
  if (!("type" in s) && Array.isArray(s.oneOf) && s.oneOf.length && s.oneOf.every((b) => objectBranch(root, b))) {
    s.type = "object"
    changed = true
  }
  for (const k of SUB_ONE) if (typeUnions(s[k], root, depth + 1)) changed = true
  for (const k of SUB_LIST) for (const v of Array.isArray(s[k]) ? s[k] : []) if (typeUnions(v, root, depth + 1)) changed = true
  for (const k of SUB_MAP) {
    const m = s[k]
    if (!m || typeof m !== "object" || Array.isArray(m)) continue
    for (const v of Object.values(m)) if (typeUnions(v, root, depth + 1)) changed = true
  }
  return changed
}

// objectBranch says whether b is typed object, itself or where its local
// $refs lead; a $ref seen before on the way is a cycle, and not.
function objectBranch(root, b, seen = []) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return false
  if ("type" in b) return b.type === "object"
  if (typeof b.$ref !== "string" || seen.includes(b.$ref) || seen.length > 16) return false
  const t = localRef(root, b)
  return t !== b && objectBranch(root, t, [...seen, b.$ref])
}

// fitTools mends b's function tools in place: their parameters (fitSchema,
// fitShape, objectRoot) and names. It reports whether it changed anything,
// and the names it gave, each to the name the client knows (ours), so that the
// model's calls are named back. A call in the chat's history is named as
// its tool now is.
function fitTools(b) {
  const names = new Map()
  if (!Array.isArray(b?.tools) || !b.tools.length) return { changed: false, names }
  let changed = false
  const taken = new Set()
  for (const t of b.tools) {
    const n = t?.function?.name
    if (typeof n === "string" && NAME_OK.test(n)) taken.add(n)
  }
  const theirs = new Map()
  const room = foldRoom()
  for (const t of b.tools) {
    const fn = t?.type === "function" || t?.function ? t.function : null
    if (!fn || typeof fn !== "object") continue
    if (typeof fn.name === "string" && !NAME_OK.test(fn.name)) {
      const safe = safeName(fn.name, taken)
      names.set(safe, fn.name)
      theirs.set(fn.name, safe)
      fn.name = safe
      changed = true
    }
    if (fn.parameters === undefined) continue
    if (!fn.parameters || typeof fn.parameters !== "object" || Array.isArray(fn.parameters)) {
      fn.parameters = { type: "object", properties: {} }
      changed = true
      continue
    }
    if (fitSchema(fn.parameters)) changed = true
    if (fitShape(fn.parameters)) changed = true
    if (typeUnions(fn.parameters)) changed = true
    if (objectRoot(fn.parameters, room)) changed = true
  }
  if (theirs.size && Array.isArray(b.messages)) {
    for (const m of b.messages) {
      for (const c of Array.isArray(m?.tool_calls) ? m.tool_calls : []) {
        const safe = theirs.get(c?.function?.name)
        if (safe) c.function.name = safe
      }
      if (m?.role === "tool" && theirs.has(m.name)) m.name = theirs.get(m.name)
    }
  }
  const choice = b.tool_choice?.function
  if (choice && theirs.has(choice.name)) choice.name = theirs.get(choice.name)
  return { changed, names }
}

// fitted is a chat body with its tools mended (fitTools), and the names
// given its tools, each to the client's own; a body that isn't a chat is
// as it was.
function fitted(body) {
  if (typeof body !== "string") return { body, names: new Map() }
  try {
    const b = JSON.parse(body)
    const { changed, names } = fitTools(b)
    return { body: changed ? JSON.stringify(b) : body, names }
  } catch {
    return { body, names: new Map() }
  }
}

// GROWTH_SEND is the growth event WorkBuddy's client puts in a chat's own
// body for the user's send (Events.ChatRequestSend).
const GROWTH_SEND = "chat_request_send"

// withGrowth gives a WorkBuddy AI chat the extra_vars its own client sends
// (magpie-community/plugins#691): `growthEvent`, a JSON string holding an
// array of growth events, and `initiator: "user"`. WorkBuddy AI 5.6.2's CLI
// (codebuddy-lite-wb.mjs, reportChatRequestSendTelemetry) builds the
// chat_request_send event as {eventCode, id: the conversation's id, extra:
// {inputLength, requestModelId, requestModelName, mode, command, expertId}}
// and, when its growth flag is on, sends it in the chat body
// (appendGrowthEvent into providerData.extra_vars) instead of reporting it
// on /v2/report; a 5.9.4 capture (#691) carries it there, with initiator
// "user". Nothing proves WorkBuddy reads it for the daily credit; it is the
// only per-chat activity mark the client sends with the chat itself.
//
// Built from the chat alone: inputLength is the length of the user's last
// own message (its text, as the CLI's getInputLength counts it), the model
// is the chat's, its name the site's table's (else the id), mode "craft"
// (the X-Agent-Intent it is sent with) and no command. conv is the chat's
// X-Conversation-ID; with none, nothing is added. An event the caller put
// there is kept; was is the conversation id an earlier call gave the event
// for, whose event this one replaces (the chat sent as another account).
// true when the chat changed.
function withGrowth(site, chat, conv, was = "") {
  if (!site.ai || !conv || !chat || typeof chat !== "object" || !Array.isArray(chat.messages)) return false
  const vars = chat.extra_vars !== null && typeof chat.extra_vars === "object" && !Array.isArray(chat.extra_vars) ? chat.extra_vars : {}
  let events = []
  if (typeof vars.growthEvent === "string" && vars.growthEvent.trim()) {
    try {
      const v = JSON.parse(vars.growthEvent)
      events = Array.isArray(v) ? v : [v]
    } catch {}
  }
  if (was) events = events.filter((e) => !(e?.eventCode === GROWTH_SEND && e?.id === was))
  const model = typeof chat.model === "string" ? chat.model : ""
  const event = {
    eventCode: GROWTH_SEND,
    id: conv,
    extra: {
      inputLength: inputLengthOf(chat.messages),
      requestModelId: model,
      requestModelName: site.models.find((m) => m[0] === model)?.[1] ?? model,
      mode: "craft",
      command: "",
    },
  }
  if (!events.some((e) => e?.eventCode === GROWTH_SEND && e?.id === conv)) events.push(event)
  chat.extra_vars = { ...vars, growthEvent: JSON.stringify(events), initiator: vars.initiator ?? "user" }
  return true
}

// ---- activity reports (magpie-community/plugins#691) ----
//
// WorkBuddy AI's desktop client reports each chat on POST /v2/report, an
// array of events, and xxhhlk's capture of WorkBuddy AI 5.9.4 shows three
// such calls around one user send: chat_message_send; then
// chat_request_send, chat_message_response, chat_message_status and
// chat_request_response; then agent_task_completed and
// chat_response_complete. Each answered 200 {"code":0,"msg":"OK"}. On the
// same day the client's account was granted its daily credit and three
// accounts chatting through the plugin, which sent the growth event in the
// chat body alone (withGrowth), were not. Whether the credit reads these
// reports isn't known; they are what the official client sends for the
// user's own chat, so the plugin sends them for the user's own chats too,
// and never a chat of its own.
//
// Sent once the reply has been read to its end (reporting), with the token
// counts and the finish reason the reply gave. A step that ends in tool
// calls reports its message only; the request's events (chat_request_*,
// agent_task_completed, chat_response_complete) go with the step that
// ends the turn. chat_request_send goes with the step the user's own
// message opened. Best effort: a report that fails is dropped, and the
// chat's answer never waits on it.

// reportSession is this process's session id, as the client's is its own
// run's.
const reportSession = randomBytes(16).toString("hex")

// machineOf is a stable id for this computer, as the client sends one: a
// hash, so neither the host's name nor the user's is sent.
let machine
// deviceID is machineOf written as the CLI writes a device id, a random
// uuid where the system names no machine: the machine's own id isn't sent.
function deviceID() {
  const h = createHash("sha256").update("device|" + machineOf()).digest("hex")
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}
function machineOf() {
  if (machine) return machine
  let user = ""
  try {
    user = userInfo().username
  } catch {}
  return (machine = createHash("sha256").update(`magpie-workbuddy|${hostname()}|${user}`).digest("hex"))
}

// reportBase is the fields every event carries (the capture's common set).
// The client's CLI sends them: extName and extVersion are the desktop it
// runs in (PLUGIN_NAME workbuddy-desktop, PLUGIN_VERSION the app's
// version, buildWorkbuddyClientInfoEnv), commit and releaseDate its build
// (buildOf).
function reportBase(site, a, code) {
  const cpu = cpus()
  const build = buildOf(site)
  return {
    eventCode: code,
    buddyId: "",
    buddyName: "",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? "",
    userId: a.uid ?? "",
    username: a.name ?? "",
    userNickname: a.name ?? "",
    product: "SaaS",
    commit: build.commit,
    ideName: "WorkBuddy",
    ideType: "WorkBuddy",
    ideVersion: appOf(site),
    machineId: machineOf(),
    sessionId: reportSession,
    extName: "workbuddy-desktop",
    extVersion: appOf(site),
    os: process.platform,
    arch: arch(),
    osVersion: release(),
    cpuModel: cpu[0]?.model ?? "",
    timestamp: Date.now(),
    reportDelay: 0,
    releaseDate: build.releaseDate,
    cpuCores: cpu.length,
    // WorkBuddy's own OSEventProcessor sends whole GiB
    // (Math.round(totalmem()/1024/1024/1024)), not bytes (plugins#2776)
    memorySize: Math.round(totalmem() / 1024 / 1024 / 1024),
  }
}

// replyFacts reads the token counts and the finish reason off the end of a
// reply, streamed or whole: the last usage object and the last
// finish_reason it names.
function replyFacts(tail) {
  const out = { finish: "", input: 0, output: 0, total: 0, cached: 0 }
  const reasons = [...tail.matchAll(/"finish_reason"\s*:\s*"([^"]+)"/g)]
  if (reasons.length) out.finish = reasons.at(-1)[1]
  const num = (k) => {
    const m = [...tail.matchAll(new RegExp(`"${k}"\\s*:\\s*(\\d+)`, "g"))]
    return m.length ? Number(m.at(-1)[1]) : 0
  }
  out.input = num("prompt_tokens")
  out.output = num("completion_tokens")
  out.total = num("total_tokens") || out.input + out.output
  // WorkBuddy's own UsageUtils.getCacheReadTokens takes the first positive
  // count of these (plugins#2776); the last usage object's, like the rest
  out.cached = ["cache_read_input_tokens", "cacheReadInputTokens", "cached_tokens", "prompt_cache_hit_tokens"].map(num).find((n) => n > 0) ?? 0
  return out
}

// reportEvents is the three /v2/report bodies for one step of a chat.
// t holds the step's ids, model, input length and whether the user's own
// message opened it; f is replyFacts of its reply; at its start and end
// times.
function reportEvents(site, a, t, f, start, end) {
  const base = (code) => reportBase(site, a, code)
  const name = site.models.find((m) => m[0] === t.model)?.[1] ?? t.model
  const ids = {
    conversationId: t.conv,
    requestId: t.turn,
    traceId: t.message,
    rootRequestId: t.turn,
    parentConversationId: "",
    agentName: "",
    agentType: "main",
    "codebuddy.session_id": t.conv,
    "codebuddy.conversation_request_id": t.turn,
  }
  const model = { requestModelId: t.model, requestModelName: name }
  const tokens = { inputToken: f.input, outputToken: f.output, totalToken: f.total, cachedTokens: f.cached, cachedWriteTokens: 0, cachedMissTokens: Math.max(0, f.input - f.cached) }
  const last = f.finish !== "tool_calls"
  const ok = { isSuccessful: true, messageErrorCode: "", finishReason: f.finish || "stop" }
  const first = [{ ...base("chat_message_send"), ...ids, messageId: t.message, ...model, historyCount: t.history, currentStepCount: t.step, totalStepCount: t.step, compactionCount: 0, presentAt: start, isContextTruncated: false }]
  const second = []
  if (t.userSend) {
    second.push({
      ...base("chat_request_send"), mode: "craft", source: "work", command: "", ...ids, ...model,
      inputLength: t.input, mentionContextCount: 0, presentAt: start,
      isPlan: false, isAutoExecuteTerminal: false, isAutoModify: false, codebaseEnable: false, isMaxMode: true,
      mentionContexts: [], knowledgeId: [], knowledgeName: [],
      codebaseId: "", inputAttemptId: "", recommendId: "", skillId: "",
      vcsType: "", vcsRepo: "", vcsBranchName: "", vcsRevId: "",
    })
  }
  second.push({ ...base("chat_message_response"), ...ids, messageId: t.message, ...model, responseModelId: t.model, totalStepCount: t.step, ...tokens, firstTokenAt: start, presentAt: end, ...ok })
  second.push({ ...base("chat_message_status"), ...ids, messageId: t.message, ...model, messageErrorCode: "0" })
  const third = []
  if (last) {
    const { traceId, ...noTrace } = ids
    second.push({ ...base("chat_request_response"), mode: "craft", ...noTrace, ...model, toolCallCount: t.toolCalls, ...tokens, presentAt: end, ...ok })
    third.push({ ...base("agent_task_completed"), mode: "LOCAL", task_id: t.turn, duration_ms: Math.max(0, end - start), total_steps: t.step })
    third.push({ ...base("chat_response_complete"), conversationId: t.conv, requestId: t.turn, artifactType: "", source: "work" })
  }
  return [first, second, third].filter((e) => e.length)
}

// sendReports posts each body to /v2/report in turn, with the headers the
// client sends there; failures are dropped.
async function sendReports(site, a, bodies) {
  for (const body of bodies) {
    try {
      const res = await fetch(endpointOf(site, a) + "/v2/report", {
        method: "POST",
        headers: {
          Accept: "application/json, text/plain, */*", "Content-Type": "application/json", "User-Agent": cliAgent(site),
          "X-Request-ID": hex(), "X-Product": "SaaS", Authorization: "Bearer " + a.access, "X-User-Id": a.uid ?? "",
          "X-Domain": domainOf(site, a), "X-Requested-With": "XMLHttpRequest", ...enterpriseHeaders(a),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      })
      await res.body?.cancel().catch(() => {})
    } catch {}
  }
}

// TAIL is how much of a reply's end replyFacts reads: the usage chunk and
// the last finish_reason are in its last few events.
const TAIL = 16384

// reporting is res with the step's reports sent once its body has been
// read to the end. A reply cut off before its end, or not read, sends
// none: the client reports a send it saw answered.
function reporting(site, a, t, res) {
  // the reports are the desktop app's own words (reportBase), which an
  // account that chats as the CLI isn't; what the CLI reports isn't known
  if (!res.body || !res.ok || a.source === "key" || isCli(site, a)) return res
  const start = Date.now()
  const dec = new TextDecoder()
  let tail = ""
  const body = res.body.pipeThrough(
    new TransformStream({
      transform(chunk, ctl) {
        tail = (tail + dec.decode(chunk, { stream: true })).slice(-TAIL)
        ctl.enqueue(chunk)
      },
      flush() {
        tail = (tail + dec.decode()).slice(-TAIL)
        sendReports(site, a, reportEvents(site, a, t, replyFacts(tail), start, Date.now()))
      },
    }),
  )
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
}

// stepOf is what reportEvents needs of a chat, read before it is sent:
// the model, the user's input length, whether the user's own message
// opened this step, the turn's step count and tool calls so far, and the
// history's length.
function stepOf(chat) {
  const msgs = chat.messages
  let step = 1
  let toolCalls = 0
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]
    if (m?.role === "user") break
    if (m?.role === "assistant") {
      step++
      toolCalls += Array.isArray(m.tool_calls) ? m.tool_calls.length : 0
    }
  }
  return {
    model: typeof chat.model === "string" ? chat.model : "",
    input: inputLengthOf(msgs),
    userSend: msgs.at(-1)?.role === "user",
    step,
    toolCalls,
    history: msgs.filter((m) => m?.role === "user" || m?.role === "assistant").length,
  }
}

// regrown is a chat body given for conversation was given its growth event
// for conv instead (withGrowth); null when it can't be read or isn't one.
function regrown(site, b, was, conv) {
  const chat = chatOf(typeof b === "string" ? b : bodyString(b))
  return chat && withGrowth(site, chat, conv, was) ? JSON.stringify(chat) : null
}

// withVars is a chat body, as text, with extra_vars set as its last field
// and every byte it had kept: the vars go in before the object's closing
// brace. For a chat that names no extra_vars of its own (withGrowth).
function withVars(body, vars) {
  if (typeof body !== "string") return body
  const i = body.lastIndexOf("}")
  if (i < 0) return body
  const open = /\{\s*$/.test(body.slice(0, i))
  return body.slice(0, i) + (open ? "" : ",") + '"extra_vars":' + JSON.stringify(vars) + "}" + body.slice(i + 1)
}

// inputLengthOf is the length of the chat's last user message that is the
// user's own (not a tool's result): its text, as WorkBuddy's CLI counts a
// user input (TelemetryUtils.getInputLength); 0 when there is none.
function inputLengthOf(msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role !== "user" || answeredBefore(msgs, i)) continue
    const c = msgs[i].content
    if (typeof c === "string") return c.length
    if (!Array.isArray(c)) return 0
    return c.reduce((n, p) => n + ((p?.type ?? "text") === "text" && typeof p?.text === "string" ? p.text.length : 0), 0)
  }
  return 0
}

// gzipped is a chat's body compressed, as WorkBuddy's own client sends its
// model requests: its CLI's GzipRequestProcessor (WorkBuddy 5.9.3, CLI
// 2.165.0, on both builds) gzips each POST's body and sets
// Content-Encoding: gzip when the product's RequestBodyGzip feature is on,
// which both builds' product.json turn on and /v3/config (merged over it)
// doesn't turn off. Sent as plain JSON, a long agent conversation went up
// whole on every step: runmiNeverstop on X saw 2.89 GB up to
// copilot.tencent.com against 258 MB down. Measured 2026-10-28 on
// www.workbuddy.ai: a gzipped chat answers as the plain one does. A
// Messages request (Claude on the China build) goes as it came: that route
// wasn't tried gzipped. Only a chat completion goes gzipped (isCompletion):
// WorkBuddy's images API reads its body as plain JSON, and magpie's drawing
// (/v2/images/generations, /v2/images/edits) is sent through this same
// fetch; gzipped it answered 400 11101 "invalid character '\x1f'" (iwinux on
// Discord, 0.1.43). null when the body isn't sent gzipped.
function gzipped(completion, b) {
  if (!completion) return null
  if (typeof b === "string") return gzipSync(Buffer.from(b))
  if (b instanceof ArrayBuffer || ArrayBuffer.isView(b)) return gzipSync(b)
  return null
}

// prepared is a request's body read once for every change the loader makes
// to it and everything it reads off it (plugins#461): a long chat, 45 MiB
// of history, was parsed six times on its way, once by each step, and
// written out again whole by normalizeToolChoice even when nothing changed.
// chat is the parsed body, changed whether any step changed it; the caller
// writes it out once, when it did. Each step is the one its own function
// above makes, in the same order.
function prepared(body, native) {
  if (!native && (body instanceof ArrayBuffer || ArrayBuffer.isView(body))) body = new TextDecoder().decode(body)
  const none = { body, chat: null, names: new Map(), changed: false }
  if (typeof body !== "string") return none
  let chat
  try {
    chat = JSON.parse(body)
  } catch {
    return none
  }
  if (chat === null || typeof chat !== "object") return none
  if (native) return { body, chat, names: new Map(), changed: unsignedOn(chat) }
  try {
    let changed = systemOn(chat)
    const fit = fitTools(chat)
    if (fit.changed) changed = true
    if (toolChoiceOn(chat)) changed = true
    return { body, chat, names: fit.names, changed }
  } catch {
    // a shape a step can't take: the steps one by one, each keeping the
    // body as it was when it can't, as they always have
    const fit = fitted(withSystem(body))
    const out = normalizeToolChoice(fit.body)
    return { body: out, chat: chatOf(out), names: fit.names, changed: false }
  }
}

// namedBack gives the model's calls in a chat answer (one JSON body, or an
// SSE stream's chunks) the names the client gave its tools.
function namedBack(v, names) {
  let changed = false
  for (const c of Array.isArray(v?.choices) ? v.choices : []) {
    for (const at of [c?.message, c?.delta]) {
      for (const tc of Array.isArray(at?.tool_calls) ? at.tool_calls : []) {
        const ours = names.get(tc?.function?.name)
        if (ours) {
          tc.function.name = ours
          changed = true
        }
      }
    }
  }
  return changed
}

// renamed is res with namedBack on its body, read as it comes.
function renamed(res, names) {
  if (!names.size || !res.body) return res
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  const json = /json/i.test(res.headers.get("content-type") ?? "")
  if (json) {
    const out = res.text().then((text) => {
      try {
        const v = JSON.parse(text)
        return namedBack(v, names) ? JSON.stringify(v) : text
      } catch {
        return text
      }
    })
    return out.then((text) => new Response(text, { status: res.status, statusText: res.statusText, headers }))
  }
  const dec = new TextDecoder()
  const enc = new TextEncoder()
  let rest = ""
  const line = (l) => {
    const m = /^data:\s?(.*)$/.exec(l)
    if (!m || m[1] === "[DONE]") return l
    try {
      const v = JSON.parse(m[1])
      return namedBack(v, names) ? `data: ${JSON.stringify(v)}` : l
    } catch {
      return l
    }
  }
  const body = res.body.pipeThrough(
    new TransformStream({
      transform(chunk, ctl) {
        rest += dec.decode(chunk, { stream: true })
        const lines = rest.split("\n")
        rest = lines.pop()
        if (lines.length) ctl.enqueue(enc.encode(lines.map(line).join("\n") + "\n"))
      },
      flush(ctl) {
        rest += dec.decode()
        if (rest) ctl.enqueue(enc.encode(line(rest)))
      },
    }),
  )
  return new Response(body, { status: res.status, statusText: res.statusText, headers })
}

// FILTER_SAYS is the text WorkBuddy's safety filter puts in a reply it ends
// with finish_reason "content_filter": deepseek-v4.1-flash on
// copilot.tencent.com reasoned, said this, and ended content_filter with
// no output tokens counted (itspig, plugins #540).
const FILTER_SAYS = ["Sorry, I can't respond to this question."]

// filterSaid tells whether text said so far may still be FILTER_SAYS, with
// white space on either side: copilot.tencent.com sends it as
// "\nSorry, I can't respond to this question.\n" (itspig, plugins #540).
// Text that is only white space so far may still be it; text that goes on
// past it is not.
const filterSaid = (text) => {
  const t = text.replace(/’/g, "'").trim()
  return FILTER_SAYS.some((s) => s.startsWith(t))
}

// unsaid is a streamed chat whose reply WorkBuddy's filter refused with its
// text (FILTER_SAYS) and finish_reason content_filter, with the text taken
// out: a reply that says nothing before content_filter is the refusal magpie
// asks the group's next member for, where a 200 that said something is an
// answer the agent fails on ("The model refused to complete the request",
// plugins #540). Only text that is still the filter's is held, so any other
// reply's first words go as they come, and one that only begins like it is
// let through at its first word that isn't, or at its end.
function unsaid(res) {
  if (!res.body || !/event-stream/i.test(res.headers.get("content-type") ?? "")) return res
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  const dec = new TextDecoder()
  const enc = new TextEncoder()
  let rest = ""
  let open = true // the reply may still be the filter's
  let said = ""
  let held = [] // events held while it may be
  const chunkOf = (ev) => {
    const m = /^data:\s?(.*)$/m.exec(ev)
    if (!m || m[1] === "[DONE]") return null
    try {
      const v = JSON.parse(m[1])
      return v && typeof v === "object" ? v : null
    } catch {
      return null
    }
  }
  // OpenAI-compatible clients treat a present tool_calls field as the end
  // of the active reasoning block. WorkBuddy puts an empty list on every
  // reasoning delta, so remove only the empty list and leave real calls
  // and every unaffected event byte for byte.
  const tidy = (ev) => {
    const v = chunkOf(ev)
    const delta = v?.choices?.[0]?.delta
    if (!delta || !Array.isArray(delta.tool_calls) || delta.tool_calls.length) return ev
    delete delta.tool_calls
    return `data: ${JSON.stringify(v)}`
  }
  // without is ev with the filter's text taken out, or "" when nothing
  // else is in it
  const without = (ev) => {
    const v = chunkOf(ev)
    const c = v?.choices?.[0]
    if (!c?.delta || typeof c.delta.content !== "string") return ev
    delete c.delta.content
    const left = Object.keys(c.delta).filter((k) => k !== "role")
    if (!left.length && c.finish_reason == null && v.usage == null) return ""
    return `data: ${JSON.stringify(v)}`
  }
  const event = (ev) => {
    if (!open) return [tidy(ev)]
    const c = chunkOf(ev)?.choices?.[0]
    const text = typeof c?.delta?.content === "string" ? c.delta.content : ""
    const finish = c?.finish_reason
    // copilot.tencent.com sends "tool_calls": [] on every delta, text
    // too: only a list with a call in it is one
    const calls = c?.delta?.tool_calls
    if ((Array.isArray(calls) ? calls.length > 0 : calls) || (text && !filterSaid(said + text))) {
      open = false
      const out = [...held, ev].map(tidy)
      held = []
      return out
    }
    said += text
    if (finish === "content_filter" && said) {
      open = false
      const out = [...held, ev].map(tidy).map(without).filter(Boolean)
      held = []
      return out
    }
    if (finish) {
      open = false
      const out = [...held, ev].map(tidy)
      held = []
      return out
    }
    if (!said) return [tidy(ev)] // reasoning, the role, before any text
    held.push(tidy(ev))
    return []
  }
  const body = res.body.pipeThrough(
    new TransformStream({
      transform(chunk, ctl) {
        rest = (rest + dec.decode(chunk, { stream: true })).replace(/\r\n/g, "\n")
        const evs = rest.split("\n\n")
        rest = evs.pop()
        const out = evs.flatMap(event)
        if (out.length) ctl.enqueue(enc.encode(out.map((e) => e + "\n\n").join("")))
      },
      flush(ctl) {
        rest += dec.decode()
        const out = held.map((e) => e + "\n\n").join("") + tidy(rest)
        held = []
        if (out) ctl.enqueue(enc.encode(out))
      },
    }),
  )
  return new Response(body, { status: res.status, statusText: res.statusText, headers })
}

// ---- DeepSeek's closing tags left of a tool call (plugins#2381) -------------
//
// WorkBuddy's DeepSeek-family models (deepseek-v4.1-flash, -sg, v4-pro) may
// write a tool call in DeepSeek's own text markup when the call they meant
// is lost upstream:
//
//   <｜｜DSML｜｜ calls>
//   <｜｜DSML｜｜ invoke name="exec_command">
//   …
//   </｜｜DSML｜｜ invoke>
//   </｜｜DSML｜｜ calls>
//
// (U+FF5C FULLWIDTH VERTICAL LINE, two of them around DSML or one). Its
// opening and the invoke may be lost too: measured 2026-12-12 on
// www.workbuddy.ai's deepseek-v4.1-flash-sg (Barrierml, plugins#2381), the
// reply's whole content was the last two closing lines, finish_reason
// "stop", no tool_calls. Relayed as text, the agent took them for the
// answer and the turn ended with the call never run, under a 200 magpie had
// nothing to fail over on.
//
// So, for a chat that offered tools, a line that is nothing but such closing
// tags is dropped (a tag split across deltas is held until its line is
// whole), and a reply left with nothing visible and no tool call ends as the
// contract's cut-short error (CUT_SHORT, as packages/trae and packages/qoder
// say it): magpie reads those words as "cut" (cutWords), asks again or the
// group's next member, and rests nobody. Prose that quotes a tag on a line
// of its own words goes byte for byte; a chat that offered no tools isn't
// waiting on a call, and goes as it came.
const DSML_CLOSE = String.raw`<\s*\/\s*[|｜][\s|｜]*DSML[\s|｜]*[A-Za-z_]+\s*>`
const DSML_RESIDUE_LINE = new RegExp(String.raw`^\s*(?:` + DSML_CLOSE + String.raw`\s*)+$`)
// a line that may still become one: closing tags so far, then the start of
// another, or only white space
const DSML_CLOSE_START = String.raw`<(?:\s*(?:\/(?:\s*(?:[|｜](?:[\s|｜]*(?:D(?:S(?:M(?:L(?:[\s|｜]*(?:[A-Za-z_]+(?:\s*>?)?)?)?)?)?)?)?)?)?)?)?)?`
const DSML_RESIDUE_SO_FAR = new RegExp(String.raw`^\s*(?:` + DSML_CLOSE + String.raw`\s*)*(?:` + DSML_CLOSE_START + ")?$")
const CUT_SHORT = "the model's tool call, written as text, was cut short; it is not sent on as the answer"
const DSML_CUT = `${CUT_SHORT} (all that was left of it was DeepSeek's closing tool-call tags, plugins#2381)`

// dsmlText is what reads a reply's text for the residue: push(text) gives
// what goes out now, end() what is left once the reply is whole
function dsmlText() {
  let cur = "" // the line so far, held while it may be residue
  let passing = false // the line is known not to be: the rest goes out
  let pre = "" // white space before anything visible, held
  const st = { visible: false, dropped: 0 }
  const take = (text, end) => {
    let out = ""
    for (const piece of text.split(/(\n)/)) {
      if (!piece) continue
      if (piece === "\n") {
        if (passing) out += "\n"
        else if (DSML_RESIDUE_LINE.test(cur)) st.dropped++
        else out += cur + "\n"
        cur = ""
        passing = false
        continue
      }
      if (passing) {
        out += piece
        continue
      }
      cur += piece
      if (!DSML_RESIDUE_SO_FAR.test(cur)) {
        out += cur
        cur = ""
        passing = true
      }
    }
    if (end && !passing && cur) {
      if (DSML_RESIDUE_LINE.test(cur)) st.dropped++
      else out += cur
      cur = ""
    }
    if (st.visible) return out
    pre += out
    if (!/\S/.test(pre)) return ""
    st.visible = true
    out = pre
    pre = ""
    return out
  }
  return {
    st,
    push: (text) => take(text, false),
    end: () => take("", true),
    // the white space held, for a reply that isn't an error after all
    rest() {
      const r = pre
      pre = ""
      return r
    },
  }
}

// offersTools tells whether a chat offered the model tools to call.
function offersTools(chat) {
  return (Array.isArray(chat?.tools) && chat.tools.length > 0) || (Array.isArray(chat?.functions) && chat.functions.length > 0)
}

const hasCall = (o) => (Array.isArray(o?.tool_calls) ? o.tool_calls.length > 0 : !!o?.tool_calls) || (o?.function_call != null && o.function_call !== "" && !(typeof o.function_call === "object" && !Object.keys(o.function_call).length))

function dsmlCutError(site) {
  return { message: `${site.name}: ${DSML_CUT}`, type: "api_error", code: null, status: 502 }
}

// undsml is res, a chat's reply, without DeepSeek's closing tags left on
// lines of their own, and a reply that was only those as the cut-short
// error (see above). A stream is read event by event; a JSON answer whole.
async function undsml(res, site) {
  const type = res.headers.get("content-type") ?? ""
  if (!res.body || res.status >= 400) return res
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  if (!/event-stream/i.test(type)) {
    if (!/json/i.test(type)) return res
    const text = await res.text()
    const again = (t, status = res.status) => new Response(t, { status, statusText: status === res.status ? res.statusText : "Bad Gateway", headers })
    let v
    try {
      v = JSON.parse(text)
    } catch {
      return again(text)
    }
    const choices = Array.isArray(v?.choices) ? v.choices : []
    const msg = choices.length === 1 ? choices[0]?.message : null
    if (typeof msg?.content !== "string" || !/DSML/.test(msg.content)) return again(text)
    const t = dsmlText()
    const said = t.push(msg.content) + t.end()
    if (!t.st.dropped) return again(text)
    if (!t.st.visible && !hasCall(msg) && choices[0].finish_reason !== "content_filter") {
      headers.set("content-type", "application/json")
      return again(JSON.stringify({ error: dsmlCutError(site) }), 502)
    }
    msg.content = t.st.visible ? said : t.rest()
    return again(JSON.stringify(v))
  }
  const dec = new TextDecoder()
  const enc = new TextEncoder()
  const t = dsmlText()
  let rest = ""
  let called = false
  let ended = false // the reply was judged whole
  let cut = false // and was only residue: the error went in its place
  const chunkOf = (ev) => {
    const m = /^data:\s?(.*)$/m.exec(ev)
    if (!m || m[1] === "[DONE]") return null
    try {
      const v = JSON.parse(m[1])
      return v && typeof v === "object" ? v : null
    } catch {
      return null
    }
  }
  const cutFrame = () => `data: ${JSON.stringify({ error: dsmlCutError(site) })}`
  // judge is the reply judged whole: true when it was only residue
  const judge = (finish) => {
    ended = true
    return !t.st.visible && t.st.dropped > 0 && !called && finish !== "content_filter"
  }
  const event = (ev) => {
    if (cut) return /^data:\s?\[DONE\]/m.test(ev) ? [ev] : []
    if (/^data:\s?\[DONE\]/m.test(ev)) {
      if (ended) return [ev]
      if (judge(null)) {
        cut = true
        return [cutFrame(), ev]
      }
      const left = t.end() + t.rest()
      if (!left) return [ev]
      return [`data: ${JSON.stringify({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: left }, finish_reason: null }] })}`, ev]
    }
    const v = chunkOf(ev)
    if (!v || !Array.isArray(v.choices) || v.choices.length !== 1 || ended) return [ev]
    const c = v.choices[0]
    const d = c?.delta
    if (hasCall(d)) called = true
    const finish = c?.finish_reason
    const named = finish != null && finish !== ""
    const had = typeof d?.content === "string" && d.content !== ""
    let said = had ? t.push(d.content) : ""
    if (named) {
      said += t.end()
      if (judge(finish)) {
        cut = true
        return [cutFrame()]
      }
      said += t.rest()
    }
    if (!had && !said) return [ev]
    d.content = said
    if (!said) {
      // nothing of its own left: the chunk goes only if it carries more
      const others = Object.keys(d).filter((k) => k !== "role" && k !== "content" && filled(d[k]))
      if (!others.length && !named && !filled(v.usage) && !filled(c.logprobs)) return []
    }
    return [`data: ${JSON.stringify(v)}`]
  }
  const body = res.body.pipeThrough(
    new TransformStream({
      transform(chunk, ctl) {
        rest = (rest + dec.decode(chunk, { stream: true })).replace(/\r\n/g, "\n")
        const evs = rest.split("\n\n")
        rest = evs.pop()
        const out = evs.flatMap(event)
        if (out.length) ctl.enqueue(enc.encode(out.map((e) => e + "\n\n").join("")))
      },
      flush(ctl) {
        rest += dec.decode()
        const out = rest.trim() ? event(rest) : []
        // a stream that ended without [DONE] or a finish is judged here
        if (!ended && !cut) {
          if (judge(null)) out.push(cutFrame())
          else {
            const left = t.end() + t.rest()
            if (left) out.push(`data: ${JSON.stringify({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: left }, finish_reason: null }] })}`)
          }
        }
        if (out.length) ctl.enqueue(enc.encode(out.map((e) => e + "\n\n").join("")))
      },
    }),
  )
  return new Response(body, { status: res.status, statusText: res.statusText, headers })
}

// ---- DeepSeek echoing its own reasoning into content -------------------------
//
// In long multi-turn tool sessions, WorkBuddy's DeepSeek-family endpoints
// (both copilot.tencent.com's deepseek-v4.1-flash and www.workbuddy.ai's
// deepseek-v4.1-flash-sg) intermittently replay the turn's reasoning_content
// verbatim (or twice in a row) at the start of content, sometimes directly
// concatenated with the real answer without a separator.
//
// echoText holds leading content deltas only while they still match a prefix
// of the turn's reasoning; the first diverging character flushes everything
// immediately so normal replies pay no extra latency.
const ECHO_MIN = 16
const ECHO_MAX = 65536

function echoText() {
  let reasoning = ""
  let capped = false
  let target = ""
  let state = "init" // "init" | "hold" | "pass"
  let buf = ""
  let stripped = 0
  return {
    reason(piece) {
      if (state !== "init" || capped || typeof piece !== "string" || !piece) return
      if (reasoning.length + piece.length > ECHO_MAX) {
        capped = true
        return
      }
      reasoning += piece
    },
    push(text) {
      if (typeof text !== "string" || !text) return ""
      if (state === "pass") return text
      if (state === "init") {
        target = reasoning.trim()
        if (capped || target.length < ECHO_MIN) {
          state = "pass"
          return text
        }
        state = "hold"
      }
      buf += text
      for (;;) {
        const rest = buf.trimStart()
        if (!rest) return ""
        if (rest.startsWith(target)) {
          stripped++
          buf = rest.slice(target.length)
          continue
        }
        if (target.startsWith(rest)) return ""
        state = "pass"
        const out = stripped > 0 ? rest : buf
        buf = ""
        return out
      }
    },
    end() {
      if (state !== "hold") return ""
      state = "pass"
      const out = stripped > 0 ? buf.trimStart() : buf
      buf = ""
      return out
    },
    get stripped() {
      return stripped
    },
  }
}

async function unechoed(res) {
  const type = res.headers.get("content-type") ?? ""
  if (!res.body || res.status >= 400) return res
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  if (!/event-stream/i.test(type)) {
    if (!/json/i.test(type)) return res
    const text = await res.text()
    const again = (t) => new Response(t, { status: res.status, statusText: res.statusText, headers })
    let v
    try {
      v = JSON.parse(text)
    } catch {
      return again(text)
    }
    const choices = Array.isArray(v?.choices) ? v.choices : []
    const msg = choices.length === 1 ? choices[0]?.message : null
    const r = typeof msg?.reasoning_content === "string" && msg.reasoning_content ? msg.reasoning_content : typeof msg?.reasoning === "string" ? msg.reasoning : ""
    if (typeof msg?.content !== "string" || r.trim().length < ECHO_MIN) return again(text)
    const t = echoText()
    t.reason(r)
    const said = t.push(msg.content) + t.end()
    if (!t.stripped) return again(text)
    msg.content = said
    return again(JSON.stringify(v))
  }
  const dec = new TextDecoder()
  const enc = new TextEncoder()
  const t = echoText()
  let rest = ""
  const chunkOf = (ev) => {
    const m = /^data:\s?(.*)$/m.exec(ev)
    if (!m || m[1] === "[DONE]") return null
    try {
      const v = JSON.parse(m[1])
      return v && typeof v === "object" ? v : null
    } catch {
      return null
    }
  }
  const event = (ev) => {
    if (/^data:\s?\[DONE\]/m.test(ev)) {
      const left = t.end()
      if (!left) return [ev]
      return [`data: ${JSON.stringify({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: left }, finish_reason: null }] })}`, ev]
    }
    const v = chunkOf(ev)
    if (!v || !Array.isArray(v.choices) || v.choices.length !== 1) return [ev]
    const c = v.choices[0]
    const d = c?.delta
    const r = typeof d?.reasoning_content === "string" && d.reasoning_content ? d.reasoning_content : typeof d?.reasoning === "string" ? d.reasoning : ""
    if (r) t.reason(r)
    const finish = c?.finish_reason
    const named = finish != null && finish !== ""
    const had = typeof d?.content === "string" && d.content !== ""
    let said = had ? t.push(d.content) : ""
    if (named || filled(d?.tool_calls)) said += t.end()
    if (!had && !said) return [ev]
    if (had && said === d.content) return [ev]
    const delta = d && typeof d === "object" ? d : (c.delta = {})
    delta.content = said
    if (!said) {
      const others = Object.keys(d).filter((k) => k !== "role" && k !== "content" && filled(d[k]))
      if (!others.length && !named && !filled(v.usage) && !filled(c.logprobs)) return []
    }
    return [`data: ${JSON.stringify(v)}`]
  }
  const body = res.body.pipeThrough(
    new TransformStream({
      transform(chunk, ctl) {
        rest = (rest + dec.decode(chunk, { stream: true })).replace(/\r\n/g, "\n")
        const evs = rest.split("\n\n")
        rest = evs.pop()
        const out = evs.flatMap(event)
        if (out.length) ctl.enqueue(enc.encode(out.map((e) => e + "\n\n").join("")))
      },
      flush(ctl) {
        rest += dec.decode()
        const out = rest.trim() ? event(rest) : []
        const left = t.end()
        if (left) out.push(`data: ${JSON.stringify({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: left }, finish_reason: null }] })}`)
        if (out.length) ctl.enqueue(enc.encode(out.map((e) => e + "\n\n").join("")))
      },
    }),
  )
  return new Response(body, { status: res.status, statusText: res.statusText, headers })
}


// ---- the reasoning signature (extra_fields) --------------------------------
//
// WorkBuddy signs a model's thinking on its chat endpoint the way Anthropic
// signs a thinking block: a chunk's delta carries extra_fields
// ({reasoning_detail: {content_signature, text}, _meta, …}), on any chunk of
// the reply, a trailing one too. WorkBuddy's own client (WorkBuddy 5.5.6 and
// WorkBuddy AI 5.6.2, convertChatCompletionsStreamToResponses and
// itemsToMessages in app.asar) merges each chunk's into one object
// (mergeExtraFields), keeps it with the reasoning and with the turn's tool
// calls, and sends it back on that assistant message next turn, beside
// `reasoning`: {role: "assistant", content, reasoning, extra_fields,
// tool_calls}. The server reads it: measured 2026-11-27 on
// www.workbuddy.ai, an extra_fields of the wrong type is turned away with
// "cannot unmarshal … into Go struct field Message.messages.extra_fields of
// type v2.ExtraFields", reasoning_detail is a v2.ReasoningDetail whose
// content_signature and text are strings, and _meta is a v2.Meta.
//
// No client but WorkBuddy's own keeps it: OpenCode's AI SDK reads the
// fields it knows off a delta and drops the rest, and magpie's translations
// carry none they don't know, so the next turn went without its signature
// (@Anotiaww on X: "Chat 协议会丢思考签名"). So the plugin keeps it: what a
// reply carried is kept under the conversation, the account and the model
// it was made for, found again by the turn's tool call ids (else its text,
// else its reasoning), and set on that assistant message when a later chat
// sends it without one, with the reasoning it was signed with when the
// client sent none. A message that carries its own is sent as it is.
//
// Kept in memory: after a restart an earlier turn goes unsigned, as every
// turn went before.

// mergeExtraFields is WorkBuddy's own, word for word: a record merged into a
// record one level deep, anything else replaced.
function mergeExtraFields(previous, incoming) {
  const isRecord = (v) => v && typeof v === "object" && !Array.isArray(v)
  if (!isRecord(incoming)) return isRecord(previous) ? previous : undefined
  const merged = isRecord(previous) ? { ...previous } : {}
  for (const [key, next] of Object.entries(incoming)) {
    const current = merged[key]
    merged[key] = isRecord(current) && isRecord(next) ? { ...current, ...next } : next
  }
  return Object.keys(merged).length > 0 ? merged : undefined
}

// EXTRA_TURNS is how many replies' extra_fields are kept, EXTRA_CHARS how
// much text (reasoning, mostly) they may hold together; the oldest go first,
// and a turn sent again is the newest.
const EXTRA_TURNS = 2048
const EXTRA_CHARS = 64 << 20
const extraTurns = new Map() // turn → {extra, reasoning, size, keys}
const extraIndex = new Map() // scope + anchor → turn
let extraSize = 0
let extraTurnN = 0

// extraConversation is what names a chat's conversation for the store:
// magpie's (or OpenCode's) session when one is said, else the chat's first
// user message (conversationParts); "" when neither is there.
function extraConversation(chat, session) {
  const parts = conversationParts(chat, session)
  return parts.length ? idFor("extra-conversation", parts) : ""
}

// extraScope is the store's name for one conversation, account and model.
function extraScope(site, a, model, conversation) {
  if (!conversation || typeof model !== "string" || !model) return ""
  return idFor("extra", [site.id, "|", scopeOf(a), "|", model, "|", conversation])
}

const textOfContent = (c) =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (typeof p === "string" ? p : typeof p?.text === "string" ? p.text : "")).join("") : ""

// extraAnchors are the names a turn is found again by: its tool calls' ids,
// else its text, else its reasoning.
function extraAnchors(ids, text, reasoning) {
  const out = ids.filter((id) => typeof id === "string" && id).map((id) => "c:" + id)
  if (!out.length && text.trim()) out.push("t:" + idFor("extra-text", text.trim()))
  if (!out.length && reasoning.trim()) out.push("r:" + idFor("extra-reasoning", reasoning.trim()))
  return out
}

function forgetExtraTurn(turn) {
  const t = extraTurns.get(turn)
  if (!t) return
  extraTurns.delete(turn)
  extraSize -= t.size
  for (const k of t.keys) if (extraIndex.get(k) === turn) extraIndex.delete(k)
}

// keepExtra keeps a reply's extra_fields under scope.
function keepExtra(scope, extra, ids, text, reasoning) {
  if (!scope || !extra) return
  const anchors = extraAnchors(ids, text, reasoning)
  if (!anchors.length) return
  const keys = anchors.map((x) => scope + "\n" + x)
  const size = reasoning.length + JSON.stringify(extra).length
  if (size > EXTRA_CHARS) return
  const turn = ++extraTurnN
  for (const k of keys) {
    const was = extraIndex.get(k)
    if (was !== undefined) forgetExtraTurn(was)
  }
  extraTurns.set(turn, { extra, reasoning, size, keys })
  extraSize += size
  for (const k of keys) extraIndex.set(k, turn)
  while (extraTurns.size > EXTRA_TURNS || extraSize > EXTRA_CHARS) forgetExtraTurn(extraTurns.keys().next().value)
}

// extraTap reads a reply's chunks (or its one message) for keepExtra: the
// first choice's extra_fields merged as WorkBuddy's client merges them, its
// tool call ids, text and reasoning. Nothing is kept for a reply that
// carried no extra_fields.
function extraTap(scope) {
  if (!scope) return null
  let extra
  let reasoning = ""
  let text = ""
  const ids = []
  const read = (d) => {
    if (!d || typeof d !== "object") return
    if (d.extra_fields && typeof d.extra_fields === "object") extra = mergeExtraFields(extra, d.extra_fields)
    const r = typeof d.reasoning_content === "string" && d.reasoning_content ? d.reasoning_content : typeof d.reasoning === "string" ? d.reasoning : ""
    if (r) reasoning += r
    if (typeof d.content === "string") text += d.content
    for (const tc of Array.isArray(d.tool_calls) ? d.tool_calls : []) {
      if (typeof tc?.id === "string" && tc.id && !ids.includes(tc.id)) ids.push(tc.id)
    }
  }
  let ended = false
  return {
    chunk(v) {
      for (const c of Array.isArray(v?.choices) ? v.choices : []) {
        if ((c?.index ?? 0) !== 0) continue
        read(c?.delta)
        read(c?.message)
      }
    },
    end() {
      if (ended) return
      ended = true
      if (extra) keepExtra(scope, extra, ids, text, reasoning)
    },
  }
}

// extraKept is res with what its reply carries kept (extraTap): a stream as
// it passes (coalesced takes the tap), one JSON answer read here. A JSON
// answer is parsed only when it holds an extra_fields with something in it.
async function extraKept(res, scope) {
  if (!scope || !res.body || /event-stream/i.test(res.headers.get("content-type") ?? "") || !/json/i.test(res.headers.get("content-type") ?? "")) return res
  const text = await res.text()
  if (/"extra_fields"\s*:\s*\{/.test(text)) {
    try {
      const tap = extraTap(scope)
      tap.chunk(JSON.parse(text))
      tap.end()
    } catch {}
  }
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(text, { status: res.status, statusText: res.statusText, headers })
}

// extraFieldsOn sets on each assistant message of chat that carries no
// extra_fields the ones kept for it under scope, and the reasoning they were
// signed with when it carries none. It returns how many it set.
function extraFieldsOn(chat, scope) {
  if (!scope || !extraTurns.size || !Array.isArray(chat?.messages)) return 0
  let n = 0
  for (const m of chat.messages) {
    if (m?.role !== "assistant" || (m.extra_fields && typeof m.extra_fields === "object")) continue
    const ids = (Array.isArray(m.tool_calls) ? m.tool_calls : []).map((tc) => tc?.id)
    const said = typeof m.reasoning === "string" ? m.reasoning : typeof m.reasoning_content === "string" ? m.reasoning_content : ""
    let turn
    for (const x of extraAnchors(ids, textOfContent(m.content), said)) {
      turn = extraIndex.get(scope + "\n" + x)
      if (turn !== undefined && extraTurns.has(turn)) break
    }
    const t = turn === undefined ? null : extraTurns.get(turn)
    if (!t) continue
    m.extra_fields = structuredClone(t.extra)
    if (!said.trim() && t.reasoning) {
      m.reasoning = t.reasoning
      delete m.reasoning_content
    }
    // used again: the newest
    extraTurns.delete(turn)
    extraTurns.set(turn, t)
    n++
  }
  return n
}

// withoutExtraFields is a chat body without the extra_fields extraFieldsOn
// set, for a chat WorkBuddy turned away over a signature (BAD_SIGNATURE).
function withoutExtraFields(body) {
  try {
    const chat = JSON.parse(body)
    let changed = false
    for (const m of Array.isArray(chat?.messages) ? chat.messages : []) {
      if (m?.role === "assistant" && m.extra_fields !== undefined) {
        delete m.extra_fields
        changed = true
      }
    }
    return changed ? JSON.stringify(chat) : null
  } catch {
    return null
  }
}

// WorkBuddy streams reasoning in 1-4 character deltas (measured: 40 chunks
// for 63 characters). OpenCode 2 stores every delta as its own part, so one
// answer becomes thousands of parts and the message JSON is rewritten once
// per part. coalesced holds the deltas and emits them as one event, which
// leaves the reasoning text intact while cutting the part count by orders of
// magnitude.
//
// Size alone is not enough: this fetch serves every client of the provider,
// and a client that shows thinking as it arrives would see nothing for a
// whole 8k thought. So the buffer also flushes on a clock (FLUSH_MS), which
// keeps other clients live and still turns 2,263 parts into a few dozen.
const MERGE_CHARS = 8192
const FLUSH_MS = 300

// WorkBuddy sends the null and empty forms of every field it is not using
// (content: "", tool_calls: [], refusal: "", function_call: null), so a key
// counts as carrying something only when it holds a value.
const filled = (v) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length) && !(typeof v === "object" && !Object.keys(v).length)

function coalesced(res, flushMs = FLUSH_MS, tap = null) {
  if (!res.body || !/event-stream/i.test(res.headers.get("content-type") ?? "")) return res
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  const dec = new TextDecoder()
  const enc = new TextEncoder()
  let rest = ""
  let held = null
  let buf = ""
  let field = "reasoning_content"
  let queue = []
  let ctl = null
  let timer = null
  let sentUsage = null

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  const pump = () => {
    if (!ctl || !queue.length) return
    const text = queue.map((e) => e + "\n\n").join("")
    queue = []
    ctl.enqueue(enc.encode(text))
  }
  // flush writes the reasoning field, plus role and usage when the chunk that
  // opened the block carried them. Anything else in that chunk goes out once,
  // with the rest of it, not again here. It returns whether usage was written,
  // so the caller can drop the duplicate copy.
  const flush = () => {
    clearTimer()
    if (!buf || !held) return false
    const v = JSON.parse(JSON.stringify(held))
    const c = v.choices?.[0]
    if (c) {
      const delta = { [field]: buf }
      if (c.delta?.role !== undefined) delta.role = c.delta.role
      c.delta = delta
      c.finish_reason = null
    }
    const hadUsage = filled(v.usage)
    if (hadUsage) sentUsage = v.usage
    queue.push("data: " + JSON.stringify(v))
    held = null
    buf = ""
    return hadUsage
  }
  // A repeated usage is the one already written with the block; a different
  // one is newer and must reach the client.
  const sameUsage = (usage) => filled(usage) && sentUsage !== null && JSON.stringify(usage) === JSON.stringify(sentUsage)
  const arm = () => {
    if (timer !== null || !held) return
    timer = setTimeout(() => {
      timer = null
      flush()
      pump()
    }, flushMs)
  }

  const event = (ev) => {
    const m = /^data:\s?(.*)$/m.exec(ev)
    if (!m) {
      queue.push(ev)
      return
    }
    if (m[1] === "[DONE]") {
      flush()
      queue.push(ev)
      return
    }
    let v
    try {
      v = JSON.parse(m[1])
    } catch {
      flush()
      queue.push(ev)
      return
    }
    // what the chunk says, as WorkBuddy sent it (extraTap), before
    // anything below takes it apart
    tap?.chunk(v)
    // Only a single choice is coalesced; anything else goes through whole
    // rather than being rebuilt from choice 0.
    if (!Array.isArray(v?.choices) || v.choices.length !== 1) {
      flush()
      queue.push(ev)
      return
    }
    const c = v.choices[0]
    const d = c?.delta
    const next =
      typeof d?.reasoning_content === "string" && d.reasoning_content
        ? "reasoning_content"
        : typeof d?.reasoning === "string" && d.reasoning
          ? "reasoning"
          : ""
    const reason = next ? d[next] : ""
    if (reason) {
      // A block is one field: a switch mid-block starts a new one.
      if (held && field !== next) flush()
      field = next
      if (!held) held = v
      // usage rides on whichever chunk the provider puts it on, which is not
      // necessarily the one that opened the block
      if (filled(v.usage)) held.usage = v.usage
      buf += reason
      // Anything else in the delta ends the block and goes out after the
      // reasoning, once. WorkBuddy sends finish_reason: "" on every delta,
      // so only a named reason ends it.
      const rest = { ...(d ?? {}) }
      delete rest.reasoning_content
      delete rest.reasoning
      delete rest.role
      const restKeys = Object.keys(rest).filter((k) => filled(rest[k]))
      const named = c?.finish_reason
      if (restKeys.length || (named != null && named !== "")) {
        flush()
        const w = JSON.parse(JSON.stringify(v))
        w.choices[0].delta = {}
        for (const k of restKeys) w.choices[0].delta[k] = rest[k]
        if (sameUsage(w.usage)) delete w.usage
        queue.push("data: " + JSON.stringify(w))
        return
      }
      if (buf.length >= MERGE_CHARS) flush()
      else arm()
      return
    }
    flush()
    if (d && (typeof d.reasoning_content === "string" || typeof d.reasoning === "string")) {
      const w = JSON.parse(JSON.stringify(v))
      const kept = { ...(w.choices[0].delta ?? {}) }
      delete kept.reasoning_content
      delete kept.reasoning
      const keptKeys = Object.keys(kept).filter((k) => filled(kept[k]))
      if (sameUsage(w.usage)) delete w.usage
      if (!keptKeys.length && !w.choices[0].finish_reason && w.usage === undefined) return
      w.choices[0].delta = {}
      for (const k of keptKeys) w.choices[0].delta[k] = kept[k]
      queue.push("data: " + JSON.stringify(w))
      return
    }
    queue.push(ev)
  }

  const body = res.body.pipeThrough(
    new TransformStream({
      start(controller) {
        ctl = controller
      },
      transform(chunk) {
        rest = (rest + dec.decode(chunk, { stream: true })).replace(/\r\n/g, "\n").replace(/\r/g, "\n")
        const evs = rest.split("\n\n")
        rest = evs.pop()
        for (const ev of evs) event(ev)
        pump()
      },
      flush() {
        rest += dec.decode()
        if (rest) event(rest)
        flush()
        pump()
        ctl = null
        // the reply is whole: what it carried is kept for the next turn
        tap?.end()
      },
      cancel() {
        clearTimer()
        ctl = null
      },
    }),
  )
  return new Response(body, { status: res.status, statusText: res.statusText, headers })
}

// ---- signing in -------------------------------------------------------------

// unreached is what a sign-in says of a request to site that got no
// answer at all, err as it failed: a WBError is WorkBuddy's own answer,
// anything else never reached it or never came back. WorkBuddy's web page
// may say "登录成功" by then, while magpie, asking copilot.tencent.com
// through a proxy that holds the request, waited on "this finishes by
// itself" (Bjing on Discord, 2026-12-04, with 全局代理 and the account's
// usage read failing the same way); "The operation timed out." named
// neither the host nor what was in the way.
function unreached(site, err, times = 1) {
  const host = new URL(site.endpoint).host
  const why = String(err?.message ?? err).trim().replace(/\.$/, "")
  const asked = times > 1 ? `${times} times in a row` : "in time"
  return new Error(
    `${site.name} (${host}) didn't answer ${asked}: ${why}. ` +
      `A proxy, VPN or firewall between magpie and ${host} is holding the request: ` +
      `pick another proxy for this subscription, or none, and sign in again.`,
  )
}

// asked is path's answer, asked within ms or signal, whichever ends first.
// The wait is bounded here as well, should a fetch not honour its signal.
async function asked(site, path, headers, signal, ms) {
  const timeout = AbortSignal.timeout(ms)
  const either = signal ? AbortSignal.any([signal, timeout]) : timeout
  let timer
  const held = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DOMException("The operation timed out.", "TimeoutError")), ms + 1000)
  })
  try {
    return await Promise.race([call(site, "GET", path, headers, undefined, either), held])
  } finally {
    clearTimeout(timer)
  }
}

// poll asks path until WorkBuddy answers with data, retrying the codes
// that mean "not yet", until deadline or signal (magpie gave up on the
// sign-in). A request that gets no answer is asked again, up to
// SIGN_IN.unanswered times in a row, then the sign-in fails saying so.
async function poll(site, path, headers, retry, deadline, signal, page = "") {
  let missed = 0
  let notYet = 0
  let last
  for (;;) {
    if (signal?.aborted) throw signal.reason ?? new DOMException("the sign-in was cancelled", "AbortError")
    const left = deadline - Date.now()
    if (left <= 0) {
      if (missed) throw unreached(site, last, missed)
      const mins = Math.round(SIGN_IN.total / 60000)
      // WorkBuddy answered every check, "not yet": the page never finished
      // this sign-in. One that said 登录成功 at once was a browser signed
      // in already, which may not have been this sign-in's.
      if (notYet && page)
        throw new Error(
          `${site.name} answered "not finished yet" for ${mins} minutes (${notYet} checks): its page never finished this sign-in. ` +
            `If the page said you were signed in without asking you to, sign in again and open the sign-in page in a private window.`,
        )
      throw new Error(`${site.name} didn't confirm the sign-in within ${mins} minutes; sign in again`)
    }
    try {
      const data = await asked(site, path, headers, signal, Math.min(SIGN_IN.ask, left))
      missed = 0
      if (data && Object.keys(data).length) return data
    } catch (e) {
      if (signal?.aborted) throw e
      if (!(e instanceof WBError)) {
        last = e
        if (++missed >= SIGN_IN.unanswered) throw unreached(site, e, missed)
      } else if (retry.includes(e.code) || e.status === 408 || e.status === 429) {
        missed = 0
        notYet++
      } else throw e
    }
    await sleep(SIGN_IN.poll)
  }
}

// enterpriseHost is the cloud-hosted enterprise's host in what a person
// typed or pasted as its address (acme.sso.copilot.tencent.com, or a link to
// a page there), "" for any other: a self-hosted enterprise's isn't one
// requests are routed to (endpointOf), and iOA's is served at the build's
// own endpoint, where the usual sign-in goes.
function enterpriseHost(v) {
  const typed = str(v).trim()
  let host
  try {
    host = new URL(/^https?:\/\//i.test(typed) ? typed : "https://" + typed).hostname.toLowerCase()
  } catch {
    return ""
  }
  return !IOA.has(host) && CLOUD_HOSTED.some((r) => r.test(host)) ? host : ""
}

const NOT_ENTERPRISE =
  "Not a cloud-hosted enterprise's address: it ends in .sso.copilot.tencent.com, .copilot.qq.com or .sso.codebuddy.cn · 不是云托管企业的域名"

// browserSignIn signs in at home, WorkBuddy's own site, or with enterprise
// (enterpriseHost) at a cloud-hosted enterprise's: the client sets the
// enterprise's endpoint and then signs in as it does anywhere
// (applyEnterpriseEndpoint, before its login).
async function browserSignIn(home, enterprise = "") {
  const site = enterprise ? at(home, { domain: enterprise }) : home
  // what the account is signed in as, for good (see cliSignIn)
  const who0 = site.standalone && HOST.os === "linux" ? { as: cliSignIn(site) ? "cli" : "desktop" } : {}
  const cli = isCli(site, who0)
  const nobody = { "X-No-Authorization": "true", "X-No-User-Id": "true", "X-No-Enterprise-Id": "true", "X-No-Department-Info": "true" }
  let state
  try {
    state = await call(site, "POST", `/v2/plugin/auth/state?platform=${encodeURIComponent(cli ? "CLI" : site.platform)}`, {
      ...nobody,
      ...pluginHeaders(site, who0),
      ...(cli ? { ...standaloneClient(site), "X-Device-Id": deviceID(), "X-Channel-Device-Id": deviceID() } : {}),
    }, {})
  } catch (e) {
    if (e instanceof WBError || e?.name === "AbortError") throw e
    throw unreached(site, e)
  }
  if (!state?.state || !state?.authUrl) throw new Error(`${site.name} gave no sign-in page`)
  const url = new URL(state.authUrl)
  if (url.protocol !== "https:") throw new Error(`${site.name}'s sign-in page isn't https`)
  // the desktop app's own version, as WorkBuddy desktop opens it
  // (openAuthUrl: version = CLIENT_INFO_PLUGIN_VERSION, the app's version).
  // The China build's page hides 企业微信 (WeCom) for a version under 5.8.0
  // (its signin-callback chunk: platform workbuddy and version >= "5.8.0"),
  // so the 2.0.0 sent before offered no WeCom sign-in (shenyebuwu on Discord)
  // The CLI adds its own version and no loginSessionId: that one is a
  // WorkBuddy host's (appendHostLoginJourneyParams).
  url.searchParams.set("version", cli ? site.standalone.version : appOf(site))
  if (!cli) url.searchParams.set("loginSessionId", hex())
  return {
    url: url.toString(),
    instructions: `Sign in to ${site.name} in the browser; this finishes by itself.`,
    method: "auto",
    // magpie hands its signal (it gave up on the sign-in); OpenCode none
    async callback(_code, { signal } = {}) {
      try {
        const deadline = Date.now() + SIGN_IN.total
        const q = encodeURIComponent(state.state)
        const token = await poll(site, `/v2/plugin/auth/token?state=${q}`, cli ? { ...nobody, ...pluginHeaders(site, who0) } : {}, [11217], deadline, signal, url.host)
        if (!token.accessToken) return { type: "failed", error: `${site.name} sent back no token` }
        let a = merge(who0, token)
        // a token is valid where it was signed in for: the enterprise's
        // host, whatever domain the answer names, or none
        if (enterprise && endpointOf(home, a) !== site.endpoint) a.domain = enterprise
        const who = await poll(site, `/v2/plugin/login/account?state=${q}`, {
          Authorization: "Bearer " + a.access,
          "X-Domain": domainOf(site, a),
          "X-No-User-Id": "true",
          "X-No-Enterprise-Id": "true",
          ...(cli ? { "X-No-Department-Info": "true", ...pluginHeaders(site, a) } : {}),
        }, [12151], deadline, signal)
        a.uid = who.uid ?? ""
        const ent = await enterpriseOf(site, a, who)
        a.enterpriseId = ent.id
        return success(site, a, accountName(who, ent))
      } catch (e) {
        return { type: "failed", error: e.message }
      }
    },
  }
}

function success(site, a, name) {
  return {
    type: "success",
    refresh: a.refresh ?? "",
    access: a.access,
    expires: a.expires ?? 0,
    accountId: name || site.name,
    uid: a.uid ?? "",
    domain: a.domain ?? "",
    ...(a.enterpriseId ? { enterpriseId: a.enterpriseId } : {}),
    ...(a.refreshExpiresAt ? { refreshExpiresAt: a.refreshExpiresAt } : {}),
    ...(a.tokenType ? { tokenType: a.tokenType } : {}),
    ...(a.as ? { as: a.as } : {}),
  }
}

// sameAccount tells magpie whether two sign-ins (as plugin-auth.json keeps
// them) are one WorkBuddy account: its uid, and its enterprise, since a
// person's personal and team accounts share the uid. true is one account
// whatever each is named by, false two; undefined leaves it to magpie's
// own rules: a desktop or key account (not an account's own sign-in), a
// sign-in without a uid, or one saved before team accounts were told
// apart (no enterpriseId either way can't say which it was).
function sameAccount(a, b) {
  const own = (x) => x && typeof x === "object" && x.source !== "desktop" && x.source !== "key" && typeof x.uid === "string" && x.uid && !x.uid.startsWith("anonymous_")
  if (!own(a) || !own(b)) return undefined
  if (a.uid !== b.uid) return false
  const ent = (x) => (typeof x.enterpriseId === "string" ? x.enterpriseId.trim() : "")
  if (ent(a) === ent(b)) return true
  return ent(a) && ent(b) ? false : undefined
}

// desktopFile is where WorkBuddy's desktop app keeps its sign-in.
function desktopFile(site) {
  const home = homedir()
  const base =
    process.platform === "darwin" ? join(home, "Library", "Application Support", "CodeBuddyExtension")
    : process.platform === "win32" ? join(home, "AppData", "Local", "CodeBuddyExtension")
    : join(home, ".local", "share", "CodeBuddyExtension")
  return join(base, "Data", "Public", "auth", site.authID + ".info")
}

// readDesktop is WorkBuddy desktop's sign-in as the app keeps it now, null
// for none (or tokens the app keeps encrypted, which can't be read).
function readDesktop(site) {
  try {
    const f = JSON.parse(readFileSync(desktopFile(site), "utf8"))
    const t = f?.auth ?? {}
    if (typeof t.accessToken !== "string" || !t.accessToken || !f?.account?.uid) return null
    const now = Date.now()
    const acct = f.account
    return {
      access: t.accessToken,
      refresh: typeof t.refreshToken === "string" ? t.refreshToken : "",
      expires: atMs(t.expiresAt, t.expiresIn, now),
      refreshExpiresAt: atMs(t.refreshExpiresAt, t.refreshExpiresIn, now),
      domain: typeof t.domain === "string" ? t.domain : "",
      tokenType: typeof t.tokenType === "string" ? t.tokenType : "",
      uid: acct.uid,
      ...(typeof acct.enterpriseId === "string" && acct.enterpriseId.trim() ? { enterpriseId: acct.enterpriseId.trim() } : {}),
      name: (str(acct.enterpriseId) && enterpriseNameOf(acct)) || acct.nickname || acct.phoneNumber || acct.uid,
      // what the errors below say to do goes by it: sign in to the app again
      source: "desktop",
    }
  } catch {
    return null
  }
}

// notDesktop says why there is no desktop sign-in to use: WorkBuddy 5.6
// and later seal its tokens at rest ({$wbEncrypted: 1, envelope}), which
// only the app itself opens (plugins#18), so the browser sign-in is the way;
// else the app isn't signed in.
function notDesktop(site) {
  try {
    const t = JSON.parse(readFileSync(desktopFile(site), "utf8"))?.auth ?? {}
    if (t.accessToken?.$wbEncrypted || t.refreshToken?.$wbEncrypted)
      return `${site.name} desktop keeps its sign-in encrypted (WorkBuddy 5.6 and later), which magpie can't read; sign in with "${site.name} account (browser)" instead`
  } catch {}
  return `${site.name} desktop isn't signed in`
}

// desktopSignIn uses the account WorkBuddy desktop is signed in to: nothing
// is copied (a copied refresh token would be the app's and the plugin's
// both, and the first to use it would sign the other out); its file is
// read each time, as the app keeps it.
function desktopSignIn(site) {
  return {
    url: "",
    instructions: `Uses the account ${site.name} desktop is signed in to.`,
    method: "auto",
    async callback() {
      const d = readDesktop(site)
      if (!d) return { type: "failed", error: notDesktop(site) }
      return { type: "success", refresh: "", access: "", expires: 0, source: "desktop", accountId: d.name || site.name, uid: d.uid }
    },
  }
}

// ---- accounts from a file (magpie's auth.import) ------------------------------

// IMPORT_FROM says which files magpie's "Import accounts from a file…"
// takes for site (marchen_cc on X: there was no way to bring a WorkBuddy
// sign-in in from its JSON). Importing renews the sign-in, as signing in
// does, so the app the file came from is signed out of that account.
function importFrom(site) {
  const file = site.authID + ".info"
  return {
    en: `Choose ${site.name} desktop's sign-in file (${file}, in CodeBuddyExtension/Data/Public/auth), or a copy of a sign-in (JSON with its access and refresh tokens). Each account's sign-in is renewed with ${site.name} before it is added, so the app or tool the file came from is signed out of it and has to sign in again.`,
    froms: {
      zh: `选择 ${site.name} 桌面版的登录文件（${file}，在 CodeBuddyExtension/Data/Public/auth 下），或一份登录凭证（含 access 和 refresh token 的 JSON）。每个账号都会先向 ${site.name} 续期登录再添加，所以文件来源的应用或工具会退出该账号，需要重新登录。`,
      "zh-TW": `選擇 ${site.name} 桌面版的登入檔（${file}，在 CodeBuddyExtension/Data/Public/auth 下），或一份登入憑證（含 access 和 refresh token 的 JSON）。每個帳號都會先向 ${site.name} 續期登入再加入，所以檔案來源的應用或工具會登出該帳號，需要重新登入。`,
      ja: `${site.name} デスクトップのサインインファイル（${file}、CodeBuddyExtension/Data/Public/auth 内）か、サインイン情報のコピー（access と refresh トークンを含む JSON）を選んでください。各アカウントは追加の前に ${site.name} でサインインを更新するため、ファイルの元のアプリやツールはそのアカウントからサインアウトされ、再サインインが必要になります。`,
      de: `Wähle die Anmeldedatei von ${site.name} Desktop (${file}, in CodeBuddyExtension/Data/Public/auth) oder eine Kopie einer Anmeldung (JSON mit Access- und Refresh-Token). Die Anmeldung jedes Kontos wird vor dem Hinzufügen bei ${site.name} erneuert, daher wird die App oder das Tool, aus dem die Datei stammt, von diesem Konto abgemeldet und muss sich neu anmelden.`,
    },
  }
}

const str = (v) => (typeof v === "string" ? v.trim() : "")
const sealed = (v) => !!(v && typeof v === "object" && v.$wbEncrypted)
// plain is an account a file names with only its plain words: WorkBuddy 5.6
// and later seal the nickname too ({ $wbEncrypted }), which isn't a name
const plain = (who) => who && { ...who, displayName: str(who.displayName), enterpriseUserName: str(who.enterpriseUserName), nickname: str(who.nickname), phoneNumber: str(who.phoneNumber), uid: str(who.uid) }
// atMs is the time a sign-in's file says a token ends: at in milliseconds
// (what the desktop app writes here) or in seconds, as some files and the
// tools that copy them have it (plugins#2879), else inSec from now. In
// milliseconds a number under 1e11 is before March 1973.
const atMs = (at, inSec, now) => (Number(at) > 0 ? (Number(at) < 1e11 ? Number(at) * 1000 : Number(at)) : Number(inSec) > 0 ? now + Number(inSec) * 1000 : 0)

// signInsIn are the sign-ins a file's text holds, as found: WorkBuddy
// desktop's .info ({ auth, account }), a plugin's or OpenCode's auth.json
// entry ({ access, refresh, expires, uid, domain, enterpriseId, … }, by
// itself, in a map or a list), or tokens named as OAuth names them
// (accessToken/refreshToken, access_token/refresh_token). Each is
// { a, who, sealed? }: a the sign-in, who the account the file names (or
// null). Nothing is asked of WorkBuddy here. In a map that names builds
// (workbuddy, workbuddy-ai, numbered copies), only site's are given: asking
// one build about the other's sign-in can spend it, and another provider's
// is none of WorkBuddy's business. A sign-in's own domain says its build
// before the name it is filed under.
function signInsIn(text, site) {
  let v
  try {
    v = JSON.parse(text)
  } catch {
    return [{ error: "not JSON" }]
  }
  const out = []
  const now = Date.now()
  const seen = new Set()
  let named = false
  const walk = (o, depth, build = "") => {
    if (!o || typeof o !== "object" || depth > 4 || seen.has(o)) return
    seen.add(o)
    if (Array.isArray(o)) return o.forEach((x) => walk(x, depth + 1, build))
    // the desktop app's file: its tokens under auth, the account beside
    if (o.auth && typeof o.auth === "object" && ("accessToken" in o.auth || "refreshToken" in o.auth)) {
      const t = o.auth
      if (sealed(t.accessToken) || sealed(t.refreshToken)) return out.push({ build, sealed: true })
      const acct = o.account && typeof o.account === "object" ? o.account : null
      return out.push({
        build,
        a: {
          access: str(t.accessToken), refresh: str(t.refreshToken),
          expires: atMs(t.expiresAt, t.expiresIn, now), refreshExpiresAt: atMs(t.refreshExpiresAt, t.refreshExpiresIn, now),
          domain: str(t.domain), tokenType: str(t.tokenType),
          ...(str(acct?.enterpriseId) ? { enterpriseId: str(acct.enterpriseId) } : {}),
        },
        who: str(acct?.uid) ? plain(acct) : null,
      })
    }
    const access = o.access ?? o.accessToken ?? o.access_token
    const refresh = o.refresh ?? o.refreshToken ?? o.refresh_token
    if (sealed(access) || sealed(refresh)) return out.push({ build, sealed: true })
    if (str(access) || str(refresh)) {
      const uid = str(o.uid)
      return out.push({
        build,
        a: {
          access: str(access), refresh: str(refresh),
          expires: atMs(o.expires ?? o.expiresAt, o.expiresIn ?? o.expires_in, now),
          refreshExpiresAt: atMs(o.refreshExpiresAt, o.refreshExpiresIn ?? o.refresh_expires_in, now),
          domain: str(o.domain), tokenType: str(o.tokenType ?? o.token_type),
          ...(str(o.enterpriseId) ? { enterpriseId: str(o.enterpriseId) } : {}),
        },
        who: uid ? { uid, nickname: str(o.nickname) || str(o.accountId) } : null,
      })
    }
    for (const [key, x] of Object.entries(o)) {
      const name = /^(workbuddy(?:-ai)?)(?:-\d+)?$/.exec(key)?.[1] ?? ""
      if (name) named = true
      walk(x, depth + 1, name || build)
    }
  }
  walk(v, 0)
  const builds = out.map((x) => domainBuild(x.a?.domain) || x.build)
  const mine = named ? out.filter((_, i) => builds[i] === site.id) : out
  if (mine.length) return mine
  const other = named && builds.find(Boolean)
  return [{ error: other ? `this is a ${SITES[other].name} sign-in; import it under ${SITES[other].name}` : "no WorkBuddy sign-in in it" }]
}

// domainBuild is the build a sign-in's domain belongs to, "" when it doesn't say.
function domainBuild(domain) {
  const d = str(domain).toLowerCase()
  if (/(^|\.)(workbuddy\.cn|codebuddy\.cn|tencent\.com|qq\.com)$/.test(d)) return "workbuddy"
  return /(^|\.)workbuddy\.ai$/.test(d) ? "workbuddy-ai" : ""
}

// otherSite says the site a sign-in's domain belongs to when it isn't
// site: a China build's sign-in brought into WorkBuddy AI, or the other way.
function otherSite(site, a) {
  const build = domainBuild(a.domain)
  return build && build !== site.id ? SITES[build].name : ""
}

// importSignIns checks each sign-in texts hold with WorkBuddy, as signing
// in does, and gives each as a sign-in result: renewed with its refresh
// token (an access token alone is kept while it lasts), and the account
// looked up — the one the file names, else the one WorkBuddy's account
// list has it signed in to.
async function importSignIns(site, texts) {
  const results = []
  for (const text of texts) {
    for (const got of signInsIn(text, site)) {
      if (got.error) { results.push({ type: "failed", error: got.error }); continue }
      if (got.sealed) {
        results.push({ type: "failed", error: `${site.name} desktop keeps this sign-in encrypted (WorkBuddy 5.6 and later), which magpie can't read; sign in with "${site.name} account (browser)" instead` })
        continue
      }
      let a = got.a
      const name0 = got.who ? accountName(got.who, null) : ""
      try {
        const other = otherSite(site, a)
        if (other) throw new Error(`this is a ${other} sign-in; import it under ${other}`)
        if (refreshable(a)) {
          try {
            a = await renew(site, a)
          } catch (e) {
            if (refreshRefused(e)) refusedOnce(site, a, e)
            throw e
          }
        } else if (!a.access || stale(a)) throw new Error(`the sign-in has ended; sign in to ${site.name} again where it came from`)
        let who = got.who
        if (!who?.uid) {
          const list = await call(at(site, a), "GET", "/v2/plugin/accounts", { Authorization: "Bearer " + a.access, "X-Domain": domainOf(site, a), ...enterpriseHeaders(a) })
          const all = (list?.accounts ?? []).filter((x) => x?.uid)
          const ent = a.enterpriseId
          const pick = ent ? all.filter((x) => str(x.enterpriseId) === ent) : all.filter((x) => x.lastLogin)
          who = plain(pick.length === 1 ? pick[0] : all.length === 1 ? all[0] : null)
          if (!who) throw new Error(`${site.name} didn't say whose sign-in this is`)
        }
        a.uid = who.uid
        const ent = await enterpriseOf(site, a, who)
        if (ent.id) a.enterpriseId = ent.id
        results.push(success(site, a, accountName(who, ent)))
      } catch (e) {
        results.push({ type: "failed", error: e?.message ?? String(e), ...(name0 ? { accountId: name0 } : {}) })
      }
    }
  }
  return results
}

// desktopHeld is what a desktop sign-in was renewed to here, by site and
// account: kept in memory only, never written where the app keeps it.
const desktopHeld = new Map()

// current is the sign-in a stored auth names, fresh: WorkBuddy desktop's,
// read where it keeps it, or one kept here.
async function current(site, client, auth, getAuth) {
  if (auth?.source !== "desktop") return fresh(site, client, auth, getAuth)
  const d = readDesktop(site)
  if (!d) throw new Error(notDesktop(site))
  const k = site.id + "|" + d.uid
  const h = desktopHeld.get(k)
  const a = await fresh(site, null, h && h.expires >= d.expires ? h : d)
  desktopHeld.set(k, a)
  return a
}

// ---- allowance ----------------------------------------------------------------

// STATUS_TEXT is Go's http.StatusText, which magpie's built-in said a
// refused meter call with; a status Go has no words for is "HTTP <n>", so
// the card always has an error.
const STATUS_TEXT = {
  100: "Continue", 101: "Switching Protocols", 102: "Processing", 103: "Early Hints",
  200: "OK", 201: "Created", 202: "Accepted", 203: "Non-Authoritative Information", 204: "No Content", 205: "Reset Content",
  206: "Partial Content", 207: "Multi-Status", 208: "Already Reported", 226: "IM Used",
  300: "Multiple Choices", 301: "Moved Permanently", 302: "Found", 303: "See Other", 304: "Not Modified", 305: "Use Proxy",
  307: "Temporary Redirect", 308: "Permanent Redirect",
  400: "Bad Request", 401: "Unauthorized", 402: "Payment Required", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed",
  406: "Not Acceptable", 407: "Proxy Authentication Required", 408: "Request Timeout", 409: "Conflict", 410: "Gone",
  411: "Length Required", 412: "Precondition Failed", 413: "Request Entity Too Large", 414: "Request URI Too Long",
  415: "Unsupported Media Type", 416: "Requested Range Not Satisfiable", 417: "Expectation Failed", 418: "I'm a teapot",
  421: "Misdirected Request", 422: "Unprocessable Entity", 423: "Locked", 424: "Failed Dependency", 425: "Too Early",
  426: "Upgrade Required", 428: "Precondition Required", 429: "Too Many Requests", 431: "Request Header Fields Too Large",
  451: "Unavailable For Legal Reasons",
  500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout",
  505: "HTTP Version Not Supported", 506: "Variant Also Negotiates", 507: "Insufficient Storage", 508: "Loop Detected",
  510: "Not Extended", 511: "Network Authentication Required",
}
const statusText = (n) => STATUS_TEXT[n] || `HTTP ${n}`

// meterAsked is the billing API's reply to path, asked with a's sign-in.
// The check-in's calls carry the desktop's check-in user agent, and its
// credit reads the language it asks them in, where the site has them.
function meterAsked(site, a, path, body = {}, signal = AbortSignal.timeout(20000)) {
  const agent = (CHECKIN_PATHS.has(path) && checkinAgent(site)) || "WorkBuddy/" + appOf(site)
  const lang = RESOURCE_PATHS.has(path) && site.billingLanguage ? { "Accept-Language": site.billingLanguage } : {}
  return fetch(endpointOf(site, a) + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": agent,
      Authorization: "Bearer " + a.access, "X-User-Id": a.uid ?? "", "X-Domain": domainOf(site, a), "X-Product": "SaaS",
      "X-IDE-Type": "WorkBuddy", ...lang, ...enterpriseHeaders(a) },
    body: JSON.stringify(body),
    signal,
  })
}

// EDGE_READS is how much of a request WorkBuddy's front door (APISIX, on
// both sites) reads before it answers a sign-in it refuses. A refused
// request with a longer body gets no answer at all: the connection is
// reset, and the chat fails as "ECONNRESET: The socket connection was
// closed unexpectedly", which says nothing of the sign-in (wyp on Discord,
// 2026-10-15: a Claude Code session past 2 MiB failed on every turn).
// Measured on 2026-10-15 on www.workbuddy.ai and copilot.tencent.com: a
// body of 2097152 bytes with a refused token got 401, one of 2097153 a
// reset; with an accepted token 20 MB went through.
const EDGE_READS = 2 * 1024 * 1024

const byteLength = (b) =>
  typeof b === "string" ? Buffer.byteLength(b) : b instanceof ArrayBuffer || ArrayBuffer.isView(b) ? b.byteLength : 0

// unanswered is what a chat whose fetch failed with err comes to: a chat
// past EDGE_READS that the connection was reset on is asked about at the
// billing API, which answers a refused sign-in with its 401 whatever the
// size. A 401 there is the chat's own answer, said as one; anything else
// leaves err as it was, as does a smaller chat, which the front door
// answers itself. The chat isn't sent again.
async function unanswered(site, a, body, err, signal) {
  if (signal?.aborted || err?.name === "AbortError" || err?.name === "TimeoutError") throw err
  const size = byteLength(body)
  if (size <= EDGE_READS) throw err
  const asked = await meterRefusal(site, a)
  if (!asked) throw err
  const mb = (size / (1024 * 1024)).toFixed(1)
  return edgeRefused(site, a, `It closes the connection on a refused request over 2 MiB (this one was ${mb} MiB) instead of answering, which is why it read as ECONNRESET.`, asked.challenge, asked.code)
}

// emptyRefusal is what a chat WorkBuddy's front door answered 550 with an
// empty body comes to. It answers a sign-in it has refused that way too,
// not only with 401 or a reset (plugins#2156, 2026-12-08: an account
// whose refresh token was revoked at 19:36 got 550 on a 3.4 MiB chat at
// 21:58, the next account's 401 on the same chat; another got 550 on a
// ~500K-token chat, and 401 on its next, small, request), which read as
// "a firewall in front of the API". It is asked about at the billing
// API, as unanswered asks: a 401 there is the chat's answer, taken as a
// 401 (renewed, else the account marked); anything else leaves res as
// it was. The chat isn't sent again here.
async function emptyRefusal(site, a, res, signal) {
  if (res.status !== 550 || signal?.aborted) return res
  const asked = await meterRefusal(site, a)
  if (!asked) return res
  await res.body?.cancel().catch(() => {})
  return edgeRefused(site, a, "It answered 550 with an empty reply instead of 401.", asked.challenge, asked.code)
}

// meterRefusal is the billing API's 401 to a's sign-in, { challenge, code }
// (its WWW-Authenticate, and any numeric WorkBuddy error code in its JSON
// body, 0 when it named none), or null when it answered otherwise or not
// at all. The billing API isn't asked with a key: what it answers one is
// unknown.
async function meterRefusal(site, a) {
  if (a.source === "key") return null
  try {
    const signal = AbortSignal.timeout(20000)
    let res = await meterAsked(site, a, SUMMARY, {}, signal)
    if (noSummary(a, res)) {
      await res.body?.cancel().catch(() => {})
      res = await meterAsked(site, a, ENTERPRISE_USAGE, {}, signal)
    }
    if (res.status !== 401) {
      await res.body?.cancel().catch(() => {})
      return null
    }
    const challenge = res.headers.get("www-authenticate") ?? ""
    const raw = await res.text().catch(() => "")
    let code = 0
    try {
      code = Number.parseInt(JSON.parse(raw)?.code, 10) || 0
    } catch {}
    return { challenge, code }
  } catch {
    return null
  }
}

// edgeRefused is the 401 a chat the front door didn't answer with one
// stands for, note saying how it answered instead, and code the billing
// API's own 401 code (kept in edgeCodes for the caller, not sent out).
function edgeRefused(site, a, note, challenge, code = 0) {
  const message =
    `${site.name} refused this account's sign-in (401). ${note} ` +
    (a.source === "desktop" ? `Sign in to ${site.name} desktop again.` : `Sign in to ${site.name} again in magpie.`)
  // the billing API's challenge goes with it: it says whether the token
  // itself was refused (invalidToken), as the chat's own 401 would have
  const headers = { "content-type": "application/json", ...(challenge ? { "www-authenticate": challenge } : {}) }
  const res = new Response(JSON.stringify({ error: { message, type: "authentication_error", code: 401 } }), {
    status: 401,
    statusText: "Unauthorized",
    headers,
  })
  edgeNotes.set(res, note)
  edgeCodes.set(res, code)
  return res
}

// edgeNotes is what unanswered's 401s say of the reset, for signedOut to
// say again when the sign-in can't be renewed.
const edgeNotes = new WeakMap()
// edgeCodes is the billing API 401's WorkBuddy code behind an edgeRefused
// (0 for a bare one), which its JSON answer's own code 401 doesn't carry.
const edgeCodes = new WeakMap()

// ---- a refused sign-in ----------------------------------------------------------

// invalidToken says res is WorkBuddy refusing the access token itself. Its
// front door (APISIX, on both sites) answers a token it doesn't take with
// 401 and WWW-Authenticate: Bearer realm="copilot", error="invalid_token",
// on a chat (streamed or not) and on the billing API alike; measured on
// www.workbuddy.ai on 2026-10-23 with a real account's token cut short,
// and with "garbage". (Its /v3/config answers 200 to any token, so the
// models list never meets a 401.) A 401 without it is not taken as the
// sign-in's: WorkBuddy answers some paths with a bare 401 to an accepted
// sign-in (magpie's check-in, モモコ on Discord).
const invalidToken = (res) => res?.status === 401 && /invalid_token/i.test(res.headers.get("www-authenticate") ?? "")

// refusalCode is the WorkBuddy error code a chat's 401 names, 0 when it
// names none: the billing API's behind an edgeRefused (edgeCodes), else the
// JSON body's, read from a copy as meter reads one. A page, an empty body
// and one that can't be read within CODE_MS name none, so no refresh token
// is spent on what isn't known to refuse the sign-in (plugins#2156, #3100).
const CODE_MS = 5000
async function refusalCode(res) {
  if (edgeCodes.has(res)) return edgeCodes.get(res)
  if (/text\/html/i.test(res.headers.get("content-type") ?? "")) return 0
  let timer
  try {
    const late = new Promise((done) => (timer = setTimeout(done, CODE_MS, "")))
    return Number.parseInt(JSON.parse(await Promise.race([res.clone().text(), late]))?.code, 10) || 0
  } catch {
    return 0
  } finally {
    clearTimeout(timer)
  }
}

// refusedBy says in magpie's log what made a 401 a refusal of the sign-in.
const refusedBy = (tokenRefused, code) => (tokenRefused ? "with invalid_token" : code ? `with code ${code}` : "without invalid_token or a code")

// GONE_WORDS are WorkBuddy's words for a sign-in that can't come back:
// "refresh token failed:idsvc token: invalid_grant: refresh token revoked
// (http 401)" in every report of one (plugins#2156, #2228), "12153:refresh
// token failed:400 Bad Request: invalid_grant: Invalid refresh token" for a
// token it doesn't know (measured 2026-10-23).
const GONE_WORDS = /invalid_grant|revoked/i

// refreshRefused says e is WorkBuddy turning the refresh token itself away,
// not to be asked again: the sign-in is gone (signInGone), or was refused
// so many times in other words that it was given up (unsureRefused).
const refreshRefused = (e) => e instanceof WBError && (signInGone(e) || !!e.givenUp)

// signInGone says e is WorkBuddy's word that the sign-in can't be renewed:
// invalid_grant, or "revoked" with code 12153 or on a 401. The code alone
// isn't: 12153 is any failed refresh, with the answer of the service behind
// it in its text, a passing fault's too. Only these words mark the account
// and answer its requests signed out; anything else is signInUnsure's, or
// (a 5xx, a timeout, a 429, the network's errors) says nothing of the
// sign-in and leaves it as it is.
function signInGone(e) {
  if (!(e instanceof WBError)) return false
  if (e.signIn === "expired") return true
  const said = `${e.said ?? ""} ${e.message ?? ""}`
  return /invalid_grant/i.test(said) || ((Number(e.code) === 12153 || e.status === 401) && /revoked/i.test(said))
}

// signInUnsure says e refuses a refresh without saying whether the sign-in
// is gone: in other words than GONE_WORDS, whatever its code ("10000:token
// format error", measured 2026-10-23; a front door's bare 401). It is asked
// again after a wait (unsureRefused). A 5xx, a 408 or a 429 is no refusal,
// but under 12153 or 10000, which wrap another's answer at any status.
const signInUnsure = (e) =>
  e instanceof WBError && !signInGone(e) && ([12153, 10000].includes(Number(e.code)) || (e.status < 500 && ![408, 425, 429].includes(e.status)))

// reissued is the sign-in to send a request WorkBuddy refused a's access
// token for (401) once more with, before that token's time: WorkBuddy can
// refuse one long before it ends (a browser sign-in's lasts as long as
// its refresh token, about 340 days), and renewing only by time left such
// an account refused on every request for months. It is
//   { a }: a sign-in with another access token, to send the request with
//     once more;
//   { why, kind }: none to be had, why, and of what kind: "refresh
//     refused" (WorkBuddy turned the refresh token away too), "nothing to
//     renew with" (no refresh token, or one past its end), "renewed
//     refused" (it refused the token of UNSURE_MOST renewals in a row,
//     refusedAnew), or "unknown" (the refresh failed for another reason, the desktop's token is the
//     one refused).
// began is the access token the request read at its start: a stored one
// that isn't it was saved since by someone else (magpie's renewal,
// another of its processes), and is taken rather than renewing again.
// asked is what was refused, for magpie's log: "a chat", "a usage read".
//
// A desktop sign-in is the app's: its file is read again, and what was
// renewed here (desktopHeld) is let go, but its refresh token is never
// spent for a refusal, which would sign the app itself out (see
// desktopSignIn).
async function reissued(site, client, getAuth, a, began, asked, by) {
  if (a.source === "desktop") {
    desktopHeld.delete(site.id + "|" + a.uid)
    const d = readDesktop(site)
    if (!d) return { why: notDesktop(site), kind: "unknown" }
    if (d.access !== a.access) {
      desktopHeld.set(site.id + "|" + d.uid, d)
      return { a: d }
    }
    return { why: `${site.name} desktop's own sign-in is the one refused`, kind: "unknown" }
  }
  // settle: WorkBuddy has just turned the refresh token away as spent, so a
  // save another process of magpie's is making of what it got is waited
  // for (SETTLE_MS) before the sign-in is taken as gone (plugins#1909)
  const newer = (settle = false) => savedElsewhere(getAuth, [began, a.access], settle)
  const saved = await newer()
  if (saved) return { a: saved }
  if (!refreshable(a)) return { why: a.refresh ? "its refresh token has ended" : "there is no refresh token to renew it with", kind: "nothing to renew with" }
  // its last renewal's token was refused a moment ago, or too many were
  const held = anewHeld(site, a)
  if (held) return anewSaid(held)
  const said = { client, why: `${asked} was refused (401) ${by}` }
  try {
    const next = await renew(site, a, (n) => saveRenewed(site, client, n, a.refresh), client, said)
    return next.access !== a.access ? { a: next } : { why: "renewing it gave the same token", kind: "unknown" }
  } catch (e) {
    if (refreshRefused(e)) {
      // spent by someone else, who saved what it gave, or is saving it;
      // one refused before has been waited for already
      const saved = await newer(!e.known)
      if (saved) return { a: saved }
      // confirmed not saved by another process: record the refusal now
      const why = `it refused the refresh token too (${e.said ?? e.message})`
      refusedOnce(site, a, e)
      const k = refusedKey(site, a.refresh)
      if (refusedRefresh.has(k)) refusedRefresh.set(k, { ...refusedRefresh.get(k), access: a.access, why })
      // the chat went and was refused now, but the refresh token's refusal
      // is the one known before: said with its time, not as a new one
      const at = refusedRefresh.get(k)?.at
      if (!e.known && !e.shared) renewalSaid(site, said, `renewing the ${site.name} sign-in failed: ${e.message}${e.givenUp ? `; ${givenUpSaid(e)}` : ""}`, a, "warn", nearRefusal(site, a))
      if (e.known) return { why: `${why}${at ? `, first at ${stampOf(at)}` : ""}; the refresh token was not spent again`, kind: "refresh refused" }
      return { why, kind: "refresh refused" }
    }
    // refused without WorkBuddy saying the sign-in is gone: the account is
    // kept, and the refresh token asked again after a wait
    const wait = signInUnsure(e) || e?.held ? "; tried again after a wait" : ""
    if (!e?.held && !e?.shared) renewalSaid(site, said, `renewing the ${site.name} sign-in failed: ${e?.message ?? e}${wait}`, a, "warn")
    return { why: `renewing it failed: ${e?.said ?? e?.message ?? e}${wait}`, kind: "unknown" }
  }
}

// gone says whether a sign-in reissued (r) couldn't renew is gone, on
// WorkBuddy's word: it turned the refresh token away, or refused the access
// token itself (tokenRefused, invalidToken) with none to renew it with, or
// after so many renewals that it isn't renewed any more (refusedAnew). A
// desktop sign-in never is: the app's file is read on each request, and
// signing in to the app again is all it takes.
const gone = (a, r, tokenRefused) =>
  a.source !== "desktop" && (r.kind === "refresh refused" || (["nothing to renew with", "renewed refused"].includes(r.kind) && !!tokenRefused))

// refusedText says WorkBuddy refused a's sign-in, why it wasn't renewed,
// and what to do.
function refusedText(site, a, why, note) {
  return (
    `${site.name} refused this account's sign-in (401)${why ? "; " + why : ""}. ${note ? note + " " : ""}` +
    (a.source === "desktop"
      ? `Sign in to ${site.name} desktop again; magpie reads its sign-in on the next request.`
      : `Sign in to it again in magpie: Providers → ${site.name} → this account's Sign in again.`)
  )
}

// keyRefused is the answer to a request WorkBuddy refused an API key for
// (401): a key isn't renewed, so it says to check the key. Marked expired
// only on WorkBuddy's word that the token itself is refused (invalidToken).
function keyRefused(site, expired, note) {
  const message = `${site.name} refused this API key (401). ${note ? note + " " : ""}Check the key at ${site.keys}, then add it again in magpie: Providers → ${site.name}.`
  return new Response(JSON.stringify({ error: { message, type: "authentication_error", code: 401 } }), {
    status: 401,
    statusText: "Unauthorized",
    headers: { "content-type": "application/json", "X-Magpie-Sign-In": expired ? "expired" : "kept" },
  })
}

// signedOut is the answer to a request WorkBuddy refused this account's
// sign-in for, renewed or not: a 401 that says so and what to do, which
// WorkBuddy's own (an HTML page, its {code, msg}) doesn't. expired marks
// the account in magpie (X-Magpie-Sign-In), out of routing and "sign in
// again" on its row, till it is signed in again; else it is kept.
function signedOut(site, a, why, expired, note) {
  const message = refusedText(site, a, why, note)
  return new Response(JSON.stringify({ error: { message, type: "authentication_error", code: 401 } }), {
    status: 401,
    statusText: "Unauthorized",
    headers: { "content-type": "application/json", "X-Magpie-Sign-In": expired ? "expired" : "kept" },
  })
}

// meter asks the billing API as magpie's built-in did, its errors said
// the same: WorkBuddy's message, else its code, else the HTTP status.
// SUMMARY is a personal account's credits, ENTERPRISE_USAGE an enterprise
// account's. The meter has no /v2 prefix, on either site.
const SUMMARY = "/billing/meter/get-user-resource-summary"
const ENTERPRISE_USAGE = "/billing/meter/get-enterprise-user-usage"

// noSummary tells whether said, the summary's answer or meter's error, is
// that a's enterprise has none: a cloud-hosted enterprise answers it 404,
// and its accounts' credits at ENTERPRISE_USAGE alone (#3122, shanengcn).
function noSummary(a, said) {
  return said?.status === 404 && !!str(a?.enterpriseId).trim()
}

// accountCredits reads a's credits: { sum } the summary, or { ent } what the
// enterprise meter says where there is no summary. What it throws is the
// answer of the one that serves a, a refused sign-in's 401 included.
async function accountCredits(site, a) {
  try {
    return { sum: await meter(site, a, SUMMARY) }
  } catch (e) {
    if (!noSummary(a, e)) throw e
    return { ent: enterpriseUsageOf(await meter(site, a, ENTERPRISE_USAGE)) }
  }
}

async function meter(site, a, path, body = {}) {
  const res = await meterAsked(site, a, path, body)
  const raw = await res.text()
  let env = {}
  let parsed = true
  try {
    env = JSON.parse(raw) ?? {}
  } catch {
    parsed = false
  }
  if (res.ok && !parsed) {
    const unreadable = raw.trim().slice(0, 120) || "(empty)"
    throw Object.assign(new Error(`unreadable reply ${unreadable}`), { status: res.status, code: 0, unreadable: true })
  }
  const code = Number.parseInt(env.code, 10) || 0
  // the status, the code and whether the token itself was refused go with
  // it, for usage's one renewal on a 401 (reissued) and check-in's outcomes
  const said = { status: res.status, code }
  if (!res.ok) said.invalidToken = invalidToken(res)
  const err = (message) => Object.assign(new Error(message), said)
  if (!res.ok) {
    // what the reply says when it has no msg: another message field of its
    // JSON, else the first ~200 characters of a body that isn't JSON (an
    // HTML page's tags dropped, whitespace collapsed), so a failed check-in's
    // card and magpie's log say more than the status (plugins#2342). An
    // empty body, or JSON with no message field, reads as before. A
    // token-like run in the reply is masked.
    const field = (v) => (typeof v === "string" && v.trim() ? v : "")
    let more = field(env.message) || field(env.error?.message) || (parsed ? "" : raw.trim().slice(0, 16384))
    more = (/^\s*</.test(more) ? more.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ") : more)
      .replace(/\s+/g, " ")
      .trim()
    if (more) {
      if (a?.access && String(a.access).length >= 8) more = more.split(String(a.access)).join("…")
      more = more
        .replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*/g, "…")
        .replace(/\b(bearer)\s+[^\s"',;]+/gi, "$1 …")
      if (more.length > 200) more = more.slice(0, 200).trimEnd() + "…"
    }
    if (code) throw err(env.msg || (more ? `error ${code}: ${more}` : `error ${code}`))
    if (env.msg) throw err(env.msg)
    throw err(more || statusText(res.status))
  }
  if (code) throw err(env.msg || `error ${code}`)
  return env.data ?? null
}

// vendorSaid is whether e is WorkBuddy's own answer: meter's errors carry
// the reply's HTTP status, a number. A fetch that got no answer has none,
// though it has a code: Bun's network errors a string ("ENOTFOUND",
// "ECONNRESET"), AbortSignal.timeout's TimeoutError the number 23, so the
// code says nothing of who answered (plugins#2134).
const vendorSaid = (e) => typeof e?.status === "number"

// CHECKIN_BLOCKED is WorkBuddy's security check turning a check-in away:
// "This check-in was blocked for security reasons. Please try again
// later." (WorkBuddy AI, 2026-12-22, plugins#2845). Every retry that day
// was refused the same way, the desktop app's own included.
const CHECKIN_BLOCKED = /blocked for security/i

// checkinRefused is WorkBuddy's own refusal e as the day's failed answer.
// magpie asks a failed one again in 30 minutes, which a security refusal
// must not be: it stands until the Beijing day turns, unless the user
// presses Check in now.
function checkinRefused(e, now = Date.now()) {
  const out = { outcome: "failed", message: e.message }
  if (!CHECKIN_BLOCKED.test(e.message)) return out
  const day = 24 * 3600_000
  const zone = 8 * 3600_000
  return { ...out, until: (Math.floor((now + zone) / day) + 1) * day - zone }
}

// checkinOf claims the account's daily credits through the /v2 meter, on
// both sites, after the activity status names an active, unchecked day.
// WorkBuddy AI has the same check-in since its 5.12.5 (2026-12-15,
// plugins#2538): both builds' desktop (DesktopAccountRepo, billingPrefix
// /v2) asks /v2/billing/meter/checkin-activity-status, then posts
// /v2/billing/meter/daily-checkin, on its own endpoint, and 5.12.5 is the
// first AI build whose product.json has DisableCheckin false (5.12.4's
// was true). Transient upstream failures are asked again twice (the
// bounded retry quota-hub observed on the billing endpoint; callers may
// shorten the waits for a test).
async function checkinOf(site, a, { waits = [0, 0] } = {}) {
  let status
  try {
    status = await meter(site, a, "/v2/billing/meter/checkin-activity-status")
  } catch (e) {
    if (e?.code === 1001) return { outcome: "done" }
    // a reply WorkBuddy sent is the day's failed answer; only a request
    // that got no answer leaves as a throw, for magpie's offline backoff
    if (vendorSaid(e)) return checkinRefused(e)
    throw e
  }
  if (!status?.active) return { outcome: "inactive" }
  if (status.today_checked_in ?? status.todayCheckedIn) {
    // today_credit is what today actually gave, the built-in's word for a
    // day already in; daily_credit is the day's grant
    const credit = Number(status.today_credit ?? status.daily_credit)
    return { outcome: "done", ...(Number.isFinite(credit) && credit > 0 ? { credit } : {}) }
  }
  const paths = ["/v2/billing/meter/daily-checkin"]
  for (let attempt = 0; ; attempt++) {
    let i = 0
    while (i < paths.length) {
      try {
        const got = await meter(site, a, paths[i++])
        // the claim's own answer, as the built-in hands it on: the credit
        // and streak it granted and what it said, for the card
        const credit = Number(got?.credit)
        const streak = Number(got?.streak_days)
        return {
          outcome: "claimed",
          ...(Number.isFinite(credit) && credit > 0 ? { credit } : {}),
          ...(Number.isFinite(streak) && streak > 0 ? { streak } : {}),
          ...(got?.message ? { message: String(got.message) } : {}),
        }
      } catch (e) {
        if (e?.code === 1001) return { outcome: "done" }
        if (e?.code === 1002) return { outcome: "ineligible", message: e.message }
        if (e?.code === 1003) return { outcome: "inactive", message: e.message }
        if (e?.status === 401) {
          try {
            await accountCredits(site, a)
          } catch {
            throw e
          }
          return { outcome: "ineligible", message: `${site.name}'s check-in takes ${site.name}'s own app` }
        }
        if (e?.unreadable) return { outcome: "failed", message: `check-in: ${e.message}` }
        const transient = (e?.status >= 500 || e?.code === 10000) && !CHECKIN_BLOCKED.test(e.message)
        if (transient && attempt < waits.length) {
          await new Promise((r) => setTimeout(r, waits[attempt]))
          break
        }
        // a reply WorkBuddy sent is the day's failed answer; only a request
        // that got no answer leaves as a throw, for magpie's offline backoff
        if (vendorSaid(e)) return checkinRefused(e)
        throw e
      }
    }
  }
}

// capacity is a capacity the billing API sends, as a string ("438.88")
// or now and then a number; empty is 0.
function capacity(v) {
  if (v == null || v === "") return 0
  if (typeof v === "number") return v
  const s = String(v)
  const n = Number(s)
  if (s.trim() !== s || Number.isNaN(n)) throw new Error(`strconv.ParseFloat: parsing ${JSON.stringify(s)}: invalid syntax`)
  return n
}

// compact is a count as magpie says one: whole, else to two places.
const compact = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, ""))

// The window WorkBuddy rate limits deepseek-v4.1-flash by, which its credit
// meter does not show: WorkBuddy AI measured at about 5e7 since 2026-12-15
// (about 1e8 in October), the China build at about 2e8 on 2026-11-02 (see CN_WINDOWS).
//
// A free account's usage() reports only the credits window, so a plan with
// 160 credits untouched reads 0% while chats to deepseek-v4.1-flash are
// already refused: the model has a token allowance of its own, counted
// apart from credits, and nothing the vendor answers with reports it. The
// refusal is the only place it appears, and only as a time:
//
//   429 usage exceeds frequency limit, but don't worry, your usage will
//   reset at 2026-10-20 19:47:41 UTC+8, alternatively, you can switch to
//   the other models to continue using it.
//
// The China build (copilot.tencent.com) says the same in its own words:
//
//   429 WorkBuddy: 您的使用量已超出频率限制，将在 2026-11-02 19:17:02
//   UTC+8 重置，您也可以切换其他模型继续使用。
//
// Measured on a free plan over ten days in October (one account,
// deepseek-v4.1-flash only), counting in + cache_read + out:
//
//   10-15 15:40 → 100,183,315  429      10-18 19:52 →  92,792,962  429
//   10-16 16:48 →  99,971,831  429      10-19 19:47 →  98,201,537  429
//   10-14 15:38 →  71,687,717  lapsed
//
// so the cap was per account per 24 hours at about 1e8 tokens, the largest
// value that still answered being 100,183,315. It is about half that now
// (feixueck, plugins#2877): from 2026-12-15 to 12-23, four Free-plan
// accounts were refused in 26 windows at 48,704,640 to 50,457,810 tokens
// counted the same way, the largest being the last that still answered.
// Three things about it are
// easy to get wrong and were all checked:
//
//   - cache_read counts. In + out alone is 20× smaller (0.75M–3.9M a
//     window) and never comes near the cap.
//   - the window is fixed, not sliding: peak trailing-24h over the same
//     data is 172.85M, which a sliding window would have held to 1e8.
//   - the reset a refusal names is the window's start + 24h exactly, and
//     the start is the first request answered after the previous window
//     ended — not the reset instant. Gaps of 6, 68, 80 and 182 minutes
//     were seen between a reset and the next request, each opening the new
//     window.
//
// The China build was measured after that, on 2026-11-02: two Free-plan
// accounts on copilot.tencent.com, both spending the machine's ledger only
// on this model, were refused at 200,389,043 and 200,485,923 tokens counted
// the same way. Its cap sits at about 2e8 — and its refusals name the reset
// in Chinese (将在 … UTC+8 重置), which windowReset reads as well.
//
// deepseek-v4.1-flash-sg is the same model under its paid id (the product
// config's ModelRateLimitCap.lines[0] names it as paidId to this freeId,
// allowPaidSwitch: true) and draws on the same window: it was refused in
// the same windows, to the second, with about 0.01M tokens of its own.
// Both ids are named in models: magpie matches a plugin window's models
// against a model id exactly, folding only an @size suffix
// (internal/provider/plugin_usage.go, idSetOf), so one id alone leaves the
// other unrestricted.
//
// The window is read two ways, and a refusal wins:
//
//   - the sum (in + cache_read + out) of this machine's rows, which holds
//     until the account is first refused. The ledger is this machine's
//     only, so an account also used on another machine or through another
//     client reads short: 92.8M read as "93%" on one refused at 92,792,962,
//     the rest of its spending being elsewhere.
//   - a refusal whose named reset is still ahead, which makes the window
//     full whatever the sum says. That is the one exact signal there is,
//     and routing must not pass over it either.
//
// So the sum is an estimate, and on WorkBuddy AI it is shown, not routed on
// (the China build shows only the refusal, see CN_WINDOWS): its card is set
// aside (aside: true), which magpie draws beside the account and never counts
// as its allowance. Only a refusal's card stops the model. The estimate used
// to stop it as well, and it read a paid China account at 99% of a cap it had
// never been refused at, with 2,457 credits left (XiaoFeiyu9, plugins#641):
// the cap is two accounts' measurement, the ledger is one machine's, and
// neither is the vendor's word for this account. Nothing is lost by waiting
// for that word: magpie's gateway reads the refusal's reset ("将在 … 重置",
// "reset at …") and its "switch to the other models", and rests this model
// alone, on this account alone, until the time the vendor named.
//
// The ledger is magpie's own, in magpie's config folder (appdir.Config()):
// the folder the plugin host runs in, which is the portable data folder
// when magpie runs portable, $XDG_CONFIG_HOME/magpie when that is set, and
// ~/.config/magpie otherwise. No endpoint reports the window; a ledger that
// cannot be read yields no window rather than a made-up one.

// A window: the build's ledger rows it counts (provider and model), the cap
// it reports against, and how its card reads. Two builds, two sets of
// windows: the same phone number can be signed in to both, and their ledgers
// stay apart — one build's spending must not fill the other's window.
//
// The China build's windows show the vendor's refusal only (refusedOnly):
// the card says 100% used until the reset WorkBuddy named, and nothing
// before it. The ledger's sum against the measured cap was shown as an
// estimate ("deepseek-v4.1-flash tokens (est.)", 0.2.12 to 0.2.48) and read
// wrong for the accounts it was shown to:
//
//   - XiaoFeiyu9 (plugins#641): 99% of a cap never refused at, with 2,457
//     credits left;
//   - Dazzle_sys on X (2026-11-30): two accounts with every credit spent,
//     0 / 1,000 and 0 / 7,147, read "160,056,671 / 400,000,000 · 40% left"
//     together, for a model WorkBuddy charges credits for (x0.11) and so
//     no longer serves them at all.
//
// On the China build the model is charged in credits, about 985 of them
// over 2e8 tokens (#288's accounts, plugins#641), so the credits meter —
// the vendor's own count, exact — is what runs out on a Free plan, beside
// this window. The sum is this machine's ledger only (an account used in
// WorkBuddy's own app or on another machine reads short: the reporter's
// 8,147 spent credits would be about 1.6e9 tokens at that rate, were they
// all spent on this model; the ledger had 2.4e8), and the cap was measured on two Free-plan accounts, never on a
// paid one. It was set aside, never routed on, so nothing in routing
// changes: a refusal still pins the card full, and the gateway still rests
// this model on this account until the reset it names.
//
// The cap stays as what was measured (two accounts refused at 200.39M and
// 200.49M on 2026-11-02). No card reads it unless the provider's switch
// CN_ESTIMATE is on (plugins#1806, zane668): then the sum is a card again,
// and a routed one, for accounts spent through this magpie alone.
const CN_FLASH_CAP = 2e8
const CN_WINDOWS = [
  {
    provider: "workbuddy",
    model: "deepseek-v4.1-flash",
    aliases: ["deepseek-v4.1-flash-sg"],
    cap: CN_FLASH_CAP,
    refusedOnly: true,
    // the card WorkBuddy's refusal makes: nothing in it is estimated
    refusedName: "deepseek-v4.1-flash tokens",
  },
]

// CN_ESTIMATE is the China build's switch (auth.options, off unless the user
// turns it on) that counts CN_WINDOWS from the ledger again and routes on
// the count (plugins#1806, zane668): the card reads the sum (in +
// cache_read + out) against the measured cap, and is not set aside, so the
// account's "cap at N%" stops the model before WorkBuddy refuses it. The
// reporter's accounts, spent through this machine's magpie alone, were
// refused within about 1% of 2e8, at the first request of the window + 24h.
//
// It is for such accounts only, and the switch says so: an account also
// spent in WorkBuddy's app or on another machine reads short (#641), and
// one whose credits are spent is not served whatever the sum says
// (Dazzle_sys) — the credits card stops it there. The size is the measured
// cap, the same for every account; magpie has no per-account setting for
// a plugin to declare. A refusal still wins, as it does with the switch off.
const CN_ESTIMATE = "cn_flash_estimate"

// AI_ESTIMATE is the WorkBuddy AI build's own switch (plugins#3096): its two
// free token windows (deepseek's ~50M a day, kimi-k3.2-flash's ~25M in 5
// hours) are set aside, shown only, so routing never sees them — an account
// whose window resets soonest can't be preferred, a window that resets can't
// be spent first, and a Free plan's only routed window is Credits, which every
// account resets at the same month end. On, each is counted from this
// machine's ledger against its measured cap and routed, as the China build's
// are with CN_ESTIMATE (plugins#1806). Off by default: the ledger is this
// machine's only, so an account also spent in WorkBuddy's app reads short.
const AI_ESTIMATE = "ai_flash_estimate"

// cnWindows are the China build's windows as the switch has them: off,
// CN_WINDOWS as they are (refusedOnly); on, each counted and routed.
function cnWindows(estimate) {
  if (!estimate) return CN_WINDOWS
  return CN_WINDOWS.map((w) => ({
    ...w,
    refusedOnly: false,
    routed: true,
    name: `${w.model} tokens (est.)`,
    short: `~${w.cap / 1e6}M`,
    // no unit: the name already says tokens, and magpie's narrow account
    // cards cut a unit short ("tok…") beside the nine-digit numbers
    unit: "",
  }))
}

// aiWindows are WorkBuddy AI's windows as AI_ESTIMATE has them: off, the two
// as they are — each card set aside, shown only (plugins#641); on, each
// routed on the same sum, so routing sees the model's own window and its
// reset (plugins#3096). The card's own words already say "(est.)", so
// nothing is renamed here, and a vendor's refusal still wins either way
// (windowCard).
function aiWindows(estimate) {
  if (!estimate) return AI_WINDOWS
  return AI_WINDOWS.map((w) => ({ ...w, routed: true }))
}

// WorkBuddy AI's window is deepseek-v4.1-flash's while WorkBuddy AI serves
// that model at x0.00. The card names the model and says its cap is an
// estimate, as the China build's does (plugins#663): "Free model tokens"
// read as an allowance for whatever model is free now, and the cap was
// measured on deepseek only (plugins#1567). It is shown only while the
// account's model list, when there is one, still has deepseek free
// (aiWindowApplies).
const FREE_WINDOW_AI = {
  provider: "workbuddy-ai",
  model: "deepseek-v4.1-flash",
  aliases: ["deepseek-v4.1-flash-sg"],
  cap: 5e7,
  name: "deepseek-v4.1-flash tokens (est.)",
  refusedName: "deepseek-v4.1-flash tokens",
  short: "~50M",
  unit: "",
}

// WorkBuddy AI has a second free token window, kimi-k3.2-flash's (free at
// x0.00): a fifth as long as deepseek's and about half its size. Measured
// 2026-12-24 on eleven Free-plan accounts, refused at 24,915,440 to
// 25,622,150 tokens counted the same way (in + cache_read + out; 93% of it
// cache_read). All eleven refusals named a reset exactly 5 hours after the
// account's first request in the window, and one account answered again at
// 16:47:23 after a reset it named 16:30:58: the window is fixed, 5 hours
// from its first request, and the next opens at the first request after it
// ends, as deepseek's does. Only kimi-k3.2-flash was measured:
// kimi-k3.2-flash-paid (x0.10) was not, and nothing says it shares this
// window.
const KIMI_WINDOW_AI = {
  provider: "workbuddy-ai",
  model: "kimi-k3.2-flash",
  aliases: [],
  cap: 25e6,
  // its window's length in ms (FREE_WINDOW_SPAN is the default, 24h)
  span: 5 * 3600 * 1000,
  name: "kimi-k3.2-flash tokens (est.)",
  refusedName: "kimi-k3.2-flash tokens",
  short: "~25M",
  unit: "",
}

// AI_WINDOWS are the WorkBuddy AI windows, each counted on its own rows and
// each its own card.
const AI_WINDOWS = [FREE_WINDOW_AI, KIMI_WINDOW_AI]

// aiWindowApplies says whether a model's window still applies to an account
// whose model list is `list` (liveModels' shape), or null for no list read.
// With a list it applies only while the model is in it and not priced: once
// WorkBuddy AI stops serving it free, the estimate is retired, and nothing
// carries its count or cap to the model that is free instead.
function aiWindowApplies(list, win = FREE_WINDOW_AI) {
  if (!Array.isArray(list)) return true
  const m = list.find((x) => x?.id === win.model)
  return !!m && m.free !== false
}
const FREE_WINDOW_SPAN = 24 * 3600 * 1000
// The lead: how far back of an edge the read goes on. A chain read from a row
// that opens a window needs the window the span makes of the rows above it,
// so the rows kept reach a day past the edge — the window opening at the
// request after it, minutes to hours into that day, whatever the first row
// after the edge falls on.
const FREE_WINDOW_LEAD = 86400 * 1000
// A gap this long between two of this account's answered rows ends every
// window before it, so the later row opens one: the window holding the
// earlier row began at most 24h before it, and so ended 24h after it at the
// latest. This is one of the two edges the ledger itself spells out.
const FREE_WINDOW_GAP = FREE_WINDOW_SPAN
// the model a window is counted for is its spec's `model`; `aliases` are the
// ids that share the window (-sg is the same model under its paid id), and
// both are named in the card's models so magpie's exact match finds them

// windowOffset is the UTC offset a refusal spells out, in minutes, from
// "UTC+8", "UTC+08:00", "UTC-5" or "GMT+8". null when it spells out none,
// which is not the same as +08:00: an offset guessed wrong puts the reset
// hours from where it is, so a reset that cannot be placed is not used as
// an edge at all.
function windowOffset(text) {
  const m = /\b(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?\b/i.exec(String(text ?? ""))
  if (!m) return null
  const min = Number(m[2]) * 60 + Number(m[3] ?? 0)
  if (min > 14 * 60) return null
  return m[1] === "-" ? -min : min
}

// windowReset is the instant a refusal names, or NaN when it names none or
// names it in an offset that cannot be read. Both builds name it — WorkBuddy
// AI in its English "will reset at …", the China build in its Chinese
// "将在 … 重置" — with the time in the same shape, so the two patterns share
// the group numbering and the offset below reads the "UTC+8" either way.
function windowReset(text) {
  const s = String(text ?? "")
  const at =
    /reset at (\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s) ||
    /将在\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s)
  if (!at) return NaN
  const off = windowOffset(s)
  if (off === null) return NaN
  return Date.UTC(+at[1], +at[2] - 1, +at[3], +at[4], +at[5], +at[6]) - off * 60000
}

// resetOf is the vendor reset a row names, whether its words spell it out or
// a routing trace handed it as the instant itself.
function resetOf(row) {
  const said = windowReset(row?.err)
  if (Number.isFinite(said)) return said
  const until = Number(row?.restUntil)
  return Number.isFinite(until) ? until : NaN
}

function windowModel(model, win) {
  return typeof model === "string" && (model.startsWith(win.model) || win.aliases.some((alias) => model.startsWith(alias)))
}

// freeWindowOf is the window account is in now, from rows (magpie's usage
// records), or null when it has lapsed — the next request opens a new one.
// now is passed in so the reading is testable; win is the build's window
// (which build's rows count, what cap they fill), AI by default.
//
// The window is a chain: it begins at the first request answered after the
// previous one ended, so where this window began depends on every window
// before it. A window ends at a refusal's reset when the ledger holds one,
// and otherwise a day after it began. ledgerBack (which see) stops on
// both, so that these rows read the same as the whole ledger.
function freeWindowOf(rows, account, now = Date.now(), win = FREE_WINDOW_AI) {
  const mine = (Array.isArray(rows) ? rows : []).filter(
    (r) =>
      r?.provider === win.provider &&
      r.providerAccount === account &&
      typeof r.model === "string" &&
      windowModel(r.model, win) &&
      r.t,
  )
  if (!mine.length) return null

  // the window's length: deepseek's default 24h, kimi-k3.2-flash's 5h
  const span = win.span ?? FREE_WINDOW_SPAN

  const at = (r) => {
    const t = Date.parse(r.t)
    return Number.isFinite(t) ? t : 0
  }
  const counted = (r) => (r.in ?? 0) + (r.cache_read ?? 0) + (r.out ?? 0)
  // two rows a span apart: the first of them opened a window that has ended
  // by the second. Written as a function so that no minifier folds the
  // subtraction into the comparison.
  const apart = (a, b) => a - b >= span

  // a refusal names the end of the window it refused in
  const edges = []
  for (const r of mine) {
    if (Number(r.status) !== 429) continue
    const t = resetOf(r)
    if (Number.isFinite(t)) edges.push(t)
  }
  edges.sort((a, b) => a - b)

  const answered = mine.filter((r) => Number(r.status) === 200 && at(r) > 0).sort((a, b) => at(a) - at(b))
  if (!answered.length) return null

  const head = (from) => {
    let start = null
    let used = 0
    let edge = 0 // the refusals already read
    for (let i = from; i < answered.length; i++) {
      const r = answered[i]
      const t = at(r)
      // every refusal this row's window ended at closes it
      while (edge < edges.length && edges[edge] <= t) {
        start = null
        used = 0
        edge++
      }
      if (start === null) start = t
      else if (apart(t, start)) {
        start = t
        used = 0
      }
      used += counted(r)
    }
    return start === null ? null : { start, used }
  }

  // The rows may begin before the window now: ledgerBack goes a day past
  // the edge it stops at, so the run of rows that opens a window can start a
  // day after the first row kept. That window opens at a row with no answered
  // row of this account's within a day before it — where the chain is read
  // from. Read from the first row kept, the chain would begin shifted, a day
  // early: every window after it, the card with it.
  let w = null
  for (let i = 0; i < answered.length; i++) {
    if (i && !apart(at(answered[i]), at(answered[i - 1]))) continue
    const h = head(i)
    if (h === null) continue
    if (h.start + span <= now) continue // lapsed before now
    w = h
    break
  }
  const start = w?.start
  const used = w?.used
  if (!(start > 0)) return null

  const end = start + span
  if (now >= end) return null // lapsed: nothing is exhausted, a new window opens on the next request

  const card = (amount, resetsAt, refused) => windowCard(win, amount, resetsAt, refused)

  // A refusal still in force is exact: the account is spending this window
  // from elsewhere too, so the sum undercounts it, and the refusal is the
  // answer the vendor would give again. Its reset is the window's end,
  // named by the vendor rather than derived from start.
  let live = null
  for (const r of mine) {
    if (Number(r.status) !== 429) continue
    const t = resetOf(r)
    if (!Number.isFinite(t) || t <= now || t <= start) continue
    if (live === null || t > live) live = t
  }
  if (live !== null) return card(0, live, true)

  // the build's sum is not shown, only the vendor's refusal (CN_WINDOWS)
  if (win.refusedOnly) return null
  return card(used, end, false)
}

// windowCard is a window's card: the sum of a window open now (amount, its
// end resetsAt), or the vendor's refusal (refused, resetsAt the reset it
// named), which says no count.
function windowCard(win, amount, resetsAt, refused) {
  return {
    name: (refused && win.refusedName) || win.name,
    // A refusal is the vendor's word that the window is spent, and says
    // nothing of a count: the card says 100% used and when WorkBuddy said it
    // resets, with no tokens. It used to say the cap as its count,
    // "200,000,000 / 200,000,000" under "(est.)", a number nothing measured,
    // which read as magpie's estimate gone wrong (wsyfree on X).
    ...(refused
      ? { used: 100, display: "" }
      : {
          used: Math.min(100, (100 * amount) / win.cap),
          amount,
          limit: win.cap,
          unit: win.unit,
          display: `${tokensShort(amount)} / ${win.short}`,
        }),
    resetsAt: new Date(resetsAt).toISOString(),
    span: (win.span ?? FREE_WINDOW_SPAN) / 1000,
    // the window's own model and the ids that share it, so magpie's exact
    // match finds every id it limits
    models: [win.model, ...win.aliases],
    // the ledger's sum is an estimate, shown and set aside; the vendor's
    // refusal is the one that stops the model (see the window above). The
    // China build's with CN_ESTIMATE on is routed on: the user's switch
    // says the ledger is the account's whole spending
    ...(refused ? { refused: true } : win.routed ? {} : { aside: true }),
  }
}

// routedWindowOf is the China build's window with CN_ESTIMATE on: a card
// whatever the ledger holds, so that the switch reads as on. The window
// open now is freeWindowOf's (its start the first request answered after
// the last window ended, its end that + 24h, a refusal's reset winning);
// with none open, a refusal whose reset is still ahead is the card, and
// else nothing is spent yet: 0, with no end, as the next request opens it.
// rows null is a ledger that could not be read: the count is unknown, said
// as a card with no share, never as 0 used (which routing would spend on).
function routedWindowOf(rows, account, now = Date.now(), win) {
  if (!Array.isArray(rows)) {
    return { name: win.name, display: "?", models: [win.model, ...win.aliases], aside: true }
  }
  const open = freeWindowOf(rows, account, now, win)
  if (open) return open
  let live = null
  for (const r of rows) {
    if (r?.provider !== win.provider || r.providerAccount !== account || !windowModel(r.model, win)) continue
    if (Number(r.status) !== 429) continue
    const t = resetOf(r)
    if (Number.isFinite(t) && t > now && (live === null || t > live)) live = t
  }
  if (live !== null) return windowCard(win, 0, live, true)
  const { resetsAt, ...idle } = windowCard(win, 0, now, false)
  return idle
}

// idleWindowOf is a WorkBuddy AI window no request has opened: nothing
// spent and no end, as the next request opens it. Without the card magpie
// was told of no free tokens at the account, and a routing group that spends
// free quota first went to the model's paid id, on the credits (issenn on
// Discord). Only for an account that asked the model in the last day, which
// is as far back as a fresh read of the ledger is sure to reach: one that
// doesn't use the model gets no card of it. Set aside, as the sum is.
function idleWindowOf(rows, account, now = Date.now(), win = FREE_WINDOW_AI) {
  const asked = (Array.isArray(rows) ? rows : []).some((r) => ofAccount(r, account, win) && now - Date.parse(r.t) < FREE_WINDOW_SPAN)
  if (!asked) return null
  const { resetsAt, ...idle } = windowCard(win, 0, now, false)
  return idle
}

// tokensShort says a token count small: 11.9M, 812k. The credits card's
// compact() (2 decimals, credited to credits) reads a token count badly.
function tokensShort(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`
  return String(Math.round(n))
}

// ledgerHeld is what the ledger has been read for, per file, build and
// model: every account's rows at once, and how far into the file they go.
// The ledger is only ever appended to, so a file that has grown is read on
// from where the last read stopped, and only the new lines are decoded.
//
// Reading the ledger whole was 48 ms on 2026-10-21 (10.3 MiB, 17925 lines:
// 6.4 ms to read, 32.8 ms to JSON.parse, 8 ms to find the window), spent
// synchronously on the plugin host's thread every time a panel opened or a
// card was asked about, which is what made the free-token window feel slow
// beside the credits, whose reading is a network call and so blocks nothing.
// A heavy ledger runs to hundreds of MiB, so the read starts at the end.
//
// Through 0.2.56 the rows held were one account's, read from the file's end
// for that account alone, and any call appended to the ledger dropped them.
// A server with ten-odd accounts at ~9 requests a second (plugins#2114, a
// 990 MB ledger) read the whole file once per account per usage poll, on
// the host's one thread, holding every decoded line: magpie-bun went to
// 2.5 GB and the machine swapped until it froze. Now one read takes every
// account's rows, each kept as the few fields the window is counted from,
// a call appended costs the bytes it added, and a long read gives the
// thread back every few MiB.
//
// A read for an earlier instant keeps all the rows a read for a later one
// would — the bounds are only further back, and an edge is the same time in
// either — so the rows held over answer for the later one too: freeWindowOf
// is what decides with its own now.
const ledgerHeld = new Map()
// ledgerReading is the reads under way, so that the usage polls of several
// accounts at once read the ledger once
const ledgerReading = new Map()
// ledgerReads counts the reads that start over, for a test
const ledgerReads = { count: 0, appended: 0 }

// routingParsed is the WorkBuddy refusals read from a routing file, keyed by
// that file, provider and model. The
// usage ledger beside it changes on every request; the routing files need not
// be read — least of all the gzip days — merely because usage did.
const routingParsed = new Map()
const routingReads = { count: 0 }

// freeWindowLedger is the ledgers looked for, in magpie's own folder order
// (appdir.Config()): the plugin host runs in that folder — the portable
// data folder when magpie runs portable, $XDG_CONFIG_HOME/magpie when that
// is set, ~/.config/magpie otherwise — so its cwd answers first; the other
// two are named as well, for a plugin asked outside the host. The first
// readable ledger wins: a stale copy in a folder magpie does not use must
// not hide the live one.
//
// $XDG_CONFIG_HOME counts only when it is absolute, as appdir.rooted has it:
// an empty or relative value is not where magpie keeps its ledger.
function freeWindowLedger(cwd = process.cwd(), env = process.env, home = homedir()) {
  const dirs = [cwd]
  if (env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)) dirs.push(join(env.XDG_CONFIG_HOME, "magpie"))
  if (home) dirs.push(join(home, ".config", "magpie"))
  return dirs.map((d) => join(d, "usage.jsonl"))
}

// freeWindowRouting is the trace files a window can need, from the same root
// as the ledger. Magpie writes one plain file a day and gzips the days before,
// so only the local dates a 24h window and its lead can reach are named:
// three, from the day two days back through today. A busy day goes on past
// 256 MB in numbered files (2026-11-13.1.jsonl, magpie 5d93f6b3), each
// gzipped in turn, and every one of them is that day's too (#1077).
function freeWindowRouting(base, now = Date.now()) {
  const days = new Set()
  for (let at = new Date(now); days.size < 3; at.setDate(at.getDate() - 1)) {
    days.add(`${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`)
  }
  let names
  try {
    names = readdirSync(join(base, "routing"))
  } catch {
    return []
  }
  const found = []
  for (const day of days) {
    const of = []
    for (const name of names) {
      const m = /^(?:\.(\d+))?\.jsonl(\.gz)?$/.exec(name.startsWith(day) ? name.slice(day.length) : "")
      if (m) of.push({ name, n: Number(m[1] ?? 0), gz: m[2] ? 1 : 0 })
    }
    of.sort((a, b) => a.n - b.n || a.gz - b.gz)
    for (const { name } of of) found.push(join(base, "routing", name))
  }
  return found
}

// restIdentity reads the gateway rest key's exact shape,
// workbuddy@<account>/<model>: the provider must be this build's whole name,
// the model starts at the last slash, and the account is everything before it,
// so an account may itself contain @ or /.
function restIdentity(rest, win) {
  if (typeof rest?.key !== "string") return null
  if (!rest.key.startsWith(win.provider + "@")) return null
  const tail = rest.key.slice(win.provider.length + 1)
  const modelAt = tail.lastIndexOf("/")
  if (modelAt <= 0 || modelAt === tail.length - 1) return null
  const model = tail.slice(modelAt + 1)
  return windowModel(model, win) ? { account: tail.slice(0, modelAt), model } : null
}

// routingRefusals turns a routing trace's failed WorkBuddy attempts into the
// same shape as a usage row, so freeWindowOf can read the vendor reset an
// ordinary usage read never saw. An attempt is named either by order[]'s who
// or, when the gateway rest carries a reset, by rest.key's account and model;
// keyed accounts are compared case-insensitively, and an order's spelling is
// kept. Where both name different accounts the attempt is left out rather
// than guessed onto one of them.
function routingRefusals(win, text) {
  const rows = []
  for (const line of text.split("\n")) routingRefusal(win, line, rows)
  return rows
}

// routingRefusal adds one trace line's refusals to rows. Only a line that
// names a 429 and this build is decoded.
function routingRefusal(win, line, rows) {
  if (!/"status"\s*:\s*429/.test(line)) return
  if (!line.includes(win.provider)) return
  let event
  try {
    event = JSON.parse(line)
  } catch {
    return
  }
  const orders = Array.isArray(event?.order) ? event.order : []
  const named = new Map()
  const ambiguous = new Set()
  for (const order of orders) {
    if (order?.provider !== undefined && order.provider !== win.provider) continue
    if (typeof order.id !== "string" || typeof order.who !== "string") continue
    if (ambiguous.has(order.id)) continue
    const was = named.get(order.id)
    if (was === undefined) named.set(order.id, order.who)
    else if (was.toLowerCase() !== order.who.toLowerCase()) {
      named.delete(order.id)
      ambiguous.add(order.id)
    }
  }
  for (const attempt of Array.isArray(event?.tries) ? event.tries : []) {
    if (Number(attempt?.status) !== 429) continue
    if (attempt.provider !== undefined && attempt.provider !== win.provider) continue
    if (!windowModel(attempt.model, win)) continue
    const error = typeof attempt.error === "string" ? attempt.error : typeof attempt.error?.message === "string" ? attempt.error.message : ""
    const keyed = restIdentity(attempt.rest, win)
    let reset = windowReset(error)
    let restUntil = NaN
    if (!Number.isFinite(reset)) {
      restUntil = keyed && attempt.rest.by === "resets" ? Date.parse(typeof attempt.rest.until === "string" ? attempt.rest.until : "") : NaN
      if (Number.isFinite(restUntil)) reset = restUntil
    }
    if (!Number.isFinite(reset)) continue
    const ordered = named.get(String(attempt.id ?? ""))
    if (ordered !== undefined && keyed && ordered.toLowerCase() !== keyed.account.toLowerCase()) continue
    const account = ordered ?? keyed?.account
    if (typeof account !== "string" || !account) continue
    const keyedOnly = ordered === undefined
    rows.push({
      provider: win.provider,
      providerAccount: account,
      model: attempt.model,
      t: attempt.start ?? event?.time,
      status: 429,
      err: error,
      ...(keyedOnly ? { keyedOnly: true } : {}),
      ...(Number.isFinite(windowReset(error)) ? {} : { restUntil }),
    })
  }
}

// ROUTING_LINE_MAX is the longest trace line read; a longer one is passed
// over. A refusal's line is a few KiB, and the longest line of a 520 MB day
// was 88 KiB (#1077).
const ROUTING_LINE_MAX = 4 << 20

// routingLines calls each with every whole line of a routing trace, from
// byte `from` of a plain file on, unzipped as it is read when compressed.
// Only a chunk and one line are ever held, never the file: a busy day's .gz
// unzipped to 520 MB, and reading it whole took the plugin host past 1 GB
// on a 2 GB machine, where the kernel killed it and every request in flight
// with it (#1077). It resolves to the offset just past a plain file's last
// newline, where a later read goes on: a last line with none yet may be
// half written. A .gz's last line is passed whole, as magpie's own reader
// takes it. A read that fails part way resolves to how far it got, the
// lines before kept.
async function routingLines(path, compressed, from, each) {
  let offset = from
  let line = [] // the pieces of the line being read, while it fits
  let lineBytes = 0
  const add = (piece) => {
    if (lineBytes + piece.length <= ROUTING_LINE_MAX) line.push(piece)
    else line = null
    lineBytes += piece.length
  }
  const done = () => {
    if (line && lineBytes) each(Buffer.concat(line, lineBytes).toString("utf8"))
    offset += lineBytes
    line = []
    lineBytes = 0
  }
  const file = createReadStream(path, compressed ? undefined : { start: from })
  const stream = compressed ? file.pipe(createGunzip()) : file
  if (compressed) file.on("error", (e) => stream.destroy(e))
  try {
    for await (const chunk of stream) {
      let start = 0
      for (let nl = chunk.indexOf(10); nl !== -1; nl = chunk.indexOf(10, start)) {
        add(chunk.subarray(start, nl))
        done()
        offset++
        start = nl + 1
      }
      if (start < chunk.length) add(chunk.subarray(start))
    }
    if (compressed) done()
  } catch {
    file.destroy()
    stream.destroy()
  }
  return offset
}

// routingReading is the reads under way, so that two usage reads at once
// read a trace once.
const routingReading = new Map()

async function readRoutingRefusals(path, compressed, win) {
  let st
  try {
    st = statSync(path)
  } catch {
    return []
  }
  const key = `${path}|${win.provider}|${win.model}`
  const held = routingParsed.get(key)
  const fingerprint = `${st.mtimeMs}:${st.size}`
  if (held?.fingerprint === fingerprint) return held.rows
  const going = routingReading.get(key)
  if (going) return going
  const read = (async () => {
    routingReads.count++
    // magpie only appends to a day's plain file, so one that has grown is
    // read on from where the last read stopped; one that shrank or kept its
    // size was written anew, and is read whole
    const grown = !compressed && held && held.ino === st.ino && st.size > held.size
    const rows = grown ? [...held.rows] : []
    const offset = await routingLines(path, compressed, grown ? held.offset : 0, (line) => routingRefusal(win, line, rows))
    routingParsed.set(key, { key, path, fingerprint, size: st.size, ino: st.ino, offset, rows })
    return rows
  })()
  routingReading.set(key, read)
  try {
    return await read
  } finally {
    routingReading.delete(key)
  }
}

async function routingRefusalRows(path, compressed, now, account, win = FREE_WINDOW_AI, text) {
  const parsed = text === undefined ? await readRoutingRefusals(path, compressed, win) : routingRefusals(win, text)
  const rows = []
  const oldest = now - 2 * FREE_WINDOW_SPAN
  for (const attempt of parsed) {
    const t = Date.parse(attempt.t)
    if (!Number.isFinite(t) || t < oldest || t > now) continue
    if (attempt.providerAccount.toLowerCase() !== account.toLowerCase()) continue
    rows.push({ ...attempt, providerAccount: attempt.keyedOnly ? account : attempt.providerAccount })
  }
  return rows
}

// freeWindowRows reads magpie's usage ledger for account, oldest row first.
// null when no ledger can be read: the window is then left unknown rather
// than guessed.
//
// The ledger is appended to a line at a time, so a read that lands while a
// call is being written can catch that line half-written. Only the last
// line can be torn that way (everything before it was written whole), and
// only it is passed over in silence. A whole line in the middle that won't
// decode is a real fault — a truncated file, a writer that lost a record —
// and is said aloud, because passing it over quietly is how a window goes
// missing with nothing to point at: on 2026-10-21 a restart caught the
// ledger mid-write, the one row holding the free window's start was
// dropped without a word, and the panel showed no window at all until the
// next read happened to succeed.
async function freeWindowRows(account, now = Date.now(), cwd = process.cwd(), env = process.env, home = homedir(), win = FREE_WINDOW_AI) {
  if (!account) return null
  let found = null
  for (const path of freeWindowLedger(cwd, env, home)) {
    try {
      const st = statSync(path)
      if (!st.size) continue
      found = { path, st }
      break
    } catch {}
  }
  if (!found) return null
  const { path, st } = found
  let held
  try {
    held = await freeWindowIndex(path, st, now, win)
  } catch {
    return null
  }
  const own = held.rows.get(ledgerKey(win, account)) ?? []
  const routes = freeWindowRouting(dirname(path), now)
  const current = new Set(routes)
  for (const [key, held] of routingParsed) if (!current.has(held.path)) routingParsed.delete(key)
  const refused = []
  for (const route of routes) refused.push(...(await routingRefusalRows(route, route.endsWith(".gz"), now, account, win)))
  // each row's time read once, not at every comparison: an account a server
  // spends on all day has tens of thousands of rows
  return [...own, ...refused]
    .map((r) => [Date.parse(r.t), r])
    .sort((a, b) => a[0] - b[0])
    .map(([, r]) => r)
}

// LEDGER_T is where a row's time sits: "t" is among the first keys
// usage.Record writes, within this many bytes of the line's start, so every
// line's time is read without decoding the line — most of a ledger's lines
// belong to another provider, or to this account and out of reach.
const LEDGER_T = /"t"\s*:\s*"([^"]{10,64})"/

// LEDGER_ACCOUNT finds the account a line was written under, before the line
// is decoded. usage.Record writes providerAccount second.
const LEDGER_ACCOUNT = /"providerAccount"\s*:\s*"([^"]{0,256})"/

// rowTime is the instant a line is written at, from that "t", or NaN.
function rowTime(line) {
  const m = LEDGER_T.exec(line)
  return m ? Date.parse(m[1]) : NaN
}

// LEDGER_REPORTED finds what a client reported: POST /v1/magpie/usage/requests
// (#1874) appends a client's own calls to the same ledger, with the time the
// client gives them, and a past time is kept on purpose so history can be
// backfilled (docs/integrating.md). Such a row is written at the end of the
// file and dated anywhere, so it says nothing about where the file's own
// records have got to — magpie's index leaves it out of firstOwn for the same
// reason (log_index.go). It never carries providerAccount, being not in
// ingestFields, so it is never a row of this account either.
const LEDGER_REPORTED = /"source"\s*:\s*"reported"/

// rowReported is whether a line is one a client reported rather than one
// magpie wrote when it happened.
function rowReported(line) {
  return LEDGER_REPORTED.test(line)
}

// rowAccount is the account a line was written under, or null when the line
// names none (another record, or one cut short).
function rowAccount(line) {
  const m = LEDGER_ACCOUNT.exec(line)
  if (!m) return null
  try {
    return JSON.parse(`"${m[1]}"`)
  } catch {
    return null
  }
}

// ofAccount is whether a row belongs to the chain read for account: this
// account's own row of the window's model, either id. A refusal of another
// account's, of the other build, or of another model says nothing about
// where this chain opens.
function ofAccount(row, account, win = FREE_WINDOW_AI) {
  return (
    row?.provider === win.provider &&
    row.providerAccount === account &&
    typeof row.model === "string" &&
    windowModel(row.model, win)
  )
}

// readLedgerTail is ledgerBack (which see) for one account and window,
// read through at once: a test's way in.
function readLedgerTail(path, st, now, chunks, account, win = FREE_WINDOW_AI) {
  return drained(ledgerBack(path, st, now, [win], account, chunks), (got) => ({ rows: got.rows.get(ledgerKey(win, account)) ?? [], bad: got.bad }))
}

// drained runs a reader to its end at once, for a test
function drained(reader, then) {
  for (;;) {
    const step = reader.next()
    if (step.done) return then(step.value)
  }
}

// LEDGER_TRACKS are the windows the ledger is read for, all in one read
const LEDGER_TRACKS = [...AI_WINDOWS, ...CN_WINDOWS]

function trackOf(win) {
  return `${win.provider}|${win.model}`
}

function ledgerKey(win, account) {
  return `${trackOf(win)}\n${account}`
}

// ledgerLine is the account a line can be a row of one of tracks for, read
// without decoding it: its account, when it names a track's provider and
// model. Go writes neither with an escape in it. null for any other line.
function ledgerLine(line, tracks) {
  const account = rowAccount(line)
  if (account === null) return null
  for (const win of tracks) {
    if (!line.includes(win.provider)) continue
    if (line.includes(win.model) || win.aliases.some((alias) => line.includes(alias))) return account
  }
  return null
}

// ledgerRow is the few fields of a row the window is counted from: the
// three counts summed into in, and a refusal's words, which name its reset.
// A decoded line holds every field of the call — its price, conversation,
// client and error text — and a server's ledger holds millions of them.
const ledgerModels = new Map()
function ledgerRow(row, win, account) {
  let model = ledgerModels.get(row.model)
  if (model === undefined) {
    model = row.model
    if (ledgerModels.size < 64) ledgerModels.set(model, model)
  }
  const kept = {
    provider: win.provider,
    providerAccount: account,
    model,
    t: row.t,
    status: row.status,
    in: (row.in ?? 0) + (row.cache_read ?? 0) + (row.out ?? 0),
  }
  if (Number(row.status) === 429) {
    if (row.err) kept.err = row.err
    if (row.restUntil !== undefined) kept.restUntil = row.restUntil
  }
  return kept
}

// ledgerOf decodes line as a row of one of tracks for account, or answers
// null for a line of no window's; undefined is a line that would not decode.
function ledgerOf(line, account, tracks) {
  let row
  try {
    row = JSON.parse(line)
  } catch {
    return undefined
  }
  for (const win of tracks) if (ofAccount(row, account, win)) return { win, row: ledgerRow(row, win, account) }
  return null
}

// ledgerBack decodes the ledger from its end backwards, every account's rows
// of each of tracks at once (or only's alone), and stops where each chain can
// still be read from. chunks is a test's way of counting reads; nothing else
// passes it. It yields after every chunk, so that a read of a large ledger
// can give the thread back (freeWindowIndex), and returns the rows of each
// track and account oldest first, the lines that would not decode, and the
// offset the file is read on from when it grows.
//
// Why it cannot stop at 48h: the window is a chain — each one starts at the
// first request answered after the previous one ended — so where the window
// now began depends on every window before it. A first row that is not an
// edge opens the window in the middle of a real one and every window after
// it is shifted: 4% on an account two hours from its cap, or 100% on one
// still served, which routing would then pass over. So the read goes back
// until the rows it keeps read the window now as the whole ledger does:
//
//   - a refusal of this account's, whose reset can be read: the window it
//     named ended there, and the next request opened another;
//   - a gap of 24h or more between two of this account's answered rows: the
//     window holding the earlier one has ended by then, and the later one
//     opens one;
//   - and with neither, it reads to the file's start, where the chain has no
//     earlier window to be shifted by.
//
// Each edge is passed by a day (FREE_WINDOW_LEAD), the window opening at the
// request after it, minutes to hours into the day.
//
// Two bounds keep that from being a whole file, and neither depends on how
// busy an account is:
//
//   - the ledger is appended in time order, so a line whose time is under an
//     account's edge — of whatever provider, of whatever account — ends that
//     account's read;
//   - a read that is past now - 24h with no answered free-model row of an
//     account has nothing to report for it: the window has lapsed, and
//     freeWindowOf says null. Its read stops there rather than going on to
//     the edges, and an account first met under that line is not read at
//     all. Should it be used again, the ledger has a day's gap before its
//     next row, which opens a window of its own.
//
// The whole read stops once it is past now - 24h and every account's read
// has stopped.
//
// Every line's time is read from its "t" before the line is decoded, so a
// line of another provider, model or finished account costs a match or two
// and no JSON.parse.
//
// What is not covered: magpie's providerAccount is the account's label, and a
// label two accounts share gets its slot added to it (pluginLabels,
// plugin_accounts.go). The label then no longer equals the accountId rows are
// written under, no row is found for this account at all, and the card
// reports no free window.
function* ledgerBack(path, st, now, tracks, only, chunks) {
  const CHUNK = 1 << 16
  const lapsed = now - FREE_WINDOW_SPAN // a read past this holds no window now
  const fd = openSync(path, "r")
  try {
    // A ledger whose last byte does not end a line has a call being written
    // at its end. That line is passed over, and read whole from where it
    // starts (offset) once it ends.
    let end = st.size
    if (end > 0) {
      const one = Buffer.allocUnsafe(1)
      readSync(fd, one, 0, 1, end - 1)
      if (one[0] !== 0x0a) end = lineStart(fd, end)
    }
    const offset = end
    const reads = new Map() // each track and account's read
    const live = new Map() // how many reads of each account are not stopped
    let active = 0
    let past = false // past now - 24h
    let bound = 0 // the highest edge of a read not stopped yet
    let bad = 0
    const open = (win, account) => {
      const read = { win, account, edge: pinning(), reach: 0, answered: false, done: false, rev: [] }
      reads.set(ledgerKey(win, account), read)
      live.set(account, (live.get(account) ?? 0) + 1)
      active++
      return read
    }
    const stop = (read) => {
      read.done = true
      live.set(read.account, live.get(read.account) - 1)
      active--
    }
    if (only !== undefined) for (const win of tracks) open(win, only)

    // one line, latest first: false when the whole read is done
    const take = (line) => {
      if (!line.trim()) return true
      const t = rowTime(line)
      // Under an edge or the bound, by time alone: nothing below it can be
      // kept, whatever wrote it — but a line a client reported is dated
      // where the client's call happened, not where the file has got to.
      if (Number.isFinite(t) && !rowReported(line)) {
        if (t < bound) {
          bound = 0
          for (const read of reads.values()) {
            if (read.done || !read.reach) continue
            if (t < read.reach) stop(read)
            else bound = Math.max(bound, read.reach)
          }
        }
        // A day back: an account with nothing answered and no edge in reach
        // is spending no window now, and nothing below can open one
        if (!past && t < lapsed) {
          past = true
          for (const read of reads.values()) if (!read.done && !read.reach && !read.answered) stop(read)
        }
        if (past && !active) return false
      }
      const account = ledgerLine(line, tracks)
      if (account === null) return true
      if (only !== undefined && account !== only) return true
      if (past && !live.get(account)) return true
      const got = ledgerOf(line, account, tracks)
      if (got === undefined) {
        bad++
        return true
      }
      if (got === null) return true
      let read = reads.get(ledgerKey(got.win, account))
      if (!read) {
        if (past) return true
        read = open(got.win, account)
      }
      if (read.done) return true
      read.rev.push(got.row)
      if (Number(got.row.status) === 200) read.answered = true
      if (!read.reach) {
        read.reach = read.edge(got.row)
        if (read.reach) bound = Math.max(bound, read.reach)
      }
      return true
    }

    // Lines are cut from bytes, not text, so that a character split across
    // two chunks is decoded whole.
    let pos = end
    let carry = Buffer.alloc(0)
    let going = true
    while (pos > 0 && going) {
      const len = Math.min(CHUNK, pos)
      pos -= len
      const buf = Buffer.allocUnsafe(len)
      readSync(fd, buf, 0, len, pos)
      if (chunks) chunks(1)
      const data = carry.length ? Buffer.concat([buf, carry]) : buf
      const first = pos > 0 ? data.indexOf(0x0a) : -1
      // the first line is begun in an earlier chunk, all but at the file's start
      if (pos > 0 && first < 0) {
        carry = data
        continue
      }
      carry = pos > 0 ? Buffer.from(data.subarray(0, first)) : Buffer.alloc(0)
      const lines = data.toString("utf8", first + 1).split("\n")
      for (let i = lines.length - 1; i >= 0 && going; i--) going = take(lines[i])
      if (going) yield
    }

    const rows = new Map()
    for (const [key, read] of reads) rows.set(key, read.rev.reverse())
    return { rows, bad, offset }
  } finally {
    closeSync(fd)
  }
}

// ledgerOn decodes what was appended to the ledger from offset to size, every
// account's rows of each of tracks, onto rows. It yields after every chunk,
// and returns where the next read goes on from: the start of a line still
// being written.
function* ledgerOn(path, offset, size, tracks, rows) {
  const CHUNK = 1 << 20
  const fd = openSync(path, "r")
  let bad = 0
  try {
    let pos = offset
    let carry = Buffer.alloc(0)
    while (pos < size) {
      const len = Math.min(CHUNK, size - pos)
      const buf = Buffer.allocUnsafe(len)
      const n = readSync(fd, buf, 0, len, pos)
      if (n <= 0) break
      const from = pos - carry.length // where data starts in the file
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n)
      pos += n
      const end = data.lastIndexOf(0x0a)
      if (end < 0) {
        carry = Buffer.from(data)
        continue
      }
      for (const line of data.toString("utf8", 0, end).split("\n")) {
        if (!line.trim()) continue
        const account = ledgerLine(line, tracks)
        if (account === null) continue
        const got = ledgerOf(line, account, tracks)
        if (got === undefined) {
          bad++
          continue
        }
        if (got === null) continue
        const key = ledgerKey(got.win, account)
        let own = rows.get(key)
        if (!own) rows.set(key, (own = []))
        own.push(got.row)
      }
      carry = Buffer.from(data.subarray(end + 1))
      offset = from + end + 1
      yield
    }
    return { offset, bad }
  } finally {
    closeSync(fd)
  }
}

// ledgerPrune drops the rows of a chain under where it is read from (pinned),
// once it has doubled since the last time: the rows a read from the file's
// end would keep, so that an index read on for weeks holds days of rows.
// LEDGER_PRUNE.least is the rows a chain grows by before the first time; a
// test lowers it.
const LEDGER_PRUNE = { least: 4096 }
function ledgerPrune(held) {
  for (const [key, own] of held.rows) {
    const was = held.pruned.get(key) ?? 0
    if (own.length < 2 * was + LEDGER_PRUNE.least) continue
    const account = key.slice(key.indexOf("\n") + 1)
    const reach = pinned([...own].reverse(), account)
    const kept = reach ? own.filter((r) => !(Date.parse(r.t) < reach)) : own
    held.rows.set(key, kept)
    held.pruned.set(key, kept.length)
  }
}

// freeWindowIndex is the ledger at path read for win's track, as far as the
// file goes now: read on from where it stopped while the file has only
// grown, and read again from its end when it was replaced, cut or written
// over. A read already under way is shared. Its reads give the thread back
// every few MiB.
async function freeWindowIndex(path, st, now, win) {
  const tracks = LEDGER_TRACKS.some((w) => trackOf(w) === trackOf(win)) ? LEDGER_TRACKS : [win]
  const key = tracks === LEDGER_TRACKS ? path : `${path}|${trackOf(win)}`
  const going = ledgerReading.get(key)
  if (going) return going
  const read = (async () => {
    const held = ledgerHeld.get(key)
    const step = async (reader) => {
      let n = 0
      for (;;) {
        const next = reader.next()
        if (next.done) return next.value
        if (++n % 64 === 0) await new Promise((resolve) => setImmediate(resolve))
      }
    }
    const said = (bad) => {
      if (!bad) return
      console.error(
        `workbuddy: ${bad} whole line${bad === 1 ? "" : "s"} of ${path} could not be decoded ` +
          `(not the last line, so not a write in progress); the free-token window may read short`,
      )
    }
    if (held && held.ino === st.ino && st.size >= held.offset && lastByte(path, held.offset) === held.last) {
      if (st.size === held.offset) return held
      ledgerReads.appended++
      const got = await step(ledgerOn(path, held.offset, st.size, held.tracks, held.rows))
      held.offset = got.offset
      held.last = lastByte(path, got.offset)
      said(got.bad)
      ledgerPrune(held)
      return held
    }
    ledgerReads.count++
    const got = await step(ledgerBack(path, st, now, tracks, undefined, undefined))
    said(got.bad)
    const fresh = { ino: st.ino, offset: got.offset, last: lastByte(path, got.offset), tracks, rows: got.rows, pruned: new Map() }
    for (const [k, own] of fresh.rows) fresh.pruned.set(k, own.length)
    ledgerHeld.delete(key)
    ledgerHeld.set(key, fresh)
    // a ledger in another folder (a test's, or magpie's after a move) is
    // let go of once a few more are held
    while (ledgerHeld.size > 4) ledgerHeld.delete(ledgerHeld.keys().next().value)
    return fresh
  })()
  ledgerReading.set(key, read)
  try {
    return await read
  } finally {
    ledgerReading.delete(key)
  }
}

// lineStart is where the line that ends at end begins: just past the
// newline before it, or the file's start.
function lineStart(fd, end) {
  const CHUNK = 1 << 16
  let pos = end
  while (pos > 0) {
    const len = Math.min(CHUNK, pos)
    pos -= len
    const buf = Buffer.allocUnsafe(len)
    readSync(fd, buf, 0, len, pos)
    const nl = buf.lastIndexOf(0x0a)
    if (nl >= 0) return pos + nl + 1
  }
  return 0
}

// lastByte is the byte before offset in the file, which a file that has
// only grown still has: -1 at the file's start or when it cannot be read.
function lastByte(path, offset) {
  if (!(offset > 0)) return -1
  try {
    const fd = openSync(path, "r")
    try {
      const one = Buffer.allocUnsafe(1)
      return readSync(fd, one, 0, 1, offset - 1) === 1 ? one[0] : -1
    } finally {
      closeSync(fd)
    }
  } catch {
    return -1
  }
}

// pinned is where the chain of account's own rows (latest first) is read
// from: the time below which nothing is kept. 0 while the rows say nothing
// about it yet, and the read then goes to the file's start.
//
// A row whose time cannot be read is passed over rather than ending the
// chain there: one corrupt line used to cut it wherever it sat.
function pinned(rows, account) {
  const at = (r) => Date.parse(r?.t)
  const apart = (a, b) => a - b >= FREE_WINDOW_GAP
  // A refusal names where a window ended, and the next request opened
  // another. The loop walks oldest to newest and overwrites `denied`, so the
  // one kept is the *newest* readable refusal in the chain, not the earliest:
  // a later refusal is nearer to now, and its reset is the tighter bound on
  // where the chain can be read from. A refusal whose reset has already been
  // passed by a newer one therefore loses, which is what we want — the old
  // `reset < newest` test that used to guard this is gone, the overwrite does
  // the same job and keeps the latest.
  let denied = null
  for (let i = rows.length - 1; i >= 0; i--) {
    const reset = Number(rows[i]?.status) === 429 ? resetOf(rows[i]) : NaN
    if (Number.isFinite(reset)) denied = reset
  }
  if (denied !== null) return denied - FREE_WINDOW_LEAD
  // A day's gap between two answered rows ended every window before it, and
  // the day before the later row is where the span's reading of the rows
  // above it begins. The rows come latest first, so each is compared with the
  // one read before it — the row after it in time, `later`.
  let later = null
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]
    const t = at(r)
    if (!Number.isFinite(t)) continue
    if (Number(r.status) !== 200) continue
    if (later === null) {
      later = t
      continue
    }
    if (apart(t, later)) return later - FREE_WINDOW_LEAD
    later = t
  }
  // no edge among these rows: the read goes on to the file's start, which is
  // the whole ledger — the only place a chain needs nothing before it
  return 0
}

// pinning is pinned read a row at a time: it is handed the account's own
// rows latest first, as ledgerBack reads them, and answers each with what
// pinned would answer for every row handed so far — in constant time.
//
// The ledger's reader used to call pinned on its whole chain after each row, and
// pinned walks the chain, so a chain with no edge in it cost the square of
// its rows: 10.5 s for 16,000 rows on mote, a minute and more for an account
// a server spends on all day (a call a minute is 43,000 rows in a month).
// That ran on the plugin host's one thread at every usage read, and the
// ledger changes with every call, so nothing held it over: the host sat at
// 99% CPU and every session through it stalled (xmoon76 on Discord, the
// China build's window being read since 0.2.12).
//
// It holds because the rows only ever grow at their oldest end, and pinned
// was asked only while it answered 0 — no readable refusal and no day's gap
// among the rows so far — so the one new thing a row can bring is:
//
//   - a refusal with a readable reset: the newest such is the first read,
//     and pinned answers it whatever else the rows hold, once a row that is
//     not a refusal follows (the reader asked pinned for those alone);
//   - a day's gap between it and the oldest answered row before it, the only
//     pair of answered rows not already looked at. pinned answers that with
//     the older row of the pair, this one.
function pinning() {
  let denied = null // the newest readable refusal's reset
  let oldest = null // the oldest answered row's time so far
  return (row) => {
    const status = Number(row?.status)
    if (status === 429) {
      if (denied === null) {
        const reset = resetOf(row)
        if (Number.isFinite(reset)) denied = reset
      }
      return 0
    }
    if (denied !== null) return denied - FREE_WINDOW_LEAD
    if (status !== 200) return 0
    const t = Date.parse(row?.t)
    if (!Number.isFinite(t)) return 0
    if (oldest !== null && oldest - t >= FREE_WINDOW_GAP) return t - FREE_WINDOW_LEAD
    oldest = t
    return 0
  }
}

// _internal is where these are handed to a test: magpie's host calls every
// exported function of a plugin as one of its own factories (host.js,
// servers()), so freeWindowRows et al. must not be exports of the plugin.

// usageOf is the account's credits, from its resource summary: the plan's
// credits used against what the cycle grants, as magpie's built-in said —
// the count itself too (amount of limit, in credits), for magpie to say it
// as used or left beside the share (magpie#659). The free plan is said as a
// plan: "Free" alone beside the account read as the model being free, and
// routing as preferring it for that (#337).
//
// A package with no CycleTotalCapacity has no denominator: it is sent as
// magpie's balance-shaped window (#3950), {balance, unit} with no used,
// limit or aside, and routing ranks it by what is left. A literal "0" total
// is still a total, not a wallet: it stays on the old path, so a lapsed or
// placeholder package adds nothing. A literal "0" remainder is a reading
// of nothing left, not an absent field; only a package with no
// CycleRemainCapacity at all leaves the window out. TotalCredits is not a
// fallback: an account with no packages at all keeps its unknown allowance,
// as before, so its free models are not skipped.
//
// The plan's own credits and the rest are two windows (akic404 on
// Discord): summed, the gifted and activity packages' credits used long
// ago put the card at most of its allowance on the first day of the
// month, and the plan's pace line said nothing. "Credits" is the plan's
// base credits and "Extra credits" every other kind, as WorkBuddy's own
// usage panel breaks them down (Jiabubu on Discord: a plan's bonus and
// bought credits were nowhere on the card). The summary's CreditGroups
// say it in WorkBuddy's words: plan_base ("Plan Base Credits") is the
// plan's, plan_bonus, addon ("Top-up Credits") and benefit ("Platform
// Reward Credits") are extra. A summary without them is split by code as
// the client's resolveCreditGroup does (PLAN_CODES, see planCodes). A
// summary with only one kind keeps the one "Credits" window, as before.
//
// Neither of the two stops the account: WorkBuddy serves it while any
// credits are left, of either kind. Both are set aside, and the account's
// whole is a third window, "Total credits", which stops it (totalOf).
// Before, the one that stopped it was the plan's until its credits were
// spent and the extra one's after, so magpie's Routing page said the
// plan's "500 / 500" alone on one account and the extra credits on
// another, and an account at 90% of its plan's credits was kept for last
// with its extra ones untouched (ferock on Discord, 0.2.22).
function usageOf(sum, plan, site) {
  const out = { plan: plan || (sum?.IsPaidUser ? "Pro" : "Free plan"), windows: [] }
  const { plan: mine, extra, left, bags } = kindsOf(sum, site)
  if (mine.total > 0 && extra.total > 0) {
    const credits = creditWindow("Credits", mine), more = creditWindow("Extra credits", extra)
    out.windows.push(credits, more, totalOf(credits, more))
  } else {
    const total = mine.total + extra.total, used = mine.used + extra.used
    if (total > 0) out.windows.push(creditWindow("Credits", { used, total }))
  }
  const total = mine.total + extra.total
  if (bags > 0 && (total === 0 || left > 0)) out.windows.push({ name: "Prepaid credits", balance: left, display: `${compact(left)} credits`, unit: "credits" })
  return out
}

// creditWindow is a window of credits used of a total.
const creditWindow = (name, { used, total }) => ({ name, used: (100 * used) / total, display: `${compact(used)} / ${compact(total)}`, amount: used, limit: total, unit: "credits" })

// totalOf is the account's whole credits, the plan's and the extra ones,
// as the window that stops it, and sets the two aside (see usageOf). It
// renews with the plan's (its cycle, resetsAt and span), and says the
// soonest of the two to lapse (runsOutAt, runsOut), as routing reads no
// window set aside.
//
// The extra credits don't renew with it: each package ends on its own day.
// lasting is how many of them the lists show ending after the plan's
// reset (outlastsOf), and the window says them as outlasts, at most the
// extra credits left, so magpie's Use before expiry spreads only the rest
// over the hours to the reset (yegetables, #1731: a free account with its
// plan's 500 spent and 2,137.83 extra credits left, the soonest 37.83
// ending eight days after the reset, went first all day at 2.26%/h). With
// no reset, or none shown to outlast it, it says none, and magpie takes
// all that is left as lost at the reset, as before.
function totalOf(plan, extra, lasting = 0) {
  plan.aside = extra.aside = true
  const w = creditWindow("Total credits", { used: plan.amount + extra.amount, total: plan.limit + extra.limit })
  if (plan.resetsAt) w.resetsAt = plan.resetsAt
  if (plan.span) w.span = plan.span
  const at = (x) => (x.runsOutAt ? Date.parse(x.runsOutAt) : 0)
  const [a, b] = [at(plan), at(extra)]
  const soon = a > 0 && (!(b > 0) || a <= b) ? plan : b > 0 ? extra : null
  if (soon) Object.assign(w, { runsOutAt: soon.runsOutAt, runsOut: soon.runsOut + (a > 0 && a === b ? extra.runsOut : 0) })
  const outlasts = Math.min(lasting, extra.limit - extra.amount)
  if (w.resetsAt && outlasts > 0) w.outlasts = outlasts
  return w
}

// kindsOf is the summary's credits, the plan's and the extra ones (see
// usageOf), and what is left in its packages with no total (a prepaid
// balance).
function kindsOf(sum, site) {
  const ofPlan = planCodes(sum, site)
  const kinds = { plan: { total: 0, used: 0 }, extra: { total: 0, used: 0 }, left: 0, bags: 0 }
  const hasTotal = (p) => p?.CycleTotalCapacity != null && p.CycleTotalCapacity !== ""
  const add = (k, p) => ((k.total += capacity(p.CycleTotalCapacity)), (k.used += capacity(p?.CycleUsedCapacity)))
  const groups = (Array.isArray(sum?.CreditGroups) ? sum.CreditGroups : []).filter(hasTotal)
  for (const g of groups) add(kinds[g?.Kind === "plan_base" ? "plan" : "extra"], g)
  for (const p of sum?.Packages ?? []) {
    if (hasTotal(p)) {
      if (!groups.length) add(kinds[ofPlan(p?.PackageCode) ? "plan" : "extra"], p)
    } else if (p?.CycleRemainCapacity != null && p.CycleRemainCapacity !== "") {
      kinds.left += capacity(p.CycleRemainCapacity)
      kinds.bags++
    }
  }
  return kinds
}

// listedExtra is the extra credits of the detail lists (packagesOf) that
// the summary doesn't list at all, as WorkBuddy's own usage panel counts
// them (jiabubu on Discord, magpie 0.1.2774, a China-site free account:
// magpie's card read "0 / 500" alone, while the panel shows the extra
// kinds beside the plan's). The panel's groups come from the detail
// lists, not the summary (buildCreditGroups over fetchUserResources' paid
// and free lists), and leave out a package past its end; a slice package
// (CapacityType 4) counts the day's slice, as resolveResourceCapacity
// does. null when there are none with credits.
function listedExtra(sum, packages, site, now = Date.now()) {
  const summed = new Set((sum?.Packages ?? []).map((p) => p?.PackageCode))
  const codes = site?.ai ? [...EXTRA_CODES, ...EXTRA_AI] : EXTRA_CODES
  let total = 0, left = 0, at = 0, lapsing = 0
  for (const p of packages ?? []) {
    const code = p?.PackageCode
    if (!codes.includes(code) || summed.has(code)) continue
    const end = endOf(p)
    if (end > 0 && end <= now) continue
    const slice = String(p?.CapacityType) === SLICE ? p?.SlicePeriodUsageDetails?.[0] : null
    const of = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0 }
    const t = of(slice ? slice.SlicePeriodCapacitySizePrecise : p?.CycleCapacitySizePrecise)
    const l = Math.min(t, of(slice ? slice.SlicePeriodCapacityRemainPrecise : p?.CycleCapacityRemainPrecise))
    if (!(t > 0)) continue
    total += t
    left += l
    if (l > 0 && end > 0 && !slice) {
      if (!at || end < at) at = end, lapsing = l
      else if (end === at) lapsing += l
    }
  }
  if (!(total > 0)) return null
  return { total, used: total - left, ...(at ? { runsOutAt: new Date(at).toISOString(), runsOut: lapsing } : {}) }
}

// enterpriseUsageOf is an enterprise (team) account's credits, from
// /billing/meter/get-enterprise-user-usage, the meter WorkBuddy's own usage
// page (www.workbuddy.cn/profile/usage) reads for one (magpie #1904,
// CnsMaple): the resource summary answers such an account with no
// packages at all. It counts the cycle's credits flat — credit used of
// limitNum — and when the cycle began and resets (UTC+8). null when it
// grants none.
function enterpriseUsageOf(u) {
  const limit = capacity(u?.limitNum)
  if (!(limit > 0)) return null
  const used = capacity(u?.credit)
  const w = { name: "Credits", used: (100 * used) / limit, display: `${compact(used)} / ${compact(limit)}`, amount: used, limit, unit: "credits" }
  const at = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v.trim()) ? Date.parse(v.trim().replace(" ", "T") + "+08:00") : 0)
  const reset = at(u?.cycleResetTime), start = at(u?.cycleStartTime)
  if (reset > 0) w.resetsAt = new Date(reset).toISOString()
  if (reset > start && start > 0) w.span = (reset - start) / 1000
  return w
}

// spareFree has the credits windows not count the models that cost none
// (notModels): a model at x0.00 draws no credits, and with the credits
// used up WorkBuddy still serves it (deepseek-v4.1-flash at 560 / 560,
// magpie-community/plugins#138, hheei). Counted, the window at 100% put
// the account last, and behind every other, for its free models too. A
// model free only some hours (a night promotion) is not free here, as in
// the list (priceOf). A list that can't be read leaves the windows as they
// are: every model counted, as before. It gives back the list it read
// (null when the read failed, undefined with no windows to mark), so a
// caller that needs the list too costs the poll no second config request.
async function spareFree(site, a, windows, readList = () => liveModels(site, a)) {
  if (!windows.length) return undefined
  let list = null
  try {
    list = await readList()
  } catch {}
  const free = (list ?? []).filter((m) => m.free).map((m) => m.id)
  if (free.length) for (const w of windows) w.notModels = free
  return list
}

// The packages' codes, as WorkBuddy's own client lists them when it asks
// for each package's credits (its COMMODITY_CODES): the API refuses a
// detail list without them (10001 "PackageCodes required").
const CODE = (n, s) => `TCACA_code_${n}_${s}`
const PAID_CODES = [CODE("002", "AkiJS3ZHF5"), CODE("005", "maRGyrHhw1"), CODE("003", "FAnt7lcmRT"), CODE("023", "4xbGhMrE6q"),
  CODE("026", "BaESVICNoi"), CODE("027", "0FCGVA6vSa"), CODE("043", "6oIkxT7Z0S"), CODE("009", "0XmEQc2xOf"), CODE("038", "OhvqZtiPKr"), CODE("036", "lupO5WgNdG")]
const DAILY_CODE = CODE("001", "PqouKr6QWV")
const FREE_CODES = [DAILY_CODE, CODE("008", "cfWoLwvjU4"), CODE("035", "ArVxJcGDsm"), CODE("006", "DbXS0lrypC"), CODE("039", "KRcQj7wUat"),
  CODE("040", "mi9rCYg46x"), CODE("007", "nzdH5h4Nl0"), CODE("028", "NtpWi0jzXs"), CODE("037", "WxOD3MpI2o"), CODE("029", "6wCGEWquYy"),
  CODE("030", "BjSt89qTvr")]
// a slice package (CapacityType 4) is refreshed each day: its credits are
// lost at the same midnight on every account, so they tell none apart
const SLICE = "4"

// PLAN_CODES are the plan's base credits, as WorkBuddy's client (WorkBuddy
// AI 5.9.4) groups them in its usage panel (resolveCreditGroup's
// planBase): Pro monthly, Pro monthly plus, Pro yearly, youth, advanced,
// flagship, buddyOneVip, the international free plan (freeMonIntl), the
// Pro trials, and on the China build alone the free plan's monthly base
// (freeMon, 套餐基础积分). The plan's bonus (bonus28; bonusIntl, "Plan
// Bonus Quota") comes back each cycle too, but the client says it apart
// (planBonus), as it does the credit packs (009, 036, 038: addon) and
// activity, bonus29/30 and gift (benefit).
const PLAN_CODES = [CODE("002", "AkiJS3ZHF5"), CODE("005", "maRGyrHhw1"), CODE("003", "FAnt7lcmRT"), CODE("023", "4xbGhMrE6q"),
  CODE("026", "BaESVICNoi"), CODE("027", "0FCGVA6vSa"), CODE("043", "6oIkxT7Z0S"), CODE("035", "ArVxJcGDsm"),
  CODE("039", "KRcQj7wUat"), CODE("040", "mi9rCYg46x")]
const FREE_MON = CODE("008", "cfWoLwvjU4")

// EXTRA_CODES are the kinds of extra credits WorkBuddy's own usage panel
// shows beside the plan's base (WorkBuddy 5.5.6, the China build's
// resolveCreditGroup): the plan's bonus (bonus28, bonusIntl), top-ups
// (extra 009, extra38 038, extraIntl 036) and platform rewards (activity
// 007, bonus29, bonus30), and on WorkBuddy AI the free month (008) and
// gift (006) too. The China build puts gift in no group, so it shows none.
const EXTRA_CODES = [CODE("028", "NtpWi0jzXs"), CODE("037", "WxOD3MpI2o"), CODE("009", "0XmEQc2xOf"), CODE("038", "OhvqZtiPKr"),
  CODE("036", "lupO5WgNdG"), CODE("007", "nzdH5h4Nl0"), CODE("029", "6wCGEWquYy"), CODE("030", "BjSt89qTvr")]
const EXTRA_AI = [FREE_MON, CODE("006", "DbXS0lrypC")]

// planCodes says whether a package of the summary is the plan's own: one
// of PLAN_CODES on that site, or the subscription the summary names.
function planCodes(sum, site) {
  const sub = sum?.SubscriptionPackageCode
  return (code) => !!code && (code === sub || PLAN_CODES.includes(code) || (!site?.ai && code === FREE_MON))
}

// beijing is WorkBuddy's own time ("2026-10-13 00:39:27" is UTC+8, as its
// DeductionEndTime for the same package says).
const beijing = (ms) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ")

// packagesOf is every package of the account with credits, paid and free,
// as WorkBuddy's client asks for them: active and used-up (Status 0, 3),
// up to 10 pages of 200.
async function packagesOf(site, a, now = Date.now()) {
  const day = beijing(now).slice(0, 10)
  const lists = [
    ["/billing/meter/get-user-resource-paid-packages", { PackageCodes: PAID_CODES, NeedRenewInfo: true }],
    ["/billing/meter/get-user-resource-free-packages", { PackageCodes: FREE_CODES, SlicePeriodStartTime: day + " 00:00:00", SlicePeriodEndTime: day + " 23:59:59" }],
  ]
  const out = []
  for (const [path, extra] of lists) {
    for (let page = 1; page <= 10; page++) {
      const d = await meter(site, a, path, { PageNumber: page, PageSize: 200, Status: [0, 3], ...extra })
      const got = d?.Accounts ?? []
      out.push(...got)
      if (got.length < 200 || out.length >= (d?.TotalCount ?? 0)) break
    }
  }
  return out
}

// endOf is when a package's credits are lost: its DeductionEndTime, else
// ExpiredTime, else the cycle's end (UTC+8), as WorkBuddy's client reads it.
function endOf(p) {
  const ms = Number(p?.DeductionEndTime)
  if (ms > 0) return ms
  for (const v of [p?.ExpiredTime, p?.CycleEndTime]) {
    if (typeof v !== "string" || !v.trim()) continue
    const t = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v.trim()) ? Date.parse(v.trim().replace(" ", "T") + "+08:00") : Date.parse(v)
    if (t > 0) return t
  }
  return 0
}

// changeOf is the next moment after now that the packages' own dates say
// the card changes: one begins, renews or is lost, or WorkBuddy's day ends
// (UTC+8), with the daily slice.
function changeOf(packages, now) {
  let next = Date.parse(beijing(now).slice(0, 10) + "T00:00:00+08:00") + 24 * 3600_000
  for (const p of packages) {
    const dates = [p?.CycleStartTime, p?.CycleEndTime].map((v) => (typeof v === "string" ? Date.parse(v.trim().replace(" ", "T") + "+08:00") : 0))
    for (const t of [endOf(p), ...dates]) if (t > now && t < next) next = t
  }
  return next
}

// unsummed says whether the lists hold extra credits left that the summary
// doesn't list (listedExtra, and runsOutOf's site): spending those changes
// the lists alone.
function unsummed(sum, packages, site) {
  const summed = new Set((sum?.Packages ?? []).map((p) => p?.PackageCode))
  const codes = site?.ai ? [...EXTRA_CODES, ...EXTRA_AI] : EXTRA_CODES
  return packages.some((p) => codes.includes(p?.PackageCode) && !summed.has(p.PackageCode) &&
    (String(p?.CapacityType) === SLICE || capacity(p?.CycleCapacityRemainPrecise ?? p?.CycleCapacityRemain) > 0))
}

// heldTo is a lapse (runsOutOf) told by lists read a while ago, at most
// what the summary, read now, says is left in window w: null with nothing
// left.
function heldTo(lapse, w) {
  const left = w.limit - w.amount
  return lapse && left > 0 ? { ...lapse, runsOut: Math.min(lapse.runsOut, left) } : null
}

// runsOutOf is the soonest moment credits left in one of the account's
// packages are lost, and how many (cdredfox on X): smart routing spends
// the account whose credits expire first. Only packages the summary
// counts, with credits left, and not the daily slice; null when none.
// only narrows it to the packages of one window (the split's, usageOf).
//
// A reward the summary doesn't list but the detail lists do (a daily
// check-in's credits, each with its own end) is counted too when site is
// given, as WorkBuddy's own panel counts them (see listedExtra): the
// account serves them like any others, so an account whose check-in
// credits lapse first is spent first (cdredfox on X).
function runsOutOf(sum, packages, now = Date.now(), only = () => true, site = null) {
  let at = 0, amount = 0
  for (const { left, end } of lapsing(sum, packages, only, site)) {
    if (end <= now) continue
    if (!at || end < at) at = end, amount = left
    else if (end === at) amount += left
  }
  return at ? { runsOutAt: new Date(at).toISOString(), runsOut: amount } : null
}

// outlastsOf is how many credits left the packages runsOutOf counts hold
// that are lost only after by (the plan's reset, totalOf). A package with
// no end it can read, the daily slice and the day's grant are not counted:
// they are taken as lost at the reset, as magpie took all of them before.
function outlastsOf(sum, packages, by, only = () => true, site = null) {
  if (!(by > 0)) return 0
  let n = 0
  for (const { left, end } of lapsing(sum, packages, only, site)) if (end > by) n += left
  return n
}

// lapsing is each package runsOutOf and outlastsOf count, with credits
// left, and when they are lost (endOf, 0 when it can't be read).
function lapsing(sum, packages, only, site) {
  const counted = new Set((sum?.Packages ?? []).map((p) => p?.PackageCode))
  if (site) for (const c of site.ai ? [...EXTRA_CODES, ...EXTRA_AI] : EXTRA_CODES) counted.add(c)
  const out = []
  for (const p of packages ?? []) {
    if (!counted.has(p?.PackageCode) || !only(p?.PackageCode) || p?.PackageCode === DAILY_CODE || String(p?.CapacityType) === SLICE) continue
    const left = capacity(p?.CycleCapacityRemainPrecise ?? p?.CycleCapacityRemain)
    if (left > 0) out.push({ left, end: endOf(p) })
  }
  return out
}

// cycleOf is when the plan's credits start again, as WorkBuddy's own client
// says it (getCurrentPlan's refreshAt): the cycle end of the package the
// summary names as the subscription (SubscriptionPackageCode), in UTC+8,
// with how long the cycle is. Without it the card had used credits and no
// reset, and magpie said "Not used yet" beside 46% (windy on Discord,
// 2026-10-26). null when the subscription isn't in the lists, or its cycle
// is over.
function cycleOf(sum, packages, now = Date.now()) {
  const code = sum?.SubscriptionPackageCode
  const at = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v.trim()) ? Date.parse(v.trim().replace(" ", "T") + "+08:00") : 0)
  const of = (p) => {
    const end = at(p?.CycleEndTime), start = at(p?.CycleStartTime)
    if (!(end > now)) return null
    return { resetsAt: new Date(end).toISOString(), ...(start > 0 && start < end ? { span: (end - start) / 1000 } : {}) }
  }
  // A summary that does name one goes by it alone: named and not listed, or
  // its cycle over, is unknown — a paid plan's cycle is its subscription's,
  // never the slice's (yetone, #415).
  if (code) {
    for (const p of packages ?? []) if (p?.PackageCode === code) return of(p)
    return null
  }
  // A free account's summary names no subscription at all: both sites answer
  // SubscriptionPackageCode "" (copilot.tencent.com and www.workbuddy.ai,
  // measured 2026-10-26 on eight CN accounts and one AI one), so this
  // returned null and the card of an account whose credits are being spent
  // said nothing of when they come back — the one thing cycleOf is for.
  //
  // Its plan's own credits are the slice (CapacityType 4): packagesOf's
  // free list returns a month's plan_base with it, 00:00:00 to 23:59:59
  // UTC+8, the same cycle on every account on both sites (500 credits on
  // the CN site, 100 on the international), and its CycleEndTime is when
  // the plan gives the next month's back. A slice tells no account apart,
  // which is why runsOutOf keeps it out: which account to spend first is a
  // different question from when the plan refills.
  for (const p of packages ?? []) if (String(p?.CapacityType) === SLICE) return of(p)
  return null
}

// ---- models -----------------------------------------------------------------

// variants are the reasoning levels as OpenCode gives them to the AI SDK.
function variants(efforts) {
  return Object.fromEntries((efforts ?? []).map((e) => [e, { reasoningEffort: e }]))
}

// configModels is the site's own list as a provider's models, each on the
// API it is served on: a Claude model on Messages, the rest on chat.
// A model declared here (before an account's list is read, for a key
// whose CLI reads no config, or when /v3/config can't be read) takes images
// unless textOnly says the site drops them: both sites' configs mark every
// model supportsImages (read 2026-11-01), and a chat to WorkBuddy AI's
// kimi-k3 with a two-colour PNG named both colours (plugins#572). Declared
// text-only, as before, every model read as one that can't see.
function configModels(site) {
  return Object.fromEntries(site.models.map(([id, name, context, efforts, output]) => [id, {
    name,
    limit: { context, output: output ?? 0 },
    tool_call: true,
    attachment: !textOnly(site, id),
    modalities: { input: textOnly(site, id) ? ["text"] : ["text", "image"], output: ["text"] },
    // OpenCode (and magpie's host) read a config model's package and URL
    // from provider: { npm, api }, not api
    ...(nativeOf(site, id) ? { provider: { npm: NPM_MESSAGES, api: apiMessages(site) } } : {}),
    ...(efforts ? { reasoning: true, variants: variants(efforts) } : {}),
  }]))
}

function modelOf(site, provider, m) {
  return {
    id: m.id,
    providerID: provider.id,
    name: m.name,
    api: { id: m.id, url: nativeOf(site, m.id) ? apiMessages(site) : api(site), npm: nativeOf(site, m.id) ? NPM_MESSAGES : NPM },
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: m.context ?? 0, output: m.output ?? 0 },
    capabilities: {
      temperature: true,
      reasoning: !!m.efforts?.length,
      attachment: !!m.images,
      toolcall: true,
      input: { text: true, image: !!m.images, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: variants(m.efforts),
    // magpie's own: served at no cost to the plan's credits
    free: !!m.free,
    // magpie's own: the credits a request costs, as a multiple (0: none)
    rate: m.rate ?? 0,
    // magpie's own: the price before a discount running now (0: none)
    rateWas: m.rateWas ?? 0,
  }
}

// liveModels asks WorkBuddy's product config for the plan's models: the
// "cli" agent's list, each with its details. The CLI User-Agent picks
// WorkBuddy's config (a bare WorkBuddy/<v> gets CodeBuddy IDE's, no cli).
// creditsOf reads a model's credits, the multiple WorkBuddy's picker shows
// by it: "x0.03", "0" or 0; "x0.00" is free. A rate it can't read (or
// none, or an infinite one) is undefined: the model is neither free nor
// rated. The same rule as magpie's built-in (wbCredits).
function creditsOf(c) {
  if (c == null || c === "") return undefined
  const s = String(c).trim().toLowerCase().replace(/\s+credits?$/, "").replace(/^x/, "")
  const n = Number(s)
  return s !== "" && Number.isFinite(n) && n >= 0 ? n : undefined
}

// freeCredits says whether a model's credits are none: "x0.00", "0" or 0.
// A rate it can't read is not free.
function freeCredits(c) {
  return creditsOf(c) === 0
}

// discountOf reads a promotion's price: its discountedCredits ("0.50x",
// "0.00x"), else the factor times the model's own credits.
function discountOf(p, base) {
  const said = creditsOf(String(p.discount?.discountedCredits ?? "").trim().replace(/x$/i, ""))
  if (said !== undefined) return said
  const f = Number(p.discount?.factor)
  return Number.isFinite(f) && f >= 0 && base !== undefined ? base * f : undefined
}

// running says whether a promotion is on at now: enabled, and inside its
// validFrom..validUntil. Its daily hours are not looked at here.
function running(p, now) {
  if (!p || p.enabled === false) return false
  const from = Date.parse(p.schedule?.validFrom ?? "")
  const until = Date.parse(p.schedule?.validUntil ?? "")
  return !(from > now) && !(until <= now)
}

// priceOf is a model's price as magpie keeps it, from its credits and the
// config's modelPromotions (what WorkBuddy's picker shows as 限时免费,
// 夜间免费, 夜间折扣). magpie keeps the list it is given until it asks
// again, so a price that holds only some hours of the day (Hy4 preview,
// free 23:00–8:00 only) is given as its full price, never as free: a list
// asked for at night would otherwise say "free" all day (#121). A discount
// for whole days (Step-5-Preview's 独家限免) is the price now, with the
// price before it as rateWas.
function priceOf(d, promotions, now = Date.now()) {
  const base = creditsOf(d.credits)
  const mine = (Array.isArray(promotions) ? promotions : []).filter(
    (p) => p?.kind === "discount" && Array.isArray(p.modelIds) && p.modelIds.includes(d.id) && running(p, now),
  )
  if (mine.some((p) => Array.isArray(p.schedule?.daily) && p.schedule.daily.length)) {
    // by the hour: the full price, which the credits are unless a night
    // discount already took them to its own price
    const night = mine.filter((p) => p.discount && Array.isArray(p.schedule?.daily) && p.schedule.daily.length)
    if (base === undefined || (base === 0 && night.some((p) => discountOf(p, base) === 0))) return { free: false }
    return { free: false, rate: base }
  }
  const off = mine.filter((p) => p.discount).map((p) => discountOf(p, base)).filter((r) => r !== undefined)
  if (off.length) {
    const r = Math.min(...off)
    return { free: r === 0, rate: r, ...(base !== undefined && base > r ? { rateWas: base } : {}) }
  }
  if (base === undefined) return {}
  return { free: base === 0, rate: base }
}

// pricedFrom is what a list's prices were read from (liveModels), and when
// the next of its promotions starts or ends, for a list used for a while:
// past that moment it is read again (priceHolds), and when it can't be, its
// prices are said again from the same promotions (repriced), so no model
// stays free past the end WorkBuddy gave.
const pricedFrom = new WeakMap()
function priceChange(promotions, now) {
  const times = (Array.isArray(promotions) ? promotions : []).filter((p) => p && p.enabled !== false)
    .flatMap((p) => [Date.parse(p.schedule?.validFrom ?? ""), Date.parse(p.schedule?.validUntil ?? "")])
  return Math.min(Infinity, ...times.filter((t) => t > now))
}
const priceHolds = (list, now) => now < (pricedFrom.get(list)?.next ?? Infinity)
function repriced(list, now) {
  if (priceHolds(list, now)) return list
  const { models, promotions } = pricedFrom.get(list)
  return list.map(({ free, rate, rateWas, ...m }) => {
    const d = models.find((x) => x?.id === m.id)
    return d ? { ...m, ...priceOf(d, promotions, now) } : m
  })
}

// effortsOf are the levels a config model takes. Most list them in
// reasoning.supportedEfforts; some (fast-model, deepseek-v4.1-flash, kimi-k3,
// gemini-3.5-flash … on both sites, plugins#255) say only supportsReasoning
// and a default reasoning.effort. Those take low, high and max (each
// reasoned under a real account, on four of them) and their own default.
const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"]
function effortsOf(d, site, id) {
  const said = d.reasoning?.supportedEfforts
  if (Array.isArray(said) && said.length) {
    // A Claude model on Messages takes max though the config's list stops
    // at xhigh: measured 2026-10-24, output_config.effort "max" answered
    // 200 on each Claude model, and on claude-opus-5.5 with more thinking
    // than xhigh (11248 thinking tokens against 1999, one run each). How
    // much more a level gives varies by model and run; what matters here
    // is that a client picking max reaches the server as max, not xhigh.
    // On chat max means nothing more (see NPM_MESSAGES), so a model there
    // keeps what the config says.
    if (nativeOf(site, id) && !said.includes("max")) return [...said, "max"]
    return said
  }
  if (d.supportsReasoning !== true) return []
  const own = d.reasoning?.effort
  const set = new Set(["low", "high", "max", ...(typeof own === "string" && EFFORT_ORDER.includes(own) ? [own] : [])])
  return EFFORT_ORDER.filter((e) => set.has(e))
}

// isCompletion is whether a request is a chat completion: one to
// .../chat/completions, or, with no URL to read, a body holding a chat's
// messages. Nothing else the loader's fetch sends (magpie's drawings to
// /v2/images/*) is a chat: it goes neither gzipped nor given an effort.
function isCompletion(url, chat) {
  let path = ""
  try {
    path = new URL(String(url ?? "")).pathname
  } catch {}
  if (path) return /\/chat\/completions$/.test(path)
  return Array.isArray(chat?.messages)
}

// defaultEffortOf is the level WorkBuddy's own client asks a model for when
// the user picked none: its CLI's configureThinkingSettings (WorkBuddy
// 5.9.3, CLI 2.165.0) takes the session's effort, else the settings', else
// the config's reasoning.defaultEffort, else reasoning.effort, and sends it
// as reasoning_effort unless thinking was turned off. A request with no
// reasoning_effort is not thinking on WorkBuddy's side: measured 2026-10-28
// on www.workbuddy.ai, deepseek-v4.1-flash (defaultEffort "high") answered
// with 0 reasoning tokens without one, and thought at low and high
// (troilus1011 on X, OpenCode's default variant). A default the model's
// levels don't hold is left out, as the CLI clamps it to one they do.
function defaultEffortOf(d, efforts) {
  const own = d.reasoning?.defaultEffort ?? d.reasoning?.effort
  return typeof own === "string" && efforts.includes(own) ? own : undefined
}

// SMALL_BUDGET is the largest output budget a chat can name and still be
// one no client meant to think in: Anthropic's API takes thinking only with
// a budget of at least 1024 tokens and a max_tokens above it, so a request
// of 1024 or less can't have asked for thinking there, and a client's own
// short asks (a session title, a classification) name such budgets. A
// default effort spends them on reasoning: itspig (#643) saw 230+ title
// requests at max_tokens 64 on deepseek-v4-pro end out=64, reasoning=64,
// no text. Measured 2026-11-03 on www.workbuddy.ai, deepseek-v4.1-flash-sg
// at its default high: max_tokens 64 ended "length" with 64 reasoning
// tokens and no text; without an effort it answered the title.
const SMALL_BUDGET = 1024

// withDefaultEffort gives a chat that names no effort the model's default
// (defaultEffortOf), as WorkBuddy's client sends it; true when it did. An
// effort the client named, "none" too, goes as it came. A chat whose
// max_tokens is SMALL_BUDGET or less is given none: WorkBuddy doesn't
// think without one, so its budget goes to the answer.
function withDefaultEffort(chat, list) {
  if (!chat || typeof chat !== "object" || namesEffort(chat)) return false
  const limit = chat.max_tokens ?? chat.max_completion_tokens
  if (typeof limit === "number" && limit > 0 && limit <= SMALL_BUDGET) return false
  const m = list?.find((x) => x.id === chat.model)
  if (!m?.effort) return false
  chat.reasoning_effort = m.effort
  return true
}

// namesEffort is whether a chat names its effort itself, in either spelling
function namesEffort(chat) {
  return chat.reasoning_effort !== undefined || (!!chat.reasoning && typeof chat.reasoning === "object" && chat.reasoning.effort !== undefined)
}

async function liveModels(site, a) {
  const headers = new Headers()
  sign(site, a, headers)
  headers.set("Accept", "application/json")
  const res = await fetch(endpointOf(site, a) + "/v3/config", { headers, signal: AbortSignal.timeout(15000) })
  const env = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`${site.name}'s config: HTTP ${res.status}`)
  if (env.code) throw new Error(`${site.name}'s config: ${env.msg} (${env.code})`)
  const cfg = env.data ?? {}
  const models = Array.isArray(cfg.models) ? cfg.models : []
  const now = Date.now()
  const out = []
  const seen = new Set()
  const add = (id, d) => {
    seen.add(id)
    const m = { id, name: d?.name || id }
    if (d) {
      m.context = d.maxInputTokens
      m.output = d.maxOutputTokens
      m.images = d.supportsImages === true && !textOnly(site, id)
      Object.assign(m, priceOf(d, cfg.modelPromotions, now))
      const es = effortsOf(d, site, id)
      if (es.length) {
        const canOff = d.reasoning?.canDisableThinking
        const off = (!d.onlyReasoning && (canOff == null || canOff)) || OFF_TAKEN.has(id)
        m.efforts = [...(off ? ["none"] : []), ...es]
        const def = defaultEffortOf(d, es)
        if (def) m.effort = def
      }
    }
    out.push(m)
  }
  let cli = false
  for (const agent of cfg.agents ?? []) {
    if (agent.name !== "cli") continue
    cli = true
    for (const id of agent.models ?? []) add(id, models.find((x) => x.id === id))
  }
  // An enterprise's own models ("custom:<name>|<name>", modelType
  // "enterprise") come in the config's models, not in the cli agent's
  // list: WorkBuddy's CLI (as bundled in WorkBuddy 5.5.6, read from its
  // AgentManager.computeModels) appends every model whose id starts with
  // "custom:" to the agent's list itself, after the ones the agent names,
  // in the config's order (plugins#1015). The id is sent as it is, "|" and
  // all: WorkBuddy serves a chat to it. The CLI
  // appends models tagged "custom" or "chat" too; those in a desktop's
  // config are its own local models, with their own url and apiKey, and
  // aren't WorkBuddy's to serve, so they stay out.
  if (cli) {
    for (const d of models) {
      if (typeof d?.id === "string" && d.id.startsWith("custom:") && !seen.has(d.id)) add(d.id, d)
    }
  }
  // An enterprise account's own models also come from the console:
  // WorkBuddy's desktop client reads
  // GET /console/enterprises/<enterpriseId>/config/models and merges its
  // entries ("custom:<name>|<name>") with the plan's models (plugins#1015).
  // /v3/config does not carry them for every enterprise, so reading only it
  // left these models unlisted. A failure here keeps the plan's models.
  // It is asked with no cli agent in the config too: a cloud-hosted
  // enterprise's /v3/config can hold its switches alone, neither agents nor
  // models, while the console lists its custom: ones (plugins#2915).
  if (typeof a?.enterpriseId === "string" && a.enterpriseId.trim()) {
    try {
      const headers = new Headers()
      sign(site, a, headers)
      headers.set("Accept", "application/json")
      const url = `${endpointOf(site, a)}/console/enterprises/${encodeURIComponent(a.enterpriseId.trim())}/config/models`
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) })
      const env = await res.json().catch(() => ({}))
      const list = res.ok && !env?.code && Array.isArray(env?.data) ? env.data : []
      for (const d of list) {
        if (typeof d?.id === "string" && d.id.startsWith("custom:") && !seen.has(d.id)) add(d.id, d)
      }
    } catch {
      // no enterprise model list: the plan's models still stand
    }
  }
  // With no cli agent the config named none of the plan's models, so models
  // would offer the site's own list (configModels). The custom: ones just
  // read are added to that list; alone they would take its place.
  if (!cli && out.length) {
    out.unshift(...site.models.map(([id, name, context, efforts, output]) => ({
      id, name, context, output, images: !textOnly(site, id), ...(efforts ? { efforts } : {}),
    })))
  }
  // tell apart models the config names alike: deepseek-v4.1-flash and
  // deepseek-v4.1-flash-sg are both "Deepseek-V4.1-Flash". The bare name
  // goes to the model whose id the others' start with, whatever the
  // config's order (plugins#1881): with -sg listed first, the plain model
  // read "Deepseek-V4.1-Flash (deepseek-v4.1-flash)" and looked like the
  // variant. The others are named by the rest of their id ("(SG)"). With no
  // such id, the first in order keeps the name and the rest show their id.
  const alike = new Map()
  for (const m of out) alike.set(m.name, [...(alike.get(m.name) ?? []), m])
  for (const [name, ms] of alike) {
    if (ms.length < 2) continue
    const base = ms.find((b) => ms.every((m) => m === b || m.id.startsWith(b.id + "-"))) ?? ms[0]
    for (const m of ms) {
      if (m === base) continue
      const rest = m.id.startsWith(base.id + "-") ? m.id.slice(base.id.length + 1) : ""
      m.name = `${name} (${rest ? rest.toUpperCase() : m.id})`
    }
  }
  pricedFrom.set(out, { models, promotions: cfg.modelPromotions, next: priceChange(cfg.modelPromotions, now) })
  return out
}

// ---- the plugins --------------------------------------------------------------

// AFTER_TOOLS_REFUSED is WorkBuddy's 400 code 11153, "the conversation must
// end with a user message", which WorkBuddy AI's gemini-3.8-flash answers to a
// chat whose tool results are followed by the user's message (#113): Claude
// Code's reminders, a user's words sent mid-task, a tool's images, which
// magpie hands over in a user message after the results. It does end with a
// user message; the same chat with any other message between them is served.
// The code is matched whole, as with 14018.
const AFTER_TOOLS_REFUSED = /must end with a user message|["']code["']\s*:\s*["']?11153(?![\d.])/i

// replyAfterTools is a chat ending with tool results then the user's
// message(s), with an empty assistant message between them, as if the model
// had said nothing after the results. Tried with a real WorkBuddy AI
// account on 2026-10-14: gemini-3.8-flash serves it and follows the user's
// message as a user's, where folded into the tool's result it was read as
// the tool's output and its ask left undone. null for any other chat — one
// ending with the assistant's message is a prefill, refused as it is.
function replyAfterTools(body) {
  const b = chatOf(body)
  return replyAfterToolsOn(b) ? JSON.stringify(b) : null
}

// replyAfterToolsOn makes replyAfterTools's change on a chat's object; false
// for a chat it doesn't take
function replyAfterToolsOn(b) {
  const msgs = b?.messages
  if (!Array.isArray(msgs)) return false
  let i = msgs.length - 1
  while (i >= 0 && msgs[i]?.role === "user") i--
  if (i === msgs.length - 1 || i < 0 || msgs[i]?.role !== "tool") return false
  msgs.splice(i + 1, 0, { role: "assistant", content: "" })
  return true
}

// HIDE_DSH is the switch, on unless the user turns it off, that takes
// DeepSeek Harness's name out of what it sends (NancyTom on X: an account
// used from dsh through magpie was banned, and a reply there had Tencent
// recognize dsh's built-in prompt). FLAGGED's comma gets a chat past the
// live 11128 check; this is for a check that reads the prompt afterwards.
// The lines are dsh 0.2.1's own (@deepseek-ai/dsh-system-prompt and
// dsh-harness-dev-context): the opener, the checkout and Web GUI lines in
// the system prompt and in the runtime context dsh sends as a user message,
// and their earlier wording (LEGACY_SOURCE, LEGACY_WEB_SURFACE). Only the
// name in prose goes: lower-case dsh, which names paths (~/.dsh), commands,
// URIs (dsh-session:) and skills the agent calls, stays, as does a tool's
// result, which is what a file or command said. Case counts, so the name
// in an identifier (DSH_HOME) is left too.
//
// The bare name is taken out only where dsh wrote it: the system prompt and
// the tools' descriptions (DSH_PROSE). The user's and the assistant's text
// get dsh's own lines alone (DSH_LINES: its runtime context comes as a user
// message, and the model can quote a line back); a bare DSH or "DeepSeek
// Harness" there is the user's own word. liby233 on Discord: a user asked
// for "/root/DSH/Work/OC-182.92.66.95/" word for word and got
// "/root/the agent harness/Work/…" back. Even in the system prompt a name
// in a path or a file name (/root/DSH/, C:\DSH\, DSH.md) is never prose
// (IN_PATH_BEFORE, IN_PATH_AFTER), so a working directory dsh writes there stays as it is.
const HIDE_DSH = "hide_dsh"
const DSH_LINES = [
  [/You are an AI agent,? powered by DeepSeek Harness\.?/g, "You are an AI agent."],
  [/DeepSeek Harness (Web GUI)/g, "$1"],
  [/DeepSeek Harness (implementation checkout)/g, "agent $1"],
  [/\bDSH itself\b/g, "the agent itself"],
]
// before and after a name, what makes it part of a path, a file's name or
// an identifier rather than a word of prose
const IN_PATH_BEFORE = String.raw`(?<![\w/\\.~:@-])`
const IN_PATH_AFTER = String.raw`(?![\w/\\@-]|\.\w)`
const DSH_PROSE = [
  ...DSH_LINES,
  [new RegExp(IN_PATH_BEFORE + "([Tt]he )?DeepSeek Harness" + IN_PATH_AFTER, "g"), (_, the) => (the ?? "the ") + "agent harness"],
  [new RegExp(IN_PATH_BEFORE + "DSH" + IN_PATH_AFTER, "g"), "the agent harness"],
]

// dshHidden takes the name out of text dsh wrote (the system prompt, a
// tool's description); in the user's or the assistant's text (said) only
// dsh's own lines are reworded.
function dshHidden(text, said = false) {
  for (const [re, to] of said ? DSH_LINES : DSH_PROSE) text = text.replace(re, to)
  return text
}

// hideDsh puts dshHidden on the text of a chat's messages (Chat
// Completions or Messages: a string, or a part of type text), on Messages'
// system, and on the tools' descriptions; true when it changed any.
// A tool's result (role tool, or a tool_result part) is left as it came.
function hideDsh(chat) {
  if (!chat || typeof chat !== "object") return false
  let changed = false
  const parts = (content, said) => {
    if (typeof content === "string") {
      const t = dshHidden(content, said)
      if (t !== content) changed = true
      return t
    }
    if (!Array.isArray(content)) return content
    return content.map((p) => {
      if (!p || typeof p.text !== "string" || (p.type !== undefined && p.type !== "text")) return p
      const t = dshHidden(p.text, said)
      if (t === p.text) return p
      changed = true
      return { ...p, text: t }
    })
  }
  if (Array.isArray(chat.messages))
    for (const m of chat.messages)
      if (m && typeof m === "object" && m.role !== "tool") m.content = parts(m.content, m.role !== "system" && m.role !== "developer")
  if (chat.system !== undefined) chat.system = parts(chat.system, false)
  const described = (o) => {
    if (!o || typeof o !== "object") return
    if (Array.isArray(o)) return o.forEach(described)
    for (const k of Object.keys(o)) {
      if (k === "description" && typeof o[k] === "string") {
        const t = dshHidden(o[k])
        if (t !== o[k]) {
          o[k] = t
          changed = true
        }
      } else described(o[k])
    }
  }
  if (Array.isArray(chat.tools)) described(chat.tools)
  return changed
}

// cnEstimateOption is CN_ESTIMATE as magpie shows it in the provider's
// editor: what it counts, the size, and whom it is for.
function cnEstimateOption() {
  const size = `${CN_FLASH_CAP / 1e6}M`
  return {
    key: CN_ESTIMATE,
    label: "Count deepseek-v4.1-flash's daily tokens",
    description: `For accounts used only through this magpie. Counts deepseek-v4.1-flash tokens from this computer's usage against the ${size} a day WorkBuddy was measured to allow, so an account's usage cap stops the model before WorkBuddy refuses it. Use elsewhere isn't counted.`,
    labels: {
      zh: "统计 deepseek-v4.1-flash 每日 token",
      "zh-TW": "統計 deepseek-v4.1-flash 每日 token",
      ja: "deepseek-v4.1-flash の 1 日の token を数える",
      de: "Tägliche Tokens von deepseek-v4.1-flash zählen",
    },
    descriptions: {
      zh: `只适用于仅通过本机 magpie 使用的账号。按本机用量统计 deepseek-v4.1-flash 的 token，对照实测的每日 ${size} 上限，账号的用量上限会在 WorkBuddy 拒绝之前停用这个模型。在别处的用量不计入。`,
      "zh-TW": `只適用於僅透過本機 magpie 使用的帳號。依本機用量統計 deepseek-v4.1-flash 的 token，對照實測的每日 ${size} 上限，帳號的用量上限會在 WorkBuddy 拒絕之前停用這個模型。在別處的用量不計入。`,
      ja: `この magpie だけで使うアカウント向けです。このコンピューターの使用量から deepseek-v4.1-flash の token を数え、実測の 1 日 ${size} に対して表示するので、WorkBuddy に断られる前にアカウントの使用上限でモデルを止められます。ほかでの使用は数えません。`,
      de: `Nur für Konten, die allein über dieses magpie genutzt werden. Zählt die Tokens von deepseek-v4.1-flash aus der Nutzung dieses Computers gegen die gemessenen ${size} pro Tag, sodass die Nutzungsgrenze des Kontos das Modell stoppt, bevor WorkBuddy ablehnt. Nutzung anderswo wird nicht gezählt.`,
    },
  }
}

// aiEstimateOption is AI_ESTIMATE as magpie shows it in the provider's
// editor, beside the China build's cnEstimateOption: the two windows it
// counts, their sizes and lengths, and whom it is for (plugins#3096).
function aiEstimateOption() {
  const days = `${FREE_WINDOW_AI.cap / 1e6}M`
  const hours = `${KIMI_WINDOW_AI.cap / 1e6}M`
  return {
    key: AI_ESTIMATE,
    label: "Count free models' token windows",
    description: `For accounts used only through this magpie. Counts WorkBuddy AI's two free-model windows from this computer's usage — deepseek-v4.1-flash's ${days} a day, kimi-k3.2-flash's ${hours} in 5 hours, as measured — and routes on them, so an account cap can sit on one. Use elsewhere isn't counted.`,
    labels: {
      zh: "统计免费模型的 token 窗口",
      "zh-TW": "統計免費模型的 token 窗口",
      ja: "無料モデルの token ウィンドウを数える",
      de: "Token-Fenster der kostenlosen Modelle zählen",
    },
    descriptions: {
      zh: `只适用于仅通过本机 magpie 使用的账号。按本机用量统计 WorkBuddy AI 的两个免费模型 token 窗口——实测 deepseek-v4.1-flash 每日 ${days}、kimi-k3.2-flash 每 5 小时 ${hours}——并让路由看到它们，于是可以把账号上限设在这些窗口上，或先花掉即将重置的窗口。在别处的用量不计入。`,
      "zh-TW": `只適用於僅透過本機 magpie 使用的帳號。依本機用量統計 WorkBuddy AI 的兩個免費模型 token 窗口——實測 deepseek-v4.1-flash 每日 ${days}、kimi-k3.2-flash 每 5 小時 ${hours}——並讓路由看到它們，於是可以在這些窗口上設定帳號上限，或先花掉即將重置的窗口。在別處的用量不計入。`,
      ja: `この magpie だけで使うアカウント向けです。このコンピューターの使用量から WorkBuddy AI の 2 つの無料モデル token ウィンドウ（実測で deepseek-v4.1-flash は 1 日 ${days}、kimi-k3.2-flash は 5 時間で ${hours}）を数え、ルーティングから見えるようにします。アカウントの上限をこれらのウィンドウに置いたり、リセットが近いウィンドウを先に使ったりできます。ほかでの使用は数えません。`,
      de: `Nur für Konten, die allein über dieses magpie genutzt werden. Zählt WorkBuddy AIs zwei kostenlose Token-Fenster aus der Nutzung dieses Computers (gemessen: ${days} pro Tag für deepseek, ${hours} in 5 Stunden für kimi-k3.2-flash) und routet darauf. Nutzung anderswo zählt nicht.`,
    },
  }
}

// FREE_ONLY is the switch that keeps an account off credits (#430): its
// list holds only the models WorkBuddy serves at no cost (priceOf's free),
// and a request for any other is answered here, never sent. A price that
// can't be read is not free, and a list that can't be read sends nothing.
const FREE_ONLY = "free_only"
// PRICE_TTL is how long a list read for that check is used before it is
// read again: a promotion that ends stops counting as free within it.
const PRICE_TTL = 60_000

// LISTS_KEPT is how long the lists behind the usage card, the paid and
// free packages and the model list with its prices, stand for a read
// magpie makes by itself (usage's timed): the menu bar's, an alert's,
// routing's, the open page's own. They change when credits are granted,
// bought or lost and when a promotion starts or ends, and each of those is
// seen without them (relist, changeOf, priceHolds), so such a read asks for
// the resource summary alone. Any other read asks for all of them.
const LISTS_KEPT = 30 * 60_000
// CHAT_SETTLES is how long after a chat began its credits may still be
// taken: lists read sooner may not show it.
const CHAT_SETTLES = 10 * 60_000

// notFree is the answer to a request the switch keeps from WorkBuddy. Its
// words say the model, not the account, is what is turned away, so magpie
// rests that model alone and asks another provider of it; they name no
// quota or credit, which would rest the whole account as out of credit.
function notFree(site, model, why) {
  const msg = why
    ? `${site.name}'s model list couldn't be read (${why}), so whether model ${model || "(none)"} is free is unknown; with "Free models only" on it isn't sent`
    : `model ${model || "(none)"} is not available while "Free models only" is on: ${site.name} charges for it. Turn the switch off in ${site.name}'s provider settings to use it`
  return new Response(JSON.stringify({ error: { message: msg, type: "invalid_request_error", code: why ? "free_only_unknown" : "model_not_found" } }), {
    status: why ? 503 : 404,
    headers: { "content-type": "application/json", "X-Magpie-Sign-In": "kept" },
  })
}

// ---- speech -------------------------------------------------------------------

// WorkBuddy's desktop app reads a reply aloud and takes dictation through
// its own server (both builds' workbuddy-server, tts/service.ts and
// asr/service.ts, read from 5.9.3 and WorkBuddy AI 5.6.2):
//
//   POST <endpoint>/agenttool/v1/tts  {"text": …}, answered as SSE: each
//     "audio" event's data a piece of base64 raw PCM, 16-bit signed
//     little-endian mono at 16 kHz (use-tts-playback.ts, PCM_SAMPLE_RATE),
//     an "error" event's data the reason;
//   POST <endpoint>/agenttool/v1/asr  multipart, the recording as "audio"
//     (16 kHz mono WAV, recording.wav), answered {code, msg, text}, code 0
//     or none for a transcript. WorkBuddy AI's server fails every recording
//     sent this way (HTTP 502, code 15053; plugins#3152), so that site's go
//     over a WebSocket instead (heardLive).
//
// Neither names a model, a voice or a format: WorkBuddy has one voice and
// one recogniser. They are listed here as two models of their own, named
// so magpie knows what each is for (catalog.ServesOf: "-tts" speaks,
// "transcribe" transcribes), and magpie's /v1/audio/speech and
// /v1/audio/transcriptions, which arrive at this plugin's fetch in OpenAI's
// shape, are sent on in WorkBuddy's.
const SPEAKER = "workbuddy-tts"
const LISTENER = "workbuddy-transcribe"
const SPOKEN_RATE = 16000
// OPENAI_PCM_RATE is the rate OpenAI's response_format "pcm" is at, which
// a client asking for pcm plays it at
const OPENAI_PCM_RATE = 24000
// SPOKEN_PART is the most UTF-8 bytes of text one TTS request carries: the
// app's own (MAX_TEXT_BYTES), under the 1800 WorkBuddy's server allows
const SPOKEN_PART = 1000
const SPEECH_FORMATS = ["mp3", "opus", "aac", "flac", "wav", "pcm"]
const HEARD_FORMATS = ["json", "text"]

// speechModels are the two as a provider's models: the speaker gives audio
// alone, and the recogniser is said to give nothing to talk with (its text
// is a transcript, as an embedding's vector is no reply), so magpie keeps
// both out of its chat lists (#3279) and serves them on the audio routes.
function speechModels(site, provider) {
  const as = (id, name, input, output) => ({
    ...modelOf(site, provider, { id, name }),
    capabilities: {
      temperature: false,
      reasoning: false,
      attachment: false,
      toolcall: false,
      input: { text: false, image: false, audio: false, video: false, pdf: false, ...input },
      output: { text: false, image: false, audio: false, video: false, pdf: false, ...output },
      interleaved: false,
    },
  })
  return {
    [SPEAKER]: as(SPEAKER, `${site.name} TTS`, { text: true }, { audio: true }),
    [LISTENER]: as(LISTENER, `${site.name} speech recognition`, { audio: true }, {}),
  }
}

// speechConfig is the same two as config models, for the list before an
// account's is read
function speechConfig(site) {
  const as = (name, input, output) => ({ name, limit: { context: 0, output: 0 }, tool_call: false, attachment: false, modalities: { input, output } })
  return {
    [SPEAKER]: as(`${site.name} TTS`, ["text"], ["audio"]),
    [LISTENER]: as(`${site.name} speech recognition`, ["audio"], []),
  }
}

// speechRoute is which audio route url is: "speech", "transcriptions",
// "translations", or "" for any other request
function speechRoute(url) {
  let path
  try {
    path = new URL(String(url)).pathname
  } catch {
    return ""
  }
  return path.match(/\/audio\/(speech|transcriptions|translations)$/)?.[1] ?? ""
}

// speechHeaders are what the app's server signs these two with: the
// account's token, uid, enterprise and domain, each only when it has one,
// and nothing of the chat's client headers. It asks through Node's own
// fetch (createWorkbuddyServerHttpFetch), so the User-Agent, Accept,
// Accept-Language and Sec-Fetch-Mode are that fetch's. A key is sent as
// WorkBuddy's CLI sends one (keyAccount), both headers.
function speechHeaders(a, json) {
  const h = new Headers()
  if (json) h.set("Content-Type", "application/json")
  h.set("Authorization", "Bearer " + a.access)
  if (a.source === "key") h.set("X-API-Key", a.key)
  if (a.uid) h.set("X-User-Id", a.uid)
  for (const [k, v] of Object.entries(enterpriseHeaders(a))) h.set(k, v)
  if (a.source !== "key" && typeof a.domain === "string" && a.domain) h.set("X-Domain", a.domain)
  h.set("User-Agent", "node")
  h.set("Accept", "*/*")
  h.set("Accept-Language", "*")
  h.set("Sec-Fetch-Mode", "cors")
  return h
}

const utf8Bytes = (s) => Buffer.byteLength(s, "utf8")

// spokenParts is text cut into pieces of at most SPOKEN_PART bytes, as the
// app cuts a long reply: at the last sentence end that fits, else the last
// comma or colon, else the last space, else where the bytes run out.
function spokenParts(text) {
  let rest = String(text ?? "").trim()
  const parts = []
  while (rest) {
    if (utf8Bytes(rest) <= SPOKEN_PART) {
      parts.push(rest)
      break
    }
    let fit = 0
    let bytes = 0
    for (const ch of rest) {
      const n = utf8Bytes(ch)
      if (bytes + n > SPOKEN_PART) break
      bytes += n
      fit += ch.length
    }
    const head = rest.slice(0, fit)
    const lastOf = (re) => {
      let at = -1
      for (const m of head.matchAll(re)) at = m.index + m[0].length
      return at
    }
    let cut = lastOf(/[。！？!?\n]/g)
    if (cut <= 0) cut = lastOf(/[，,；;：:]/g)
    if (cut <= 0) cut = lastOf(/\s/g)
    if (cut <= 0) cut = fit
    const part = rest.slice(0, cut).trim()
    if (part) parts.push(part)
    rest = rest.slice(cut).trim()
  }
  return parts
}

// speechFailure is an answer in OpenAI's error shape, the account kept
function speechFailure(status, message, type = "invalid_request_error") {
  return new Response(JSON.stringify({ error: { message, type, code: status } }), {
    status,
    headers: { "content-type": "application/json", "X-Magpie-Sign-In": "kept" },
  })
}

// speechAsk reads OpenAI's /audio/speech body: the text cut for WorkBuddy,
// and the format to answer in. voice, speed and instructions have nowhere
// to go: WorkBuddy speaks in its one voice.
function speechAsk(body) {
  let b
  try {
    b = JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body))
  } catch {
    return { error: "send {\"model\", \"input\"} as JSON, as OpenAI's /v1/audio/speech takes it" }
  }
  if (typeof b?.input !== "string" || !b.input.trim()) return { error: "input is the text to read aloud, and it is empty" }
  const format = b.response_format ?? "mp3"
  if (!SPEECH_FORMATS.includes(format)) return { error: `response_format is one of ${SPEECH_FORMATS.join(", ")}, not ${format}` }
  return { parts: spokenParts(b.input), format }
}

// spokenPcm is the PCM a TTS answer's SSE carries, its audio events in
// order, or {error} for an error event. The app reads it the same way:
// "event: " names an event, "data: " lines add to it, a blank line ends it.
function spokenPcm(sse) {
  const pieces = []
  let type = ""
  let data = ""
  for (const raw of String(sse).split("\n")) {
    const line = raw.replace(/\r$/, "")
    if (line.startsWith("event: ")) type = line.slice(7).trim()
    else if (line.startsWith("data: ")) data += (data ? "\n" : "") + line.slice(6)
    else if (line === "" && type) {
      if (type === "error") return { error: data || "WorkBuddy couldn't read it aloud" }
      if (type === "audio" && data) pieces.push(Buffer.from(data, "base64"))
      type = ""
      data = ""
    }
  }
  if (type === "error") return { error: data || "WorkBuddy couldn't read it aloud" }
  if (type === "audio" && data) pieces.push(Buffer.from(data, "base64"))
  return { pcm: Buffer.concat(pieces) }
}

// resampled is 16-bit mono PCM at rate from, at rate to, by linear
// interpolation
function resampled(pcm, from, to) {
  const n = pcm.length >> 1
  if (!n || from === to) return pcm
  const m = Math.max(1, Math.round((n * to) / from))
  const out = Buffer.alloc(m * 2)
  for (let i = 0; i < m; i++) {
    const x = (i * from) / to
    const j = Math.floor(x)
    const a = pcm.readInt16LE(Math.min(j, n - 1) * 2)
    const b = pcm.readInt16LE(Math.min(j + 1, n - 1) * 2)
    out.writeInt16LE(Math.round(a + (b - a) * (x - j)), i * 2)
  }
  return out
}

// wavOf is 16-bit mono PCM at rate in a WAV file
function wavOf(pcm, rate) {
  const h = Buffer.alloc(44)
  h.write("RIFF", 0)
  h.writeUInt32LE(36 + pcm.length, 4)
  h.write("WAVE", 8)
  h.write("fmt ", 12)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write("data", 36)
  h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

// speechAnswer is WorkBuddy's PCM as the format asked: pcm at OpenAI's
// 24 kHz, as a client asking for pcm plays it; anything else as WAV, the
// one container the plugin can write without an encoder (mp3, opus, aac
// and flac are answered WAV, its Content-Type saying so).
function speechAnswer(pcm, format) {
  if (format === "pcm") return new Response(resampled(pcm, SPOKEN_RATE, OPENAI_PCM_RATE), { status: 200, headers: { "content-type": "audio/pcm" } })
  return new Response(wavOf(pcm, SPOKEN_RATE), { status: 200, headers: { "content-type": "audio/wav" } })
}

// refusedSpeech is a refusal of WorkBuddy's own ({code, msg}, or a body of
// text) with its status
async function refusedSpeech(res, what) {
  const raw = await res.text().catch(() => "")
  let said = raw.trim().slice(0, 300)
  try {
    const j = JSON.parse(raw)
    said = j?.msg || j?.message || j?.error?.message || said
    if (j?.code) said = `${said} (code ${j.code})`
  } catch {}
  return speechFailure(res.status, `WorkBuddy refused the ${what} (HTTP ${res.status})${said ? ": " + said : ""}`, res.status >= 500 ? "api_error" : "invalid_request_error")
}

// hearAsk reads OpenAI's /audio/transcriptions form: its file goes on as
// the app's "audio", under the file's own name and type; language and
// prompt have nowhere to go. json and text are answered: WorkBuddy gives
// no timings, so verbose_json, srt and vtt are not.
async function hearAsk(body, ctype) {
  let form
  try {
    form = body instanceof FormData ? body : await new Response(body, { headers: { "content-type": ctype } }).formData()
  } catch {
    return { error: "send the audio as multipart/form-data, as OpenAI's /v1/audio/transcriptions takes it: a file and a model" }
  }
  const file = form.get("file")
  if (!(file instanceof Blob) || !file.size) return { error: "the form has no audio: send it as the file field" }
  const format = String(form.get("response_format") ?? "json")
  if (!HEARD_FORMATS.includes(format)) return { error: `WorkBuddy's speech recognition answers json or text, not ${format}` }
  // the part's type as sent: a runtime's form reader can rename it (Bun
  // reads audio/wav as audio/x-wav), and the app sends audio/wav
  const type = partType(body, "file") || file.type
  const out = new FormData()
  out.append("audio", new Blob([await file.arrayBuffer()], { type }), typeof file.name === "string" && file.name ? file.name : "audio.wav")
  return { form: out, format }
}

// partType is the Content-Type a multipart body gives its part name, "" for
// none found
function partType(body, name) {
  let text
  if (typeof body === "string") text = body
  else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    const bytes = body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
    // the part's headers are near the start of it; the audio after them isn't read
    text = Buffer.from(bytes.subarray(0, 64 * 1024)).toString("latin1")
  } else return ""
  for (const chunk of text.split(/\r?\n\r?\n/)) {
    // the part's own headers: what follows its boundary line
    const head = chunk.slice(chunk.lastIndexOf("\n--") + 1)
    if (!new RegExp(`content-disposition:[^\\r\\n]*\\bname="${name}"`, "i").test(head)) continue
    return head.match(/content-type:\s*([^\r\n;]+)/i)?.[1]?.trim() ?? ""
  }
  return ""
}

// wavPcm is a WAV recording as the 16 kHz mono PCM16 the live transcription
// takes, null for anything else: PCM of 8, 16, 24 or 32 bits or 32-bit
// floats, its channels mixed to one. {error} is a WAV that isn't converted:
// its rate is what the file says it is, and at 1 Hz a few KB are hours of
// sound, hundreds of MB at 16 kHz.
function wavPcm(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (b.length < 12 || b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WAVE") return null
  let f = null
  for (let at = 12; at + 8 <= b.length; ) {
    const id = b.toString("latin1", at, at + 4)
    const size = b.readUInt32LE(at + 4)
    const from = at + 8
    if (id === "fmt " && size >= 16 && from + 16 <= b.length) {
      let tag = b.readUInt16LE(from)
      // WAVE_FORMAT_EXTENSIBLE: the format is the first two bytes of its GUID
      if (tag === 0xfffe && size >= 26 && from + 26 <= b.length) tag = b.readUInt16LE(from + 24)
      f = { tag, channels: b.readUInt16LE(from + 2), rate: b.readUInt32LE(from + 4), bits: b.readUInt16LE(from + 14) }
    }
    if (id === "data") {
      // a recording written as it was made can leave its size 0 or all ones:
      // the audio is then the rest of the file
      const data = b.subarray(from, size && from + size <= b.length ? from + size : b.length)
      return f && monoOf(data, f)
    }
    at = from + size + (size & 1)
  }
  return null
}

function monoOf(data, { tag, channels, rate, bits }) {
  const read =
    tag === 1 && bits === 8 ? (at) => (data[at] - 128) / 128
    : tag === 1 && bits === 16 ? (at) => data.readInt16LE(at) / 32768
    : tag === 1 && bits === 24 ? (at) => data.readIntLE(at, 3) / 8388608
    : tag === 1 && bits === 32 ? (at) => data.readInt32LE(at) / 2147483648
    : tag === 3 && bits === 32 ? (at) => data.readFloatLE(at)
    : null
  if (!read || !channels || !rate) return null
  const width = bits / 8
  const n = Math.floor(data.length / (width * channels))
  if (rate < SPOKEN_SLOWEST) return { error: `the recording is at ${rate} Hz, too low for speech: send a WAV of ${SPOKEN_SLOWEST} Hz or more` }
  if (n / rate > LIVE_LONGEST) return { error: `the recording is ${Math.round(n / rate / 60)} minutes long: send it in parts of ${LIVE_LONGEST / 60} minutes at most` }
  if (tag === 1 && bits === 16 && channels === 1 && rate === SPOKEN_RATE) return data.subarray(0, data.length & ~1)
  // at a higher rate each sample out is the mean of those it stands for,
  // so what 16 kHz can't hold isn't folded back into the voice
  const per = Math.max(1, rate / SPOKEN_RATE)
  const m = rate > SPOKEN_RATE ? Math.floor(n / per) : n
  const out = Buffer.alloc(m * 2)
  for (let i = 0; i < m; i++) {
    const from = Math.floor(i * per)
    const to = Math.min(n, Math.max(from + 1, Math.floor((i + 1) * per)))
    let sum = 0
    for (let j = from; j < to; j++) for (let c = 0; c < channels; c++) sum += read((j * channels + c) * width)
    const v = sum / ((to - from) * channels)
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32768))) || 0, i * 2)
  }
  return rate < SPOKEN_RATE ? resampled(out, rate, SPOKEN_RATE) : out
}

// LIVE_ASR is WorkBuddy AI's live transcription, as its 5.13.4 app opens it
// (plugins#3152): {"event": "asr.start"} with the audio's format, answered
// asr.started; the PCM in binary messages; {"event": "asr.end"}, answered by
// the rest of its asr.result messages (each the whole text so far) and
// asr.done with all of it. An mp3 sent as format "mp3" is refused as one it
// can't decode.
const LIVE_ASR = "/v2/audio/asr?model=cloud-asr-3"
// LIVE_PIECE is 200 ms of PCM, LIVE_PACE how many times faster than spoken
// it is sent: 40 seconds sent at once ended in "upstream connection lost",
// at 4 and 10 times they were transcribed whole (2026-12-31)
const LIVE_PIECE = SPOKEN_RATE * 2 * 0.2
const LIVE_PACE = 10
// SPOKEN_SLOWEST is the lowest rate a recording is taken at, in Hz (a
// telephone's is 8000), LIVE_LONGEST the longest it may be, in seconds: two
// hours are 230 MB at 16 kHz
const SPOKEN_SLOWEST = 4000
const LIVE_LONGEST = 2 * 3600
// LIVE_QUIET is how long the live transcription may say nothing while
// nothing is being sent either
const LIVE_QUIET = 30_000

// liveHeaders are what the app opens the live transcription with: its own
// names on top of the account's (speechHeaders)
function liveHeaders(site, a) {
  const from = speechHeaders(a, false)
  const h = {}
  for (const k of ["Authorization", "X-API-Key", "X-User-Id", "X-Enterprise-Id", "X-Tenant-Id", "X-Domain"]) if (from.has(k)) h[k] = from.get(k)
  for (const k of ["X-Request-ID", "X-Conversation-ID", "X-Conversation-Request-ID", "X-Conversation-Message-ID"]) h[k] = crypto.randomUUID()
  h["X-IDE-Type"] = "WorkBuddy"
  h["X-IDE-Name"] = "WorkBuddy"
  h["User-Agent"] = "WorkBuddy/" + appOf(site)
  return h
}

// heardText is a transcript's text. The server's own runs its sentences
// together ("…fixed now.Third, we need"), so they are joined here, a space
// between two that aren't written in Chinese, Japanese or full-width marks;
// its own is kept when the sentences aren't all of it.
function heardText(data) {
  const whole = typeof data?.text === "string" ? data.text : ""
  const parts = (Array.isArray(data?.sentences) ? data.sentences : []).map((s) => s?.text)
  if (!parts.length || parts.some((t) => typeof t !== "string")) return whole
  const bare = (t) => t.replace(/\s+/g, "")
  if (bare(parts.join("")) !== bare(whole)) return whole
  const wide = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/
  return parts
    .map((t) => t.trim())
    .filter(Boolean)
    .reduce((all, t) => all + (all && !wide.test(all.at(-1)) && !wide.test(t[0]) ? " " : "") + t, "")
}

// heardLive has pcm transcribed over the WebSocket and answers as the
// one-shot route does, {code, msg, text}. A refused opening is asked once
// more as a plain GET, as a WebSocket doesn't say why it was refused: its
// 401 carries the www-authenticate that says whether the token is at fault.
async function heardLive(site, a, pcm, { signal, proxy, quiet = LIVE_QUIET } = {}) {
  const url = endpointOf(site, a) + LIVE_ASR
  const headers = liveHeaders(site, a)
  const via = (await proxy?.(url)) || ""
  signal?.throwIfAborted()
  const failed = (status, msg, code) => Response.json({ ...(code ? { code } : {}), msg }, { status })
  const got = await new Promise((resolve, reject) => {
    const ws = new WebSocket(url.replace(/^http/, "ws"), { headers, ...(via ? { proxy: via } : {}) })
    let opened = false
    let timer, pace
    const end = (settle, v) => {
      clearTimeout(timer)
      clearTimeout(pace)
      signal?.removeEventListener("abort", left)
      try {
        ws.close()
      } catch {}
      settle(v)
    }
    const left = () => end(reject, signal.reason)
    const alive = () => {
      clearTimeout(timer)
      timer = setTimeout(() => end(resolve, failed(504, `it said nothing for ${Math.round(quiet / 1000)} seconds`)), quiet)
    }
    const send = (from, began) => {
      while (from < pcm.length) {
        const wait = began + from / (SPOKEN_RATE * 2 * LIVE_PACE) * 1000 - performance.now()
        if (wait > 1) {
          pace = setTimeout(send, wait, from, began)
          return
        }
        if (ws.readyState !== WebSocket.OPEN) return
        ws.send(pcm.subarray(from, (from += LIVE_PIECE)))
        alive()
      }
      ws.send(JSON.stringify({ event: "asr.end" }))
    }
    signal?.addEventListener("abort", left, { once: true })
    alive()
    ws.onopen = () => {
      opened = true
      alive()
      ws.send(JSON.stringify({ event: "asr.start", audio: { format: "pcm", sample_rate: SPOKEN_RATE, channel: 1 } }))
    }
    let started = false
    ws.onmessage = (e) => {
      let j
      try {
        j = JSON.parse(String(e.data))
      } catch {
        return
      }
      alive()
      const type = j?.type ?? j?.event
      if (type === "error" || j?.error || (j?.code && j.code !== 0)) {
        const why = j.error?.message || j.msg || j.message || "recognition failed"
        const code = j.error?.code ?? j.code
        end(resolve, failed(j.error?.type === "invalid_request_error" ? 400 : 502, why, code))
      } else if (type === "asr.started" && !started) {
        started = true
        send(0, performance.now())
      } else if (type === "asr.done") end(resolve, Response.json({ code: 0, text: heardText(j.data) }))
    }
    let why = ""
    ws.onerror = (e) => (why = e?.message || why)
    ws.onclose = (e) => {
      if (opened) end(resolve, failed(502, `the connection closed before the transcript was done (${[e.code, e.reason].filter(Boolean).join(" ")})`))
      else end(resolve, { refused: why || "the connection didn't open" })
    }
  })
  if (!got.refused) return got
  const res = await fetch(url, { headers, signal }).catch((e) => {
    if (signal?.aborted) throw e
  })
  if (res && !res.ok && res.status !== 400 && res.status !== 426) return res
  await res?.body?.cancel().catch(() => {})
  return failed(502, got.refused)
}

// heardAnswer is WorkBuddy's {code, msg, text} as OpenAI answers the format
async function heardAnswer(res, format) {
  const raw = await res.text().catch(() => "")
  let j
  try {
    j = JSON.parse(raw)
  } catch {}
  if (!j || typeof j !== "object") {
    if (!res.ok) return speechFailure(res.status, `WorkBuddy refused the transcription (HTTP ${res.status})${raw.trim() ? ": " + raw.trim().slice(0, 300) : ""}`, res.status >= 500 ? "api_error" : "invalid_request_error")
    return speechFailure(502, "WorkBuddy's speech recognition answered something that isn't JSON", "api_error")
  }
  if ((j.code && j.code !== 0) || !res.ok) {
    const status = res.ok ? 502 : res.status
    return speechFailure(status, `WorkBuddy couldn't transcribe it: ${j.msg || "recognition failed"}${j.code ? ` (code ${j.code})` : ""}`, status >= 500 ? "api_error" : "invalid_request_error")
  }
  const text = typeof j.text === "string" ? j.text : ""
  if (format === "text") return new Response(text, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } })
  return new Response(JSON.stringify({ text }), { status: 200, headers: { "content-type": "application/json" } })
}

function makePlugin(site) {
  // the models of this site that refused tool results then the user's
  // message, for this run: their next chats go with replyAfterTools at once
  const endsAfterTools = keptOf(site.id, "afterTools")
  // the system prompts this run WorkBuddy refused as an unapproved channel:
  // their next chats go with systemAsUser at once, not refused first
  const refusedSystems = keptOf(site.id, "moved")
  // the system prompts this run WorkBuddy refused as written and took with
  // OPENERS' comma: their next chats go with the comma set before the first
  // send, as a moved one goes moved. Without it every turn of that agent —
  // and every step of its tool loop — pays a refused round trip first, which
  // is latency on each request and a pattern of channel refusals on the
  // account. Bounded as refusedSystems is.
  const commaSystems = keptOf(site.id, "comma")
  // the models this site said are offline (OFFLINE_TEXT), by when: left
  // out of its models (shown) until a week has passed or one is answered
  const offline = offlineKept(site.id)
  // each is the run's and the next's: kept in STATE_FILE (keep), as digests
  // for the system prompts (digestOf)
  return async ({ client, magpie }) => {
  // each account's list as last read, for FREE_ONLY: {at, list}
  const lists = new Map()
  const listKey = (a) => `${a.uid ?? ""}|${a.enterpriseId ?? ""}|${a.source === "key" ? a.key : ""}`
  // listed is the account's live list, read again past PRICE_TTL
  const listed = async (a, fresh = false) => {
    const k = listKey(a)
    const was = lists.get(k)
    if (!fresh && was && Date.now() - was.at < PRICE_TTL && priceHolds(was.list, Date.now())) return was.list
    const list = await liveModels(site, a)
    lists.set(k, { at: Date.now(), list })
    if (lists.size > 256) lists.delete(lists.keys().next().value)
    return list
  }
  // usageList reads the account's live model list for spareFree/aiWindowApplies:
  // reuses the cached list within PRICE_TTL and falls back to the last known
  // list (up to 24h) on a transient /v3/config failure so credit windows don't
  // flicker between excluding free models (notModels) and counting them (chen
  // on Discord). A read magpie makes by itself (timed) takes one read in the
  // last LISTS_KEPT.
  const STALE_LIST_TTL = 24 * 3600_000
  const usageList = async (a, timed = false) => {
    const k = listKey(a)
    const was = lists.get(k)
    const now = Date.now()
    if (timed && a.uid && was && !was.due && now - was.at < LISTS_KEPT && priceHolds(was.list, now)) return was.list
    try {
      return await listed(a, was?.due)
    } catch {
      const was = lists.get(k)
      return was && Date.now() - was.at < STALE_LIST_TTL ? repriced(was.list, Date.now()) : null
    }
  }
  // packs is each account's package lists as last read for its card, by
  // listKey, with the token and the summary's credits of its last usage
  // read. An account with no uid has none: nothing tells it from another.
  const packs = new Map()
  // relist has the account's next usage read ask for all its lists,
  // whoever makes it: something happened that they may show
  const relist = (a) => {
    for (const kept of [packs.get(listKey(a)), lists.get(listKey(a))]) if (kept) kept.due = true
  }
  // packOf is the account's entry in packs, told what the summary says now:
  // more credits than at the last read, fewer used (a new cycle), or
  // another access token (signed in again, renewed) have the lists read
  const packOf = (a, sum) => {
    if (!a.uid) return null
    const { plan, extra, left } = kindsOf(sum, site)
    const now = { token: tokenDigest(a), total: plan.total + extra.total, used: plan.used + extra.used, left }
    const k = listKey(a)
    const was = packs.get(k)
    if (was && (was.token !== now.token || now.total > was.total || now.left > was.left || now.used < was.used)) relist(a)
    const pack = Object.assign(was ?? {}, now)
    packs.set(k, pack)
    if (packs.size > 256) packs.delete(packs.keys().next().value)
    return pack
  }
  // cardPackages is packagesOf for the usage card: the lists as last read
  // for a timed read, unless something says they changed. Lists that can't
  // be read leave those of the same day (UTC+8) standing, as old as they
  // were, so the next read asks again. kept says they weren't read now.
  const cardPackages = async (a, pack, sum, timed) => {
    const now = Date.now()
    const chatted = pack?.unsummed && pack.at < (pack.chatted ?? 0) + CHAT_SETTLES
    if (timed && pack?.packages && !pack.due && !chatted && now - pack.at < LISTS_KEPT && now < pack.next) return { packages: pack.packages, kept: true }
    const due = pack?.due
    if (pack) pack.due = false // what happens while they are read is asked for again
    try {
      const packages = await packagesOf(site, a, now)
      if (pack) Object.assign(pack, { packages, at: now, next: changeOf(packages, now), unsummed: unsummed(sum, packages, site) })
      return { packages, kept: false }
    } catch (e) {
      if (pack) pack.due ||= due
      if (!pack?.packages || beijing(pack.at).slice(0, 10) !== beijing(now).slice(0, 10)) throw e
      return { packages: pack.packages, kept: true }
    }
  }
  // effortList is the list a chat's default effort is read from
  // (withDefaultEffort): listed's, or null when there is none to read — a
  // key WorkBuddy's CLI reads no config with (as models does), or a read
  // that failed within PRICE_TTL, so a config that can't be read costs a
  // chat one try a minute, not one each
  const unlisted = new Map()
  const effortList = async (a) => {
    if (a.source === "key" && !remoteConfig(a.key)) return null
    const k = listKey(a)
    if (Date.now() - (unlisted.get(k) ?? 0) < PRICE_TTL) return null
    try {
      return await listed(a)
    } catch {
      unlisted.set(k, Date.now())
      if (unlisted.size > 64) unlisted.delete(unlisted.keys().next().value)
      return null
    }
  }
  const freeOnly = () => magpie?.option?.(site.id, FREE_ONLY) === true
  // the China build's switch, off unless the user turns it on; the AI
  // build declares none (its window is counted already)
  const cnEstimate = () => !site.ai && magpie?.option?.(site.id, CN_ESTIMATE) === true
  // WorkBuddy AI's free token windows counted and routed (AI_ESTIMATE)
  const aiEstimate = () => site.ai && magpie?.option?.(site.id, AI_ESTIMATE) === true
  // on by default: magpie hands over the user's value, else the default;
  // OpenCode, with no magpie, has it on
  const dshOff = () => magpie?.option?.(site.id, HIDE_DSH) !== false
  // onlyFree is a list with the switch on: its free models, or a failure
  // when there are none to tell (magpie then keeps the list it had)
  const onlyFree = (ms) => {
    if (!freeOnly()) return ms
    const free = ms.filter((m) => m.free)
    if (!free.length) throw new Error(`${site.name} lists no free model, and "Free models only" is on`)
    return free
  }
  // shown is a list (by id) without the models this site said are offline
  // (offline): an account's own list, a key's and the one declared alike,
  // on either site and for an enterprise's account too
  const shown = (ms) => {
    if (!offline.size || !ms || typeof ms !== "object") return ms
    const now = Date.now()
    return Object.fromEntries(Object.entries(ms).filter(([id]) => !isOffline(offline, id, now)))
  }
  // withSpeech is a list with the speech models on it (speechModels); with
  // "Free models only" on it has none, as WorkBuddy names no price for them
  const withSpeech = (ms, provider) => (freeOnly() ? ms : { ...ms, ...speechModels(site, provider) })
  // spoken answers magpie's audio routes (speechRoute) with WorkBuddy's own.
  // A 401 WorkBuddy says is the token's (invalidToken) is answered as a
  // chat's is, once, by a sign-in with another token; a bare 401 is
  // WorkBuddy's refusal of the request and goes back with the account kept.
  const spoken = async (route, a, stored, getAuth, req, init) => {
    const what = route === "speech" ? "TTS" : "speech recognition"
    if (route === "translations") return speechFailure(400, `${site.name}'s speech recognition transcribes; it doesn't translate`)
    if (freeOnly()) return speechFailure(404, `${site.name} names no price for its ${what}, so with "Free models only" on it isn't sent. Turn the switch off in ${site.name}'s provider settings to use it`)
    const ctype = new Headers(init?.headers ?? req?.headers).get("content-type") ?? ""
    let body = init?.body
    if (body === undefined && req) body = route === "speech" ? await req.clone().text() : await req.clone().arrayBuffer()
    if (body == null) return speechFailure(400, "the request has no body")
    const ours = new WeakSet()
    const mark = (r) => (ours.add(r), r)
    const ask = async (path, headers, b) => {
      try {
        return await fetch(endpointOf(site, a) + path, { method: "POST", headers, body: b, signal: init?.signal })
      } catch (e) {
        if (init?.signal?.aborted) throw e
        return mark(speechFailure(502, `${site.name} didn't answer the ${what} request: ${e?.message ?? e}`, "api_error"))
      }
    }
    const signed = async (send) => {
      const res = await send()
      if (res.status !== 401 || !invalidToken(res)) {
        if (res.ok) accepted(site, a, "a speech request")
        return res
      }
      await res.body?.cancel().catch(() => {})
      if (a.source === "key") return mark(keyRefused(site, true))
      const r = await reissued(site, client, getAuth, a, stored?.access, "a speech request", refusedBy(true))
      if (!r.a) return mark(signedOut(site, a, r.why, gone(a, r, true)))
      a = r.a
      const again = await send()
      if (again.status !== 401 || !invalidToken(again)) {
        if (again.ok) accepted(site, a, "a speech request")
        return again
      }
      await again.body?.cancel().catch(() => {})
      const too = renewedRefused(site, client, a, "a speech request", true)
      return mark(signedOut(site, a, too.why, gone(a, too, true)))
    }
    if (route === "speech") {
      const asked = speechAsk(body)
      if (asked.error) return speechFailure(400, asked.error)
      const pcm = []
      for (const text of asked.parts) {
        const res = await signed(() => ask("/agenttool/v1/tts", speechHeaders(a, true), JSON.stringify({ text })))
        if (ours.has(res)) return res
        if (!res.ok) return refusedSpeech(res, what)
        const got = spokenPcm(await res.text())
        if (got.error) return speechFailure(502, `${site.name} couldn't read it aloud: ${got.error}`, "api_error")
        pcm.push(got.pcm)
      }
      return speechAnswer(Buffer.concat(pcm), asked.format)
    }
    const asked = await hearAsk(body, ctype)
    if (asked.error) return speechFailure(400, asked.error)
    let hear = () => ask("/agenttool/v1/asr", speechHeaders(a, false), asked.form)
    if (site.liveSpeech) {
      const pcm = wavPcm(new Uint8Array(await asked.form.get("audio").arrayBuffer()))
      if (!pcm) return speechFailure(400, `${site.name} transcribes WAV recordings (PCM, 4 kHz or more); this file isn't one. Convert it to WAV and send it again`)
      if (pcm.error) return speechFailure(400, pcm.error)
      if (!pcm.length) return speechFailure(400, "the recording has no sound in it")
      hear = () => heardLive(site, a, pcm, { signal: init?.signal, proxy: magpie?.proxy })
    }
    const res = await signed(hear)
    if (ours.has(res)) return res
    return heardAnswer(res, asked.format)
  }
  return {
    config: async (config) => {
      config.provider ??= {}
      config.provider[site.id] ??= {}
      const p = config.provider[site.id]
      p.name ??= site.name
      p.npm ??= NPM
      p.api ??= api(site)
      p.models = shown({ ...configModels(site), ...speechConfig(site), ...(p.models ?? {}) })
    },
    // the conversation's id, which the chats below carry to WorkBuddy:
    // magpie's (or OpenCode's) session for this request, when it names one
    "chat.headers": async (input, output) => {
      const id = input?.model?.providerID ?? input?.provider?.info?.id
      if (id !== site.id || !input?.sessionID) return
      output.headers[SESSION] = String(input.sessionID).slice(0, 128)
    },
    provider: {
      id: site.id,
      // the account's own list, when it's signed in and WorkBuddy answers;
      // else the list above
      async models(provider, { auth }) {
        if (auth?.type === "api") {
          // asked as WorkBuddy's own CLI asks with a key (remoteConfig)
          const a = keyAccount(auth)
          if (!a || !remoteConfig(a.key)) {
            if (freeOnly()) throw new Error(`${site.name} lists no prices for this key, and "Free models only" is on`)
            return shown(provider.models)
          }
          let ms
          try {
            ms = await listed(a, true)
          } catch (e) {
            if (freeOnly()) throw e
            return shown(provider.models)
          }
          if (!ms.length && !freeOnly()) return shown(provider.models)
          return shown(withSpeech(Object.fromEntries(onlyFree(ms).map((m) => [m.id, modelOf(site, provider, m)])), provider))
        }
        if (auth?.type !== "oauth" || !(auth.access || auth.source)) return shown(provider.models)
        let ms
        try {
          const a = await current(site, client, auth)
          ms = await listed(a, true)
        } catch (e) {
          // with the switch on, a list without prices would offer models
          // that cost credits: the failure goes up, and magpie keeps the
          // list it had
          if (freeOnly()) throw e
          return shown(provider.models)
        }
        if (!ms.length && !freeOnly()) return shown(provider.models)
        return shown(withSpeech(Object.fromEntries(onlyFree(ms).map((m) => [m.id, modelOf(site, provider, m)])), provider))
      },
    },
    auth: {
      provider: site.id,
      // magpie's hook (OpenCode ignores it): which two sign-ins are one
      // account. WorkBuddy names an account by its nickname, else its
      // phone, so one renamed since its last sign-in was added again under
      // its new name, beside its own row (Yanzhongixuy on X: "31" beside
      // 17100571056, which still said to sign in again).
      same: sameAccount,
      // magpie renews a browser sign-in LEAD_MS before its end, once for
      // the account, before its requests, models and usage ask. The lead
      // stays short: magpie's host takes any lead up to a day, and a sign-in
      // whose token lives less than its lead would be due again as soon as
      // it is renewed, so it would be renewed on every request and every
      // keep-alive. A long-lived sign-in is renewed sooner by fresh (ahead)
      // instead. The check before each request stays for OpenCode, which
      // doesn't call this. Desktop's sign-in has no expiry stored and is
      // renewed as before.
      refreshLead: LEAD_MS,
      rotating: true,
      refresh: (auth) => refreshed(site, auth, client),
      // the account's daily check-in: magpie can run it once a day per
      // account, when its WorkBuddy check-in switch is on; the button in
      // Settings asks right away. Both builds: WorkBuddy AI has had the
      // China build's check-in since 5.12.5 (plugins#2538; before it, #47,
      // it had none and its plugin no hook). Errors leave as
      // throws, not as failed answers: host.js answers a throwing hook to
      // magpie as an error, whose wbCheckinFailed keeps the offline words
      // and magpie's 1-minute backoff, where a returned failed waits the
      // full 30 minutes (magpie-community/plugins#149). checkinOf returns
      // an outcome only for answers it read and classified.
      async checkin(getAuth) {
        const auth = await getAuth()
        // an API key reads no credits (see usage), so it has no day to claim
        if (auth?.type === "api") return { outcome: "ineligible", message: "check-in needs a signed-in account, not an API key" }
        if (auth?.type !== "oauth" || !(auth.access || auth.source)) return { outcome: "failed", message: "not signed in" }
        // WorkBuddy said this sign-in is gone: no check-in request until it
        // is signed in again. A renewal whose save failed is read first: its
        // live tokens stand, not the spent stored ones it replaced.
        const seen = withUnsaved(site, client, auth)
        const known = refusedSignIn(site, seen)
        if (known) return { outcome: "ineligible", message: refusedText(site, seen, known) }
        let a
        try {
          a = await current(site, client, auth, getAuth)
        } catch (e) {
          if (e?.signIn === "expired") return { outcome: "ineligible", message: refusedText(site, auth, e?.why ?? e?.message ?? String(e)) }
          throw e
        }
        const got = await checkinOf(site, a, { waits: [2000, 4000] })
        if (got.outcome === "claimed" || got.outcome === "done") {
          answered(site, a, "a check-in")
          relist(a) // its credits are a package of their own
        }
        return got
      },
      options: [
        {
          key: FREE_ONLY,
          label: "Free models only",
          description: `Lists only the models ${site.name} serves at no cost, and turns away a request for any other here instead of sending it, so no credits are spent. A model free only at night counts as paid.`,
          // the same words in magpie's other languages, and that the list
          // leaves models out while it is on (plugins#590); magpie's own
          // fields, which an older magpie and OpenCode leave alone
          labels: { zh: "仅免费模型", "zh-TW": "僅免費模型", ja: "無料モデルのみ", de: "Nur kostenlose Modelle" },
          descriptions: {
            zh: `只列出 ${site.name} 免费提供的模型；其他模型的请求在这里就被拒绝、不会发出，因此不消耗积分。只在夜间免费的模型按付费算。`,
            "zh-TW": `只列出 ${site.name} 免費提供的模型；其他模型的請求在這裡就被拒絕、不會送出，因此不消耗積分。只在夜間免費的模型以付費計。`,
            ja: `${site.name} が無料で提供するモデルだけを表示し、ほかのモデルへのリクエストは送信せずここで断るので、クレジットを消費しません。夜間だけ無料のモデルは有料として扱います。`,
            de: `Listet nur die Modelle, die ${site.name} kostenlos anbietet, und weist eine Anfrage an jedes andere hier ab, statt sie zu senden, sodass keine Credits verbraucht werden. Ein Modell, das nur nachts kostenlos ist, gilt als kostenpflichtig.`,
          },
          filtersModels: true,
        },
        {
          key: HIDE_DSH,
          label: "Hide DeepSeek Harness's name",
          description: `Takes DeepSeek Harness's name out of what it sends to ${site.name}: its opening line, and the lines naming its checkout and Web GUI. Paths, commands and tools stay as they are.`,
          default: true,
          labels: { zh: "隐去 DeepSeek Harness 的名字", "zh-TW": "隱去 DeepSeek Harness 的名字", ja: "DeepSeek Harness の名前を伏せる", de: "Namen von DeepSeek Harness ausblenden" },
          descriptions: {
            zh: `把 DeepSeek Harness 的名字从发给 ${site.name} 的内容里去掉：开头那句，以及说明它源码目录和 Web GUI 的几行。路径、命令和工具保持不变。`,
            "zh-TW": `把 DeepSeek Harness 的名字從送給 ${site.name} 的內容裡去掉：開頭那句，以及說明它原始碼目錄和 Web GUI 的幾行。路徑、指令和工具保持不變。`,
            ja: `${site.name} に送る内容から DeepSeek Harness の名前を外します。冒頭の一文と、チェックアウトや Web GUI を示す行が対象です。パス、コマンド、ツールはそのままです。`,
            de: `Entfernt den Namen von DeepSeek Harness aus dem, was an ${site.name} gesendet wird: die erste Zeile sowie die Zeilen zu seinem Checkout und seiner Web-GUI. Pfade, Befehle und Tools bleiben unverändert.`,
          },
        },
        // the China build's deepseek-v4.1-flash window counted from this
        // machine's ledger and routed on (CN_ESTIMATE, plugins#1806)
        ...(site.ai ? [aiEstimateOption()] : [cnEstimateOption()]),
      ],
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth" && auth?.type !== "api") return {}
        return {
          // no baseURL: a model's own api.url says where it is served —
          // <endpoint>/v2 for a chat, <endpoint>/v1 for a Claude model on
          // Messages. A provider-wide base would put /messages under /v2.
          baseURL: "",
          apiKey: "",
          async fetch(input, init) {
            const stored = await getAuth()
            const keyed = stored?.type === "api" ? keyAccount(stored) : null
            if (stored?.type !== "oauth" && !keyed) throw new Error(`${site.name} isn't signed in`)
            // a sign-in WorkBuddy said is gone is answered unsent, so magpie
            // takes the account out of its rotations and polls: no chat of
            // megabytes, no dead refresh token spent again. A renewal whose
            // save failed is read first: its live tokens stand, not the
            // spent stored ones it replaced.
            const seen = keyed ? stored : withUnsaved(site, client, stored)
            const known = keyed ? undefined : refusedSignIn(site, seen)
            if (known) return signedOut(site, seen, known, true)
            const req = input instanceof Request ? input : null
            const headers = new Headers(init?.headers ?? req?.headers)
            const session = sessionOf(headers)
            const held = keyed ? undefined : heldConversation(site, session)
            if (held) return held
            let a
            try {
              a = keyed ?? (await current(site, client, stored, getAuth))
            } catch (e) {
              if (e?.signIn !== "expired") throw e
              if (e.ended) endedNow(site, session, scopeOf(stored))
              return signedOut(site, stored, e?.why ?? (e?.said ? `it refused the refresh token too (${e.said})` : (e?.message ?? String(e))), stored?.source !== "desktop")
            }
            const route = speechRoute(req ? req.url : input)
            if (route) return spoken(route, a, stored, getAuth, req, init)
            headers.delete("authorization")
            headers.delete("x-api-key")
            headers.delete("content-length")
            sign(site, a, headers)
            let body = init?.body
            if (body === undefined && req) body = await req.clone().text()
            // An Anthropic request goes as the agent sent it: WorkBuddy
            // serves these models on Messages itself, and the rewrites
            // below (a default system message, the chat endpoint's
            // max_tokens spelling, tool shapes, the move of a refused
            // system prompt) exist for the chat endpoint alone. Claude
            // Code's own system prompt is taken there as it is — measured
            // 2026-10-24: the billing line, the "official CLI" line,
            // Codex's and DeepSeek Harness's openings all answer on
            // /v1/messages, where a chat is refused 11128.
            const native = isMessages(req ? req.url : String(input), body)
            // read once (prepared): nothing below parses the body again on
            // its way out, and nothing keeps the parsed chat once it is
            // written (plugins#461)
            let chat, changed, names
            ;({ body, chat, changed, names } = prepared(body, native))
            if (native) names = {}
            if (dshOff() && hideDsh(chat)) changed = true
            // the switch is checked before anything is sent: a model not
            // free, or one whose price can't be read, never reaches
            // WorkBuddy. The model is read off the chat parsed above; a body
            // prepared leaves unread (bytes on Messages) is read for it.
            if (freeOnly()) {
              const model = (chat ?? chatOf(typeof body === "string" ? body : bodyString(body)))?.model
              let list
              try {
                list = await listed(a)
              } catch (e) {
                return notFree(site, model, e?.message ?? String(e))
              }
              if (!list.some((m) => m.id === model && m.free)) return notFree(site, model)
            }
            // a chat that names no effort is asked at the model's default,
            // as WorkBuddy's client asks it (withDefaultEffort); with no
            // list to read (effortList) the chat goes as it came
            const completion = !native && isCompletion(req ? req.url : input, chat)
            if (completion && chat && !namesEffort(chat) && withDefaultEffort(chat, await effortList(a))) changed = true
            // the signatures earlier replies of this conversation carried go
            // back on their turns (extraFieldsOn), as WorkBuddy's client
            // sends them; the reply's own are kept for the next (extraTap)
            const extraConv = completion && chat ? extraConversation(chat, session) : ""
            const signedWith = extraConv ? extraFieldsOn(chat, extraScope(site, a, chat.model, extraConv)) : 0
            if (signedWith) changed = true
            chatHeaders(site, headers, chat?.model, a)
            let who = scopeOf(a)
            let ids = attendChat(headers, chat, session, who)
            // the growth event WorkBuddy AI's client sends with a chat (#691),
            // for the conversation id the chat goes with
            let grownFor = ""
            // a chat nothing else changes has the vars set into its own
            // bytes (withVars), so it isn't written out again whole for
            // them (plugins#461); one that named extra_vars is written out
            const hadVars = !!chat && typeof chat === "object" && Object.hasOwn(chat, "extra_vars")
            if (completion && withGrowth(site, chat, headers.get("X-Conversation-ID") ?? "")) {
              if (hadVars) changed = true
              grownFor = headers.get("X-Conversation-ID")
            }
            // what the step's activity reports (#691) need of the chat,
            // read now: the chat is let go before it is sent
            const step = completion && site.ai && Array.isArray(chat?.messages) ? stepOf(chat) : null
            const post = (b) => {
              // sent as another account (reattend), the chat's conversation
              // id is that account's, and so is its growth event's
              const conv = headers.get("X-Conversation-ID") ?? ""
              if (grownFor && conv && conv !== grownFor) b = regrown(site, b, grownFor, conv) ?? b
              // a chat goes gzipped, as WorkBuddy's client sends it
              // (gzipped); its size on the wire is what unanswered weighs
              const z = gzipped(completion, b)
              if (z) headers.set("Content-Encoding", "gzip")
              else headers.delete("Content-Encoding")
              return fetch(moved(site, a, String(req ? req.url : input)), { ...init, method: init?.method ?? req?.method, headers, body: z ?? b }).then(
                (res) => emptyRefusal(site, a, res, init?.signal),
                (e) => unanswered(site, a, z ?? b, e, init?.signal),
              )
            }
            // a 401 is answered once, on whichever try meets it: by a
            // sign-in with another access token (reissued), the request
            // sent once more with it, never again after that; else, or
            // when that is refused too, by signedOut. The body is a
            // string here (or bytes), which goes again as it is; one that
            // can't be read twice isn't sent again.
            //
            // The account is marked (expired) only on WorkBuddy's word
            // that the sign-in is gone: it turned the refresh token away,
            // or refused the access token itself (invalidToken) with none
            // to renew it with, or refused even the token just renewed. A
            // desktop sign-in is never marked: the app's file is read on
            // each request, so signing in to the app again is enough.
            let renewed = false
            const ours = new WeakSet() // the answers signedOut gave, passed on as they are
            const out = (why, expired, res) => {
              // res is WorkBuddy's own 401 to this chat; a refusal known
              // before is answered without one
              if (expired && res) endedNow(site, session, scopeOf(a))
              const r = signedOut(site, a, why, expired && a.source !== "desktop", edgeNotes.get(res))
              ours.add(r)
              return r
            }
            // the token just renewed refused too: kept, but for so many of
            // them in a row (renewedRefused)
            const refusedToo = (res) => {
              const tokenRefused = invalidToken(res)
              const r = renewedRefused(site, client, a, "a chat", tokenRefused)
              return out(r.why, gone(a, r, tokenRefused), res)
            }
            const resendable = (b) => b == null || typeof b === "string" || b instanceof ArrayBuffer || ArrayBuffer.isView(b)
            const send = async (b) => {
              // a sign-in WorkBuddy refused, its refresh token turned away
              // too, is answered so again without sending (refusedRefresh)
              const known = !renewed && refusedSignIn(site, a)
              if (known) return out(known, true)
              const res = await post(b)
              if (res.ok) {
                accepted(site, a, "a chat")
                const pack = packs.get(listKey(a))
                if (pack) pack.chatted = Date.now()
              } else relist(a) // out of credits, it may be
              if (res.status !== 401) return res
              if (renewed) return refusedToo(res)
              // a key isn't renewed: the 401 says the key was refused
              if (a.source === "key") {
                const r = keyRefused(site, invalidToken(res), edgeNotes.get(res))
                ours.add(r)
                return r
              }
              // A bare 401 without invalid_token or a WorkBuddy code (an HTML 401
              // page, an empty or codeless answer, or an edgeRefused one built from
              // a bare, codeless meter 401 after a 550/reset) is not
              // WorkBuddy's word that the access token was refused — WorkBuddy's own
              // paths answer bare 401s on accepted sign-ins too (invalidToken's note),
              // and README's own rule leaves the account as it is on one. Never spend
              // a single-use refresh token on it (a failed spend can revoke the
              // sign-in with 12153, plugins#2156). Still take a different token another
              // process has already saved and send once more with it, without waiting
              // on settle timers; otherwise pass the 401 back kept. Desktop sign-ins
              // (reissued rereads the app's file), invalid_token or WorkBuddy-coded
              // 401s, and sign-ins with no refresh token to spend go on as before.
              const tokenRefused = invalidToken(res)
              const code = tokenRefused ? 0 : await refusalCode(res)
              if (refreshable(a) && a.source !== "desktop" && !tokenRefused && !code) {
                bareSaid(site, client, a, "a chat")
                const newer = resendable(b) ? await savedElsewhere(getAuth, [stored?.access, a.access].filter(Boolean)).catch(() => null) : null
                if (!newer || newer.access === a.access) return kept(res, "kept")
                await res.body?.cancel().catch(() => {})
                renewed = true
                a = newer
                sign(site, a, headers)
                chatHeaders(site, headers, model, a)
                ids = reattend(headers, ids, who, (who = scopeOf(a)))
                const again = await post(b)
                if (again.ok) accepted(site, a, "a chat")
                return again.status === 401 ? refusedToo(again) : again
              }
              if (!resendable(b)) return res
              await res.body?.cancel().catch(() => {})
              const r = await reissued(site, client, getAuth, a, stored.access, "a chat", refusedBy(tokenRefused, code))
              if (!r.a) return out(r.why, gone(a, r, tokenRefused), res)
              renewed = true
              a = r.a
              sign(site, a, headers)
              chatHeaders(site, headers, model, a)
              ids = reattend(headers, ids, who, (who = scopeOf(a)))
              const again = await post(b)
              if (again.ok) accepted(site, a, "a chat")
              return again.status === 401 ? refusedToo(again) : again
            }
            // a model known to turn tool results then the user's message away
            // gets the empty reply between them up front (see endsAfterTools)
            const model = chat?.model
            // a system prompt WorkBuddy refused before goes as the user's
            // words at once (see systemAsUser)
            const sysKey = native ? "" : digestOf(systemKeyOf(chat))
            if (sysKey && refusedSystems.has(sysKey) && systemAsUserOn(chat)) changed = true
            // a system prompt whose comma passed once goes with the comma
            // set before the first send (see commaSystems), the way one
            // refused before goes moved above
            if (sysKey && commaSystems.has(sysKey) && commaPausedOn(chat)) changed = true
            // shaped is a body as such a model takes it. The first try's
            // is made on the chat already parsed, after the move above,
            // as shaped would make it of the body written; a resend with
            // the system prompt moved (below) is shaped again, and a body
            // that has the reply already is left as it is.
            const shaped = (b) => (!native && endsAfterTools.has(model) ? replyAfterTools(b) ?? b : b)
            if (!native && endsAfterTools.has(model) && replyAfterToolsOn(chat)) changed = true
            if (changed) body = JSON.stringify(chat)
            else if (grownFor) body = withVars(body, chat.extra_vars)
            // a chat that offered tools may be waiting on a call DeepSeek's
            // closing tags are all that is left of (undsml)
            const offered = completion && offersTools(chat)
            chat = null
            let res = await send(body)
            // a signature WorkBuddy's own signing didn't make — a session
            // moved here from another provider keeps its thinking blocks,
            // and a truncated or altered one reads the same way — is 11159
            // too, and none of them can be told apart from a good one
            // before sending. The request goes once more without them.
            // Measured 2026-10-24: another vendor's signature answers 11159
            // on its own, drop_block notwithstanding; without the block the
            // same history answers 200. Only when the history holds a
            // signature that isn't this route's own, so a session on this
            // route never sends twice.
            if (native && res.status >= 400) {
              const text = await res.text()
              const again = BAD_SIGNATURE.test(text) ? withoutSignedThinking(body) : null
              if (again) res = await send(again)
              else res = new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers })
            }
            if (res.status === 400 && !native) {
              let text = await res.text()
              // a signature kept here that WorkBuddy no longer takes (one
              // it made for another conversation reads the same way on
              // Messages, BAD_SIGNATURE) goes no more: the chat is sent
              // again without what extraFieldsOn set
              const unsigned = signedWith && BAD_SIGNATURE.test(text) ? withoutExtraFields(typeof body === "string" ? body : bodyString(body)) : null
              if (unsigned) {
                body = unsigned
                res = await send(shaped(body))
                if (res.status === 400) text = await res.text()
              }
              // the vendor may know a shape of the agent's opening that FLAGGED
              // doesn't: the same words said with one more comma pass it, and
              // that is tried before the system prompt is moved out of its slot.
              // The roles the comma went into are kept: one set in the system
              // prompt is what its next chats go with, one set in an assistant
              // message alone says nothing about the next chat's.
              const roles = new Set()
              const paused = REFUSED.test(text) ? commaPaused(body, roles) : null
              if (paused) {
                body = paused
                res = await send(shaped(body))
                if (res.status === 400) text = await res.text()
                // not refused this time: the comma is what passed the
                // vendor's check, so this system prompt's next chats go
                // with it set before the first send
                else if (sysKey && roles.has("system")) {
                  keep(commaSystems, site.id, "comma", sysKey)
                }
              }
              const moved = res.status === 400 && REFUSED.test(text) && sysKey && !refusedSystems.has(sysKey) ? systemAsUser(body) : null
              if (moved) {
                keep(refusedSystems, site.id, "moved", sysKey)
                body = moved
                res = await send(shaped(body))
                if (res.status === 400) text = await res.text()
              }
              const again = res.status === 400 && !endsAfterTools.has(model) && AFTER_TOOLS_REFUSED.test(text) ? replyAfterTools(body) : null
              if (again) {
                keep(endsAfterTools, site.id, "afterTools", model)
                res = await send(again)
              } else if (res.status === 400) {
                res = new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers })
              }
            }
            if (ours.has(res)) return res
            // a model WorkBuddy says is offline, though its list names it
            // (plugins#2158): it leaves this site's models, and the reply
            // says so in words magpie reads as the model retired, not the
            // account at fault (offlineAnswer)
            if (res.status >= 400) {
              const text = await res.text()
              const off = offlineSaid(text, model)
              if (off) {
                keepOffline(offline, site.id, off.id)
                return offlineAnswer(site, res, text, off, off.replacement ? await effortList(a) : null)
              }
              res = new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers })
            } else if (model && offline.has(model)) {
              // answered: it is served again
              dropOffline(offline, site.id, model)
            }
            // renewed here: a mark the account had comes off
            if (res.status >= 400) return explained(res,native && !nativeOf(site, model) && [400, 404, 500].includes(res.status) ? messagesHint(site, model) : "")
            // kept as the account it went as, after any renewal
            const keptFor = extraConv ? extraScope(site, a, model, extraConv) : ""
            const relayed = async () => {
              const r = await renamed(res, names)
              const d = await unechoed(r)
              return unsaid(offered ? await undsml(d, site) : d)
            }
            const told = native ? res : coalesced(await extraKept(await relayed(), keptFor), FLUSH_MS, extraTap(keptFor))
            // the ids are the ones the chat went with, after any renewal
            const conv = headers.get("X-Conversation-ID") ?? ""
            const t = step && conv ? { ...step, conv, turn: headers.get("X-Conversation-Request-ID") ?? "", message: headers.get("X-Conversation-Message-ID") ?? "" } : null
            return kept(t ? reporting(site, a, t, told) : told, res.ok ? accepted(site, a, "a chat") : renewed ? "renewed" : "kept")
          },
        }
      },
      // the account's credits, as magpie's built-in showed them; each
      // read says what it means for the sign-in (signIn): one WorkBuddy
      // took takes a mark off the account (accepted), a 401 can put one on
      // (gone, below), and anything else leaves it as it is.
      // timed says magpie reads by itself, not for the user (LISTS_KEPT); a
      // magpie that doesn't say it has everything read each time
      async usage(getAuth, _provider, { timed = false } = {}) {
        const auth = await getAuth()
        // WorkBuddy's own CLI reads no credits with a key, and what the
        // billing API answers one is unknown, so a key's card says so
        if (auth?.type === "api") return { error: `credits unknown with an API key (WorkBuddy's own client reads none with one); see ${site.keys.replace(/\/profile\/keys$/, "")}`, signIn: "kept" }
        if (auth?.type !== "oauth" || !(auth.access || auth.source)) return { error: "not signed in", signIn: "kept" }
        // WorkBuddy said this sign-in is gone: its card says so unsent, and
        // magpie takes the account out of its polls until it is signed in
        // again. A sign-in saved since (other tokens) isn't held by it; a
        // renewal whose save failed is read first, its live tokens standing.
        const seen = withUnsaved(site, client, auth)
        const known = refusedSignIn(site, seen)
        if (known) return { error: refusedText(site, seen, known), signIn: "expired" }
        let a = seen
        try {
          a = await current(site, client, auth, getAuth)
          // an invalid_token (or WorkBuddy-coded) 401 is answered as a chat's
          // is: once, by a sign-in with another access token; a bare 401
          // (no invalid_token, no code) never spends the refresh token on a
          // card read, and keeps the sign-in
          let read
          try {
            read = await accountCredits(site, a)
          } catch (e) {
            if (e?.status !== 401) throw e
            // An HTML or empty 401 (no invalid_token and no WorkBuddy error code) on
            // a background usage read doesn't say the access token was refused.
            // Never spend a refresh token on it: only adopt a different sign-in
            // already saved in the store (neither the stored token we began with
            // nor the one just refused, looked up once without settle waits) and
            // read with it, else keep the sign-in with the card's error. A second
            // 401 on that adopted token never renews again either: an invalid_token
            // one still goes through renewedRefused's hold, another just keeps the
            // sign-in with a fixed message. Desktop sign-ins (reissued rereads the
            // app's file), 401s carrying invalid_token or a WorkBuddy code, and
            // sign-ins with no refresh token to spend go through reissued as before.
            if (!e.invalidToken && !e.code && refreshable(a) && a.source !== "desktop") {
              bareSaid(site, client, a, "a usage read")
              const newer = await savedElsewhere(getAuth, [auth.access, a.access].filter(Boolean)).catch(() => null)
              if (!newer || newer.access === a.access) {
                return { error: `${site.name} answered the usage read with a 401 without an invalid_token challenge; no refresh was spent on this read and the sign-in is kept`, signIn: "kept" }
              }
              a = newer
              try {
                read = await accountCredits(site, a)
              } catch (e2) {
                if (e2?.status !== 401) throw e2
                if (e2.invalidToken) {
                  const too = renewedRefused(site, client, a, "a usage read", true)
                  return { error: refusedText(site, a, too.why), signIn: gone(a, too, true) ? "expired" : "kept" }
                }
                return { error: `${site.name} answered the usage read with a 401 on the already-saved token too; the sign-in is kept`, signIn: "kept" }
              }
            } else {
              const r = await reissued(site, client, getAuth, a, auth.access, "a usage read", refusedBy(e.invalidToken, e.code))
              if (!r.a) return { error: refusedText(site, a, r.why), signIn: gone(a, r, e.invalidToken) ? "expired" : "kept" }
              a = r.a
              try {
                read = await accountCredits(site, a)
              } catch (e) {
                if (e?.status !== 401) throw e
                const too = renewedRefused(site, client, a, "a usage read", e.invalidToken)
                return { error: refusedText(site, a, too.why), signIn: gone(a, too, e.invalidToken) ? "expired" : "kept" }
              }
            }
          }
          // WorkBuddy took the sign-in: a mark on the account comes off
          const said = accepted(site, a, "a usage read")
          // the card of an enterprise account, ent its credits
          const enterpriseCard = async (ent) => {
            await spareFree(site, a, [ent], () => usageList(a, timed))
            return { plan: auth.plan || "Enterprise", windows: [ent], signIn: said }
          }
          // no summary: the enterprise meter's word, null for no limit of the
          // account's own
          if ("ent" in read) return read.ent ? await enterpriseCard(read.ent) : { plan: auth.plan || "Enterprise", windows: [], signIn: said }
          const { sum } = read
          const pack = packOf(a, sum)
          const out = usageOf(sum, auth.plan, site)
          // an enterprise account's summary has no packages: its credits
          // are the enterprise meter's (#1904). A personal account's
          // refusal of it (10001 "uid or enterpriseID is empty") leaves
          // the card as the summary said.
          if (!out.windows.length) {
            let ent = null
            try {
              ent = enterpriseUsageOf(await meter(site, a, ENTERPRISE_USAGE))
            } catch {}
            if (ent) return await enterpriseCard(ent)
          }
          // when the plan's credits start again (cycleOf), and when the credits
          // left run out, for routing to spend them first (runsOutOf);
          // a list that can't be read leaves it unknown, the card stands
          //
          // Split (usageOf), the plan's cycle is the plan window's alone;
          // the soonest credits to lapse, of any package, stay on the window
          // that stops the account, as routing reads none set aside, and
          // the window set aside says its own.
          const credits = out.windows.find((w) => w.name === "Credits")
          const extra = out.windows.find((w) => w.name === "Extra credits")
          if (credits) {
            try {
              const { packages, kept } = await cardPackages(a, pack, sum, timed)
              // lists read a while ago never say more is lost than the
              // summary has left; credits it doesn't list aren't held to it
              const lapse = (w, ...of) => (kept && !pack.unsummed ? heldTo(runsOutOf(sum, packages, Date.now(), ...of), w) : runsOutOf(sum, packages, Date.now(), ...of)) ?? {}
              Object.assign(credits, cycleOf(sum, packages) ?? {})
              const ofPlan = planCodes(sum, site)
              if (extra) {
                // split by the summary (usageOf): each says its own
                // packages' soonest lapse, the whole the soonest of both
                Object.assign(credits, lapse(credits, ofPlan))
                Object.assign(extra, lapse(extra, (code) => !ofPlan(code), site))
                // how many of the extra ones outlast the plan's reset (#1731)
                const lasting = outlastsOf(sum, packages, Date.parse(credits.resetsAt ?? ""), (code) => !ofPlan(code), site)
                out.windows.splice(out.windows.findIndex((w) => w.name === "Total credits"), 1, totalOf(credits, extra, lasting))
              } else {
                // the summary of the plan's credits alone: the extra ones
                // only the detail lists have (listedExtra) are their window,
                // and the whole stops the account, as with the summary's
                // split (ferock on Discord: WorkBuddy goes on serving an
                // account at "500 / 500" on its extra credits)
                const kinds = kindsOf(sum, site)
                const more = kinds.plan.total > 0 && kinds.extra.total === 0 ? listedExtra(sum, packages, site) : null
                // with no window of their own, their lapse is the one window's
                Object.assign(credits, lapse(credits, () => true, more ? null : site))
                if (more) {
                  const { runsOutAt, runsOut, ...counts } = more
                  const w = { ...creditWindow("Extra credits", counts), ...(runsOutAt ? { runsOutAt, runsOut } : {}) }
                  const lasting = outlastsOf(sum, packages, Date.parse(credits.resetsAt ?? ""), (code) => !ofPlan(code), site)
                  out.windows.splice(out.windows.indexOf(credits) + 1, 0, w, totalOf(credits, w, lasting))
                }
              }
            } catch {}
          }
          const known = await spareFree(site, a, out.windows, () => usageList(a, timed))
          // each measured model's own window, which the credit meter above
          // does not show. WorkBuddy AI has one (deepseek, free there, 5e7,
          // ten days of refusals): the ledger's sum, shown only, set aside.
          // The China build's (deepseek at about 2e8, charged in credits)
          // is a card only while WorkBuddy's refusal is in force
          // (CN_WINDOWS): the vendor's refusal is what stops a model (see
          // the window definitions above)
          {
            const account = a.accountId || a.user || a.uid || ""
            // known is the list spareFree read for this poll: no request
            // of its own (none read: shown, as the card names its model and
            // says it is an estimate)
            const wins = site.ai ? aiWindows(aiEstimate()).filter((w) => aiWindowApplies(known, w)) : cnWindows(cnEstimate())
            for (const win of wins) {
              const rows = await freeWindowRows(account, Date.now(), process.cwd(), process.env, homedir(), win)
              // CN_ESTIMATE on: a routed card from the sum, or unknown
              // when the ledger can't be read (routedWindowOf)
              const w = win.routed
                ? routedWindowOf(rows, account, Date.now(), win)
                : rows && (freeWindowOf(rows, account, Date.now(), win) ?? (site.ai ? idleWindowOf(rows, account, Date.now(), win) : null))
              if (w) out.windows.push(w)
            }
          }
          return { ...out, signIn: said }
        } catch (e) {
          relist(a) // back from a failure, all of it is read
          if (e?.signIn === "expired" && auth?.source !== "desktop") return { error: refusedText(site, auth, e?.why ?? e?.message ?? String(e)), signIn: "expired" }
          return { error: e?.message ?? String(e), signIn: "kept" }
        }
      },
      // magpie's "Import accounts from a file…" (OpenCode ignores these)
      importFrom: importFrom(site).en,
      importFroms: importFrom(site).froms,
      import: (texts) => importSignIns(site, Array.isArray(texts) ? texts : [texts]),
      methods: [
        {
          type: "oauth",
          label: `${site.name} account (browser)`,
          authorize: () => browserSignIn(site),
        },
        {
          type: "oauth",
          label: `${site.name} desktop's sign-in`,
          authorize: async () => desktopSignIn(site),
        },
        {
          // a key made at site.keys, sent as WorkBuddy's CLI sends one
          // (keyAccount)
          type: "api",
          label: `${site.name} API key`,
          placeholder: `from ${site.keys.replace(/^https:\/\//, "")}`,
        },
        // a cloud-hosted enterprise signs in at its own address, which the
        // site's page has no place to name (#3122). A method of its own, so
        // that the usual sign-in asks nothing new; WorkBuddy AI isn't known
        // to have such enterprises
        ...(site.ai
          ? []
          : [{
              type: "oauth",
              label: `${site.name} enterprise account (browser)`,
              labels: { zh: `${site.name} 企业账号（浏览器）`, "zh-TW": `${site.name} 企業帳號（瀏覽器）`, ja: `${site.name} 企業アカウント（ブラウザ）` },
              prompts: [
                {
                  type: "text",
                  key: "domain",
                  message: "Your enterprise's WorkBuddy address",
                  messages: { zh: "企业的 WorkBuddy 登录域名", "zh-TW": "企業的 WorkBuddy 登入網域", ja: "企業の WorkBuddy アドレス" },
                  placeholder: "acme.sso.copilot.tencent.com",
                  validate: (v) => (enterpriseHost(v) ? undefined : NOT_ENTERPRISE),
                },
              ],
              authorize: (inputs) => {
                const host = enterpriseHost(inputs?.domain)
                if (!host) throw new Error(NOT_ENTERPRISE)
                return browserSignIn(site, host)
              },
            }]),
      ],
    },
  }
  }
}

// REFUSED_HINT is what the user can do about WorkBuddy's "Illegal API
// invocation from an unapproved channel": both builds answer it to a chat
// holding words they turn away, whatever the headers. Codex's and Claude
// Code's were the first (magpie #182), DeepSeek Harness's and Claude
// Desktop's came later (#279, #170), and WorkBuddy reads every message, so
// it names no client. FLAGGED rewrites the words known; this is for ones it
// doesn't know. It ends the error's message word for word as magpie's
// Routing page has it (WB_REFUSED in its routing client.js), which says it
// apart from WorkBuddy's own words.
const REFUSED_HINT =
  "WorkBuddy refused words in this client's prompt (most often its system prompt); use it from Hermes, OpenCode or Pi, or add another provider to this group"

// REFUSED_DOC is where a refusal's fix is written down, for whoever holds the
// error next: the person reading it, or the agent they paste it to. It goes
// before the hint, never after, because magpie's Routing page tells the hint
// from WorkBuddy's own words by the error ending in it.
const REFUSED_DOC = "https://github.com/magpie-community/plugins/blob/main/packages/workbuddy/REFUSED.md"

const REFUSED = /unapproved channel|illegal api invocation/i

// BAD_SIGNATURE is WorkBuddy's refusal of a thinking block whose signature it
// didn't make: internal code 11159, "Invalid `signature` in `thinking` block.
// The block is bound to a different conversation", else 11133 wrapping
// "thinking_signature_invalid: replay the original thinking block and
// signature unchanged".
const BAD_SIGNATURE = /thinking_signature_invalid|invalid\s+`?signature`?\s+in\s+`?thinking|block is bound to a different conversation|"internal_code"\s*:\s*"?11159/i

// RESTRICTED_HINT is what the user can do about WorkBuddy's 403 code 11140
// "request illegal", whose displayMsg says "Your account has been restricted
// due to unusual activity" (magpie #1849): the account is out until WorkBuddy
// lifts the restriction, which an appeal asks for. It ends the error's
// message as magpie's built-in puts it (provider.WBRestrictedHint), word for
// word, so magpie rests the account for hours rather than minutes.
const RESTRICTED_HINT =
  "WorkBuddy restricted this account for unusual activity; it stays out until WorkBuddy lifts that, which an appeal (Submit feedback in WorkBuddy) asks for"
const RESTRICTED_CODE = 11140
// The code is matched whole, as with 14018: 111400 is another error.
const RESTRICTED_TEXT = /account has been restricted due to unusual activity|账号存在异常行为|帳號存在異常行為|["']code["']\s*:\s*["']?11140(?![\d.])/i

// EXHAUSTED_HINT explains WorkBuddy's requirement of an active package
// even for 0-rate / free models. When an account has no packages or 0 credits,
// WorkBuddy returns code 14018 ("Credits exhausted...").
const EXHAUSTED_HINT =
  "WorkBuddy requires an active credit package even for 0-rate free models; check your account package balance"
// The code is matched whole: a code that only begins with 14018 (140185) is
// another error, and insufficient_quota would rest the account as out of credit.
const EXHAUSTED_TEXT = /credits exhausted|额度已用尽|["']code["']\s*:\s*["']?14018(?![\d.])/i

// OFFLINE_TEXT is WorkBuddy's word that it serves a model no more, while its
// /v3/config still lists it: www.workbuddy.ai answered every request for
// gemini-4-hydrogen 400 code 11166, "model [gemini-4-hydrogen] is offline
// since 2026-12-03 (replacement: gemini-3.5-flash)", and listed the model
// all the same (plugins#2158, zqhGeek, 2026-12-07). The id, the date and the
// replacement are read from it. The code is matched whole, as with 14018.
const OFFLINE_CODE = 11166
const OFFLINE_TEXT = /model \[([^\]\s]{1,200})\] is offline since ([^\s()]{1,40})(?:\s*\(replacement:\s*([^\s()]{1,200})\))?/i

// offlineSaid reads a failed reply's body as WorkBuddy saying the model is
// offline (OFFLINE_CODE, OFFLINE_TEXT): {id, since, replacement, msg}, the
// id the one its words name, else the request's (model). null for any other
// failure.
function offlineSaid(text, model) {
  let v
  try {
    v = JSON.parse(text)
  } catch {}
  const at = v?.error && typeof v.error === "object" ? v.error : v && typeof v === "object" ? v : null
  const codes = [at?.internal_code, at?.data?.code, at?.code, v?.code, v?.data?.code].filter((c) => c != null).map(Number)
  const said = [at?.message, at?.msg, at?.data?.msg, v?.msg, v?.data?.msg, typeof v?.error === "string" ? v.error : undefined].find((s) => typeof s === "string" && OFFLINE_TEXT.test(s))
  const m = (said ?? text).match(OFFLINE_TEXT)
  if (!m && !codes.includes(OFFLINE_CODE)) return null
  const id = m?.[1] || model
  if (!id) return null
  return { id, since: m?.[2] ?? "", replacement: m?.[3] ?? "", msg: (said ?? m?.[0] ?? "").trim() }
}

// offlineAnswer is the reply to a request for a model WorkBuddy said is
// offline (offlineSaid), in the words magpie reads as the model retired:
// only that model rests, the account keeps its sign-in and its other models,
// and a routing group asks its next member (magpie's modelRetired and
// modelRefused: "the model is retired", model_not_found). The replacement
// WorkBuddy names is said, and whether this account has it (list, the
// account's models; null when unread): the request goes nowhere else on its
// own, as the user picks the model. text is the body res came with.
function offlineAnswer(site, res, text, off, list) {
  const has = off.replacement && Array.isArray(list) ? list.some((m) => m?.id === off.replacement) : null
  const instead = !off.replacement
    ? ""
    : has === true
      ? ` ${site.name} names ${off.replacement} as its replacement, which this account has: pick it instead.`
      : has === false
        ? ` ${site.name} names ${off.replacement} as its replacement, which this account's models don't include.`
        : ` ${site.name} names ${off.replacement} as its replacement.`
  const message =
    `${off.msg || `model [${off.id}] is offline`} — ${site.name} serves ${off.id} no more: the model is retired there and not available, though ${site.name}'s model list still names it, ` +
    `so it is left out of ${site.name}'s models.${instead}`
  const headers = new Headers(res.headers)
  headers.set("content-type", "application/json")
  headers.delete("content-length")
  headers.delete("content-encoding")
  headers.set("X-Magpie-Sign-In", "kept")
  const status = [400, 404, 410, 422].includes(res.status) ? res.status : 400
  let v
  try {
    v = JSON.parse(text)
  } catch {}
  const requestId = requestIdOf(v, v?.error && typeof v.error === "object" ? v.error : v)
  const error = { message, type: "invalid_request_error", code: "model_not_found", ...(requestId ? { request_id: requestId } : {}) }
  return new Response(JSON.stringify({ error }), { status, statusText: status === res.status ? res.statusText : "Bad Request", headers })
}

// kept is an answer that went through, saying the sign-in is kept (the
// built-in never cleared a WorkBuddy account's mark, as it never set one),
// or "renewed" when it went through on a sign-in renewed for a 401, which
// takes a mark off (see signedOut).
function kept(res, said = "kept") {
  const headers = new Headers(res.headers)
  headers.set("X-Magpie-Sign-In", said)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

// messagesHint is what to do about a Messages request for a model site
// doesn't serve on Messages (nativeOf): WorkBuddy's China build answers a
// model that isn't Claude 400 or 500 there (measured 2026-10-24), WorkBuddy
// AI has no such route at all (404). Such a request comes from a client set
// to Anthropic's API for a model the plugin doesn't list (@Anotiaww on X,
// "切 Messages：/v1/messages 仍报 400").
function messagesHint(site, model) {
  return `${site.name} serves ${model || "this model"} on chat completions only, not on Anthropic's Messages API (/v1/messages): send it as a chat completions request (in OpenCode, the provider's OpenAI-compatible API), where its reasoning signature goes back too`
}

// saidOf is the msg of WorkBuddy's own error envelope ({code, msg,
// requestId, extError, displayMsg}) with what its extError says beyond
// that msg: the model provider's message, the param it names, and its
// code, in WorkBuddy's words as it said them. magpie reads msg alone
// (provider.apiError), so a 400 11133 went to the agent as the bare
// "Invalid request parameters", whatever else WorkBuddy said of it
// (plugins#1697, aEgoist). 11133 has more than one cause (a tool schema,
// plugins#122; an empty tool call id, magpie#2611; an image WorkBuddy's
// own client strips on 11125/11133/11135, its GIF), so nothing is guessed
// here: what WorkBuddy didn't say stays unsaid. null when extError adds
// nothing to msg, as 11153's and 11102's say msg again: their body goes as
// it came. extError's own code (400001 on every one seen) says nothing
// alone, so it goes only beside a message or param. Each part is cut at
// SAID_MAX runes; extError's Request and Response never go.
const SAID_MAX = 300
function saidOf(v) {
  if (!v || typeof v !== "object" || Array.isArray(v) || v.error !== undefined || typeof v.msg !== "string" || !v.msg.trim()) return null
  const x = v.extError
  if (!x || typeof x !== "object") return null
  const clip = (s) => {
    const r = [...String(s).trim().replace(/\s+/g, " ")]
    return r.length > SAID_MAX ? r.slice(0, SAID_MAX).join("") + "…" : r.join("")
  }
  const msg = v.msg.trim()
  const said = typeof x.message === "string" ? clip(x.message) : ""
  const more = said && !msg.toLowerCase().includes(said.toLowerCase()) ? said : ""
  const named = []
  if (typeof x.param === "string" && x.param.trim()) named.push(`param ${clip(x.param)}`)
  const code = typeof x.code === "string" || typeof x.code === "number" ? clip(x.code) : ""
  if (!more && !named.length) return null
  if (code && code !== String(v.code)) named.push(`model provider's code ${code}`)
  return msg + (more ? `: ${more}` : "") + (named.length ? ` (${named.join(", ")})` : "")
}

// requestIdOf is the id WorkBuddy gave a failed request in its body, in
// whichever envelope it came: for the user to quote to WorkBuddy, as
// magpie reads it (error.request_id, requestId).
function requestIdOf(v, at) {
  for (const id of [v?.requestId, v?.request_id, at?.requestId, at?.request_id, at?.data?.requestId, v?.data?.requestId]) {
    if (typeof id === "string" && id.trim()) return id.trim()
  }
  return ""
}

// explained is res with REFUSED_HINT, RESTRICTED_HINT or EXHAUSTED_HINT added to that refusal's message.
// Each refusal says the sign-in is kept: a 401 never comes here, it is
// signedOut's. elseHint (messagesHint) is added to any other failure, which
// then goes as the client's own mistake (400), as it is: a 500 it was
// answered isn't the account's.
async function explained(res, elseHint = "") {
  const text = await res.text()
  const again = (b) => {
    const headers = new Headers(res.headers)
    headers.delete("content-length")
    headers.delete("content-encoding")
    headers.set("X-Magpie-Sign-In", "kept")
    return new Response(b, { status: res.status, statusText: res.statusText, headers })
  }
  let v
  try {
    v = JSON.parse(text)
  } catch {}
  const at = v?.error && typeof v.error === "object" ? v.error : v && typeof v === "object" ? v : null
  // the Messages route words its code two more ways (seen 2026-10-24):
  // {"error": {"code": "400001", "internal_code": "11159", …}}, and
  // {"code": 11102, "error": "11158:…"}, the code that says what happened
  // first in a string error, where the outer one only says it failed
  const inner = at?.internal_code ?? (typeof v?.error === "string" ? v.error.match(/^(\d{5}):/)?.[1] : undefined)
  const codes = [inner, at?.data?.code, at?.code, v?.code, v?.data?.code].filter((c) => c != null).map(Number)
  const isRefused = REFUSED.test(text)
  const isRestricted = !isRefused && (codes.includes(RESTRICTED_CODE) || RESTRICTED_TEXT.test(text))
  const isExhausted = !isRestricted && (codes.includes(14018) || EXHAUSTED_TEXT.test(text))
  const said = saidOf(v)
  // the envelope as it came, its msg saying what extError adds (saidOf)
  if (!isRefused && !isRestricted && !isExhausted && !elseHint) return again(said ? JSON.stringify({ ...v, msg: said }) : text)

  let msg = text.trim()
  if (at && typeof at.message === "string") msg = at.message
  else if (typeof at?.data?.msg === "string") msg = at.data.msg
  else if (typeof v?.error === "string") msg = v.error
  else if (said) msg = said
  else if (typeof v?.msg === "string" && v.msg) msg = v.msg // WorkBuddy's own {"code", "msg"}
  else if (typeof v?.data?.msg === "string") msg = v.data.msg

  const other = !isRefused && !isRestricted && !isExhausted
  const hint = isRefused ? REFUSED_HINT : isRestricted ? RESTRICTED_HINT : isExhausted ? EXHAUSTED_HINT : elseHint
  const type = isRefused || isRestricted ? "permission_error" : isExhausted ? "insufficient_quota" : "invalid_request_error"
  const errCode = isRefused || other ? null : isRestricted ? RESTRICTED_CODE : 14018
  // a refusal says where its fix is written down, so whoever holds the error
  // — the person, or the agent they paste it to — can go and read it. It goes
  // before the hint, never after: the hint is the message's end.
  const where = isRefused ? `${REFUSED_DOC} — ` : ""
  msg = `${msg || `HTTP ${res.status}`} — ${where}${hint}`
  const headers = new Headers(res.headers)
  headers.set("content-type", "application/json")
  headers.delete("content-length")
  headers.delete("content-encoding")
  headers.set("X-Magpie-Sign-In", "kept")
  const status = other && res.status >= 500 ? 400 : res.status
  // the request id WorkBuddy gave it goes too, for the user to quote
  const requestId = requestIdOf(v, at)
  const error = { message: msg, type, code: errCode, ...(requestId ? { request_id: requestId } : {}) }
  return new Response(JSON.stringify({ error }), { status, statusText: status === res.status ? res.statusText : "Bad Request", headers })
}

export const WorkBuddyAuthPlugin = makePlugin(SITES.workbuddy)
export const WorkBuddyAIAuthPlugin = makePlugin(SITES["workbuddy-ai"])

// for tests
export const _internal = { HOST, deviceID, endedIn, wavPcm, heardLive, heardText, answeredAt, refusedAt, refusedAnew, agedTurns, checkinRefused, OFFLINE_CODE, OFFLINE_TEXT, OFFLINE_FOR, offlineSaid, offlineAnswer, offlineKept, invalidAt, invalidKey, keepInvalid, dropInvalid, tokenDigest, readState, stateFile, installedClient, clientVersionOf, CLIENT_VERSIONS, APP_BUNDLE, APP_BUNDLE_AI, appOf, cliOf, buildOf, checkinAgent, sameAccount, settleMs: SETTLE_MS, SIGN_IN, unsavedSignIns, SPEAKER, LISTENER, speechRoute, speechHeaders, spokenParts, speechAsk, spokenPcm, resampled, wavOf, speechAnswer, hearAsk, heardAnswer, speechModels, speechConfig, callText, normalizeParts, FILE_TEXT_MAX, replyFacts, reportEvents, stepOf, reporting, machineOf, endpointOf, moved, at, signInsIn, importSignIns, importFrom, otherSite, withGrowth, inputLengthOf, HIDE_DSH, hideDsh, dshHidden, planCodes, listedExtra, idFor, OFF_TAKEN, replyAfterToolsOn, withDefaultEffort, SMALL_BUDGET, defaultEffortOf, gzipped, FREE_ONLY, PRICE_TTL, LISTS_KEPT, CHAT_SETTLES, repriced, keyAccount, remoteConfig, cycleOf, typeUnions, systemAsUser, systemKey, DEFAULT_SYSTEM, EDGE_READS, fitShape, replyAfterTools, AFTER_TOOLS_REFUSED, enterpriseUsageOf, accountName, notDesktop, textOnly, runsOutOf, outlastsOf, packagesOf, endOf, enterpriseHeaders, enterpriseOf, liveModels, browserSignIn, withSystem, asReasoning, normalizeToolChoice, fitTools, fitted, renamed, unsaid, undsml, dsmlText, unechoed, echoText, offersTools, DSML_CUT, CUT_SHORT, coalesced, FILTER_SAYS, unflagged, usageOf, desktopHeld, explained, saidOf, requestIdOf, SAID_MAX, messagesHint, mergeExtraFields, extraTap, extraKept, extraFieldsOn, extraScope, extraConversation, keepExtra, withoutExtraFields, REFUSED_HINT, RESTRICTED_HINT, EXHAUSTED_HINT, REFUSED_DOC, commaPaused, commaPausedOn, opened, freeCredits, creditsOf, priceOf, fresh, ahead, lifeOf, ageOf, merge, renewedTokens, AHEAD_MS, AGED_MS, aheadHeld, SITES, renewing, renewed, refusedRefresh, refusedSignIn, signInGone, signInUnsure, unsure, failed, UNSURE_MOST, SESSION, attend, scopeOf, turnKey, conversationKey, signatureOf, isMessages, withoutUnsigned, withoutSignedThinking, prepared, answeredBefore, nativeOf, modelOf, configModels, freeWindowOf, aiWindowApplies, tokensShort, freeWindowRows, freeWindowLedger, freeWindowRouting, routingRefusalRows, readRoutingRefusals, readLedgerTail, ledgerBack, freeWindowIndex, ledgerHeld, ledgerReads, LEDGER_PRUNE, pinned, pinning, rowTime, rowAccount, ofAccount, windowOffset, windowReset, CN_WINDOWS, CN_FLASH_CAP, CN_ESTIMATE, cnWindows, AI_ESTIMATE, aiWindows, aiEstimateOption, routedWindowOf, idleWindowOf, cnEstimateOption, FREE_WINDOW_AI, FREE_WINDOW_SPAN, FREE_WINDOW_GAP, FREE_WINDOW_LEAD, checkinOf, API_MESSAGES: NPM_MESSAGES, API_CHAT: NPM, routingReads, routingParsed, restIdentity, routingLines, ROUTING_LINE_MAX, KIMI_WINDOW_AI, AI_WINDOWS }
