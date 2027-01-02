// The Doubao adapter: what the generic driver (cdp.mjs) does in 豆包工作
// (DoubaoWork, com.work.pc.doubao) or 豆包 (Doubao, com.bot.pc.doubao) to
// run one request as one new 工作任务 and read its reply. Both are the same
// Chromium 147 fork serving the same chat page under their own scheme
// (doubaowork://doubaowork-chat/chat, doubao://doubao-chat/chat), with the
// same 新工作任务 button, mode and model menus.
//
// The reply is read from the React props of the reply's node, the message
// object Doubao itself renders from: its text blocks are the raw markdown
// (the page's text loses code fences), a text block under a thinking block
// is the reasoning, ext.is_finish says it is done, and
// ext.context_window_usage counts the prompt's tokens.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { App, Page, sleep } from "./cdp.mjs"

// isChat says whether a page is either app's chat page. The page reports
// itself as chrome://doubao(work)-chat/chat from inside.
export const isChat = (url) => /^(doubao|doubaowork|chrome):\/\/(doubao|doubaowork)-chat\/chat/.test(String(url))

// The models Doubao offers come from the list its own page asks for
// (brief_list, see LIST and listOf) and change as Doubao adds models. These
// are the ones it listed when the plugin was written; they are only the
// fallback for when nothing could be read. The real list is read by
// Doubao#discover and kept in models.json under DOUBAO_WORK_HOME.
export const MODELS = {
  auto: { label: "自动", name: "自动" },
  "doubao-2.1-lite": { label: "豆包 2.1 Lite", name: "豆包 2.1 Lite" },
  "doubao-2.1-pro": { label: "豆包 2.1 Pro", name: "豆包 2.1 Pro" },
}

// EFFORTS are the names Doubao gives its 推理强度 levels, lowest first, and
// the OpenAI reasoning_effort each one is offered as.
export const EFFORTS = [
  ["低", "low"],
  ["中", "medium"],
  ["高", "high"],
  ["极高", "xhigh"],
  ["最高", "max"],
]

// ALIASES are the names other builds of Doubao give a level it already had:
// the 147 build of 豆包工作 renamed them 较快 / 均衡 / 深度 (#2618).
export const ALIASES = { "较快": "低", "均衡": "中", "深度": "高" }

// levelOf is the name of the level a build of Doubao means: its own name for
// a level it knows, "" for a name that is none.
export function levelOf(name) {
  const n = String(name ?? "").trim()
  if (EFFORTS.some(([x]) => x === n)) return n
  return ALIASES[n] ?? ""
}

// namesOf are the names a level goes by: its own, and the ones other builds
// use for it.
export function namesOf(name) {
  const l = levelOf(name)
  if (!l) return []
  return [l, ...Object.keys(ALIASES).filter((a) => ALIASES[a] === l)]
}

// effortOf is the OpenAI reasoning_effort of a level, by any of its names.
export function effortOf(name) {
  const l = levelOf(name)
  return EFFORTS.find(([x]) => x === l)?.[1] ?? ""
}

// effortFor turns a client's reasoning_effort into one of a model's
// 推理强度 names: the same level when the model has it, else the nearest,
// the higher one on a tie. none and minimal ask for the lowest. "" when the
// client asked for nothing (or the model has no levels): the model's own
// default stays.
export function effortFor(asked, efforts) {
  const list = (efforts ?? []).map((e) => levelOf(e)).filter(Boolean)
  const want = String(asked ?? "").trim().toLowerCase()
  if (!want || !list.length) return ""
  const rank = (name) => EFFORTS.findIndex(([n]) => n === name)
  let i = EFFORTS.findIndex(([n, o]) => o === want || n === want)
  if (want === "none" || want === "minimal") i = 0
  if (i < 0) return ""
  let best = list[0]
  for (const e of list) {
    const d = Math.abs(rank(e) - i), b = Math.abs(rank(best) - i)
    if (d < b || (d === b && rank(e) > rank(best))) best = e
  }
  return best
}

// idFor turns the first line of a menu row into the model id a client
// writes as doubao-work/<id>: "DeepSeek V4.1 Flash" -> "deepseek-v4.1-flash",
// "豆包 2.1 Lite" -> "doubao-2.1-lite", "自动" -> "auto". A label with no
// Latin letters or digits gets a stable hash instead.
export function idFor(label) {
  const text = String(label ?? "").trim()
  if (!text || text === "自动") return "auto"
  let id = text
    .replace(/豆包/g, "doubao ")
    .replace(/高速/g, " fast ")
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!id) {
    let h = 0
    for (const ch of text) h = (h * 31 + ch.codePointAt(0)) >>> 0
    id = "model-" + h.toString(36)
  } else if (!/^[a-z]/.test(id)) {
    id = "model-" + id
  }
  return id
}

// rateOf reads the multiple a menu row says it costs from the lines under
// the model's name ("2x 额度", "×0.5", "消耗 1.5 倍"); 0 when it says none.
// Version numbers and context sizes ("V4.1", "256K") are not multiples.
export function rateOf(lines) {
  for (const line of lines ?? []) {
    const t = String(line ?? "")
    const m = t.match(/(?:^|[^\w.])[x×]\s*(\d+(?:\.\d+)?)(?![\w.])/i) || t.match(/(\d+(?:\.\d+)?)\s*(?:[x×]|倍)(?![a-z])/i)
    const n = m ? Number(m[1]) : 0
    if (n > 0) return n
  }
  return 0
}

// tableFrom builds the model table from the rows read off Doubao's list
// (listOf) or its menu: { id: {label, name, key?, efforts?, effort?, rate?} }.
// key is Doubao's own id for the model (model_item_key), efforts its
// 推理强度 names and effort the one it picks by default. Nothing read means
// the fallback stays.
export function tableFrom(rows) {
  const out = {}
  for (const r of rows ?? []) {
    const label = String(r?.label ?? "").trim()
    if (!label) continue
    let id = idFor(label)
    if (out[id]?.label === label) continue
    // two rows whose names differ only in what idFor can't spell (a
    // Chinese suffix) must not become one model
    for (let n = 2; out[id]; n++) id = idFor(label) + "-" + n
    out[id] = { label, name: label }
    if (r.key) out[id].key = String(r.key)
    if (Array.isArray(r.efforts) && r.efforts.length) out[id].efforts = r.efforts.map(String)
    if (r.effort) out[id].effort = String(r.effort)
    const rate = Number(r?.rate) || rateOf(r?.lines)
    if (Number.isFinite(rate) && rate > 0) out[id].rate = rate
  }
  if (!Object.keys(out).length) return { ...MODELS }
  if (out.auto && !out.auto.key) out.auto = { ...MODELS.auto, ...out.auto, label: MODELS.auto.label }
  return out
}

// lookup finds a model in the table by the id the plugin gives it, by
// Doubao's own id for it (model_item_key, "person-deepseek-v4-1-flash-261017")
// or by its name as the menu shows it ("DeepSeek V4.1 Flash").
export function lookup(table, model) {
  const want = String(model ?? "")
  if (table?.[want]) return table[want]
  for (const m of Object.values(table ?? {})) if (m?.key === want || m?.label === want) return m
  return null
}

// listOf turns LIST's reply into rows for tableFrom: the models of
// 工作任务 (mode 3, the agent mode, the one for "office" conversations),
// in the order Doubao lists them, each with its 推理强度 names. A mode
// without its own list takes the shared list's models it supports. null
// when the reply has no such list.
export function listOf(read) {
  const conf = read?.conf
  if (!conf || typeof conf !== "object") return null
  const modes = conf.mode_list?.item_list ?? []
  const mode =
    modes.find((m) => String(m?.mode_id) === "3") ??
    modes.find((m) => Number(m?.agent_mode) === 1) ??
    modes.find((m) => (m?.conversation_mode_list ?? []).includes("office") && String(m?.default_conversation_mode ?? "office") === "office")
  let items = mode?.model_list?.item_list
  if (!Array.isArray(items) || !items.length) {
    const all = conf.model_list?.item_list ?? []
    const keys = new Set((mode?.support_models ?? []).map((m) => String(m?.model_item_key)))
    // no modes at all: the shared list is the only one; modes without a
    // work task (another app's list) give none
    items = keys.size ? all.filter((i) => keys.has(String(i?.model_item_key))) : mode || modes.length ? [] : all
  }
  const rows = []
  for (const i of items ?? []) {
    const label = String(i?.name ?? "").trim()
    if (!label) continue
    const opts = i.reasoning_effort_config?.option_list ?? []
    const efforts = opts.map((o) => String(o?.name ?? "").trim()).filter(Boolean)
    const def = opts.find((o) => o?.level === i.reasoning_effort_config?.default_level)
    // the 倍率 is a tag beside the model in the menu ("0.65x", "限时优惠
    // 0.01x", and "小额免费" for one that costs none), and the list carries the
    // same tags: rateOf reads a rate out of them, so no menu has to be opened
    const tags = (i.tag_list ?? []).map((t) => String(t?.text ?? "").trim()).filter(Boolean)
    rows.push({ label, key: String(i.model_item_key ?? ""), efforts, effort: def ? String(def.name).trim() : "", upgrade: !!i.subscribe_config?.need_upgrade, ...(tags.length ? { lines: tags } : {}) })
  }
  return rows.length ? rows : null
}

// localAppData is %LOCALAPPDATA%, where Doubao's Windows installer puts
// the app for the user who installs it.
const localAppData = (home) => process.env.LOCALAPPDATA || path.win32.join(home, "AppData", "Local")

// APPS are the desktop apps the plugin drives, 豆包工作 first: it is the
// app this plugin is named for. 豆包 has the same 工作任务 and was the only
// one the plugin knew until 0.1.5 (#917). On Windows the exe is the one
// under app\: Application\<name>.exe beside it is a launcher. Neither has
// a Linux build (their download pages offer macOS and Windows).
//   sub  the folder under dataDir() for this app's profile, port and model
//        list; 豆包's stays at the top, where 0.1.0 to 0.1.4 kept it
export const APPS = [
  { name: "豆包工作", bundle: "com.work.pc.doubao", mac: "DoubaoWork.app/Contents/MacOS/DoubaoWork", win: ["DoubaoWork", "Application", "app", "DoubaoWork.exe"], sub: "doubaowork", download: "https://www.doubao.com/work" },
  { name: "豆包", bundle: "com.bot.pc.doubao", mac: "Doubao.app/Contents/MacOS/Doubao", win: ["Doubao", "Application", "app", "Doubao.exe"], sub: "", download: "https://www.doubao.com/download/desktop" },
]

// places lists where an app can be installed: /Applications, then
// ~/Applications on macOS; %LOCALAPPDATA% on Windows.
export function places(app, platform = process.platform, home = os.homedir()) {
  if (platform === "darwin") return [path.posix.join("/Applications", app.mac), path.posix.join(home, "Applications", app.mac)]
  if (platform === "win32") return [path.win32.join(localAppData(home), ...app.win)]
  return []
}

// Where the app is installed when it is not in the usual place. The system
// knows: Windows keeps an uninstall entry (InstallLocation, DisplayIcon,
// UninstallString), an App Paths entry and the path of a running copy;
// macOS's Spotlight knows every bundle by its identifier, and a running
// copy has its path in ps. Each finder returns paths (files or folders) the
// install may be under; installedAt turns them into the app's binary.
const WIN_PROBE = String.raw`
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$o = @()
foreach ($r in 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*') {
  Get-ItemProperty $r -ErrorAction SilentlyContinue | Where-Object { ($_.PSChildName + $_.DisplayIcon + $_.UninstallString + $_.InstallLocation) -match 'Doubao' } | ForEach-Object { $o += $_.InstallLocation, $_.DisplayIcon, $_.UninstallString }
}
foreach ($r in 'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\') {
  foreach ($e in 'DoubaoWork.exe', 'Doubao.exe') { $k = Get-ItemProperty ($r + $e) -ErrorAction SilentlyContinue; if ($k) { $o += $k.'(default)', $k.Path } }
}
Get-CimInstance Win32_Process -Filter "Name='DoubaoWork.exe' or Name='Doubao.exe'" -ErrorAction SilentlyContinue | ForEach-Object { $o += $_.ExecutablePath }
ConvertTo-Json -Compress -InputObject @($o | Where-Object { $_ })
`

// hintsWin lists the paths Windows has for 豆包工作 and 豆包.
export function hintsWin(run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", timeout: 15000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] })) {
  try {
    const out = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WIN_PROBE])
    const list = JSON.parse(out.trim() || "[]")
    return (Array.isArray(list) ? list : [list]).filter((x) => typeof x === "string" && x.trim())
  } catch {
    return []
  }
}

// hintsMac lists the app bundles Spotlight knows by identifier, then the
// paths of running copies.
export function hintsMac(run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] })) {
  const out = []
  for (const app of APPS) {
    try {
      out.push(...run("/usr/bin/mdfind", [`kMDItemCFBundleIdentifier == '${app.bundle}'`]).split("\n"))
    } catch {}
  }
  try {
    for (const l of run("/bin/ps", ["-axo", "comm="]).split("\n")) if (/\.app\/Contents\/MacOS\/Doubao(Work)?$/.test(l.trim())) out.push(l.trim())
  } catch {}
  // Spotlight may be off or not indexing that disk: look one folder down
  // in the places apps are put as well
  const roots = ["/Applications", path.join(os.homedir(), "Applications")]
  try { for (const v of fs.readdirSync("/Volumes")) roots.push(path.join("/Volumes", v), path.join("/Volumes", v, "Applications")) } catch {}
  for (const r of roots.slice()) {
    try { for (const e of fs.readdirSync(r, { withFileTypes: true })) if (e.isDirectory() && !e.name.endsWith(".app")) roots.push(path.join(r, e.name)) } catch {}
  }
  for (const r of roots) for (const app of APPS) out.push(path.join(r, app.mac.split("/")[0]))
  return out.map((l) => l.trim()).filter(Boolean)
}

let hinted
const systemHints = (platform) => {
  if (platform !== "win32" && platform !== "darwin") return []
  return (hinted ??= {})[platform] ??= platform === "win32" ? hintsWin() : hintsMac()
}

// installedAt turns hint paths into the binaries app could have there.
// A hint may be the exe, a folder, or a command ("\"D:\\x\\uninstall.exe\" /S",
// "D:\\x\\icon.ico,0"): the quotes and the icon index are taken off, and the
// folder it names and the three above it are tried, each as <dir>\app\<exe>
// and <dir>\<exe>. On macOS a hint is a .app folder or a binary inside one.
export function installedAt(app, hints, platform = process.platform) {
  const out = []
  const add = (p) => { if (p && !out.includes(p)) out.push(p) }
  if (platform === "darwin") {
    const suffix = "/" + app.mac
    for (const h of hints) {
      const i = h.indexOf(".app")
      if (i < 0) continue
      const bundle = h.slice(0, i + 4)
      if (bundle.endsWith("/" + app.mac.split("/")[0])) add(bundle + "/" + app.mac.split("/").slice(1).join("/"))
    }
    return out
  }
  if (platform !== "win32") return out
  const W = path.win32
  const exe = app.win[app.win.length - 1]
  for (const h of hints) {
    let p = String(h).trim()
    const q = p.match(/^"([^"]+)"/)
    p = q ? q[1] : p.replace(/\s+\/[A-Za-z].*$/, "").replace(/,-?\d+$/, "")
    p = p.replace(/[\\/]+$/, "")
    if (!/^[A-Za-z]:\\|^\\\\/.test(p)) continue
    if (W.basename(p).toLowerCase() === exe.toLowerCase()) add(p)
    let d = /\.[A-Za-z0-9]{1,5}$/.test(W.basename(p)) ? W.dirname(p) : p
    for (let n = 0; n < 4; n++) {
      add(W.join(d, "app", exe))
      add(W.join(d, "Application", "app", exe))
      add(W.join(d, exe))
      const up = W.dirname(d)
      if (up === d) break
      d = up
    }
  }
  return out
}

// choose picks the app to drive: { app, binary, dataDir }. DOUBAO_WORK_APP
// names the binary outright. A user already signed in to 豆包 through this
// plugin (its profile exists) stays on 豆包 while it is installed, so an
// update never signs them out. Otherwise the first app installed, 豆包工作
// first; with neither, 豆包工作's own place, so the error names it. An app
// is looked for in its usual place first, then where the system says it was
// installed (find returns those hints; it runs once, and only when a usual
// place has nothing). On Linux the binary is "".
export function choose(platform = process.platform, home = os.homedir(), exists = fs.existsSync, find = exists === fs.existsSync ? systemHints : () => []) {
  const P = platform === "win32" ? path.win32 : path.posix
  const base = dataDir(platform, home)
  const out = (app, bin) => ({ app, binary: bin, dataDir: app.sub ? P.join(base, app.sub) : base })
  const [work, doubao] = APPS
  if (process.env.DOUBAO_WORK_APP) {
    const bin = process.env.DOUBAO_WORK_APP
    return out(/doubaowork/i.test(bin) ? work : doubao, bin)
  }
  let hints
  const found = (app) => {
    const usual = places(app, platform, home).find((p) => exists(p))
    if (usual) return usual
    hints ??= find(platform) ?? []
    return installedAt(app, hints, platform).find((p) => exists(p))
  }
  const old = exists(P.join(base, "profile")) ? found(doubao) : ""
  if (old) return out(doubao, old)
  for (const app of APPS) {
    const bin = found(app)
    if (bin) return out(app, bin)
  }
  return out(work, places(work, platform, home)[0] ?? "")
}

// binary is the executable choose picks.
export function binary(platform = process.platform, home = os.homedir(), exists = fs.existsSync, find) {
  return choose(platform, home, exists, find).binary
}

export function dataDir(platform = process.platform, home = os.homedir()) {
  if (process.env.DOUBAO_WORK_HOME) return process.env.DOUBAO_WORK_HOME
  if (platform === "darwin") return path.posix.join(home, "Library", "Application Support", "magpie-doubao-work")
  if (platform === "win32") return path.win32.join(localAppData(home), "magpie-doubao-work")
  return path.join(process.env.XDG_DATA_HOME || path.join(home, ".local", "share"), "magpie-doubao-work")
}

export const owns = (list) => list.some((t) => isChat(t.url))

// NOT_QUERY_CODE is Doubao's answer to an /alice/ call that carries none of
// the app's own query (see commonQuery). It is the app's "系统错误", not a
// statement about the account.
const NOT_QUERY_CODE = 710010702

// Page-side helpers, run through Runtime.evaluate. They read the page and
// press its controls the way a pointer does (Radix menus open on
// pointerdown, not on click()).
const LIB = String.raw`
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const press = (el) => { for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); };
// dismiss closes a menu left open: a pointerdown outside it, as Radix
// takes one. A menu can stay open after its item is pressed (its closing
// animation waits for a frame a window in the background doesn't draw),
// and an open menu keeps the focus, so Enter would not send.
const dismiss = async () => {
  if (!$$("[role=menu]").some((m) => $$("[role=menuitem]", m).length)) return;
  const at = $(".ProseMirror") || document.body;
  for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup"]) at.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, view: window, pointerType: "mouse" }));
  await wait(200);
};
// devices are the device mentions in the editor: the 147 build of 豆包工作
// keeps the mode there (an inputEngineMention node with a device's label)
// instead of on a button (#2618).
const devices = () => {
  const out = [];
  const ed = $(".ProseMirror") && $(".ProseMirror").editor;
  if (!ed || typeof ed.getJSON !== "function") return out;
  let doc = null;
  try { doc = ed.getJSON(); } catch { return out; }
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    if (n.type === "inputEngineMention") {
      const a = n.attrs || {};
      const id = String(a.id || "");
      if (a.mentionType === "device" || id.startsWith("environment://device")) out.push(n);
      return;
    }
    for (const c of n.content || []) walk(c);
  };
  walk(doc);
  return out;
};
// device is the label of the device the editor mentions, "" when it mentions
// none.
const device = () => String((devices()[0] || {}).attrs?.label ?? "").trim();
const message = (el) => {
  if (!el) return null;
  const k = Object.keys(el).find((k) => k.startsWith("__reactFiber"));
  let f = k && el[k];
  for (let d = 0; f && d < 40; d++, f = f.return) { const m = f.memoizedProps && f.memoizedProps.message; if (m && m.message_id !== undefined && m.content_blocks_v2) return m; }
  return null;
};
// commonQueryOwn is the query an /alice/ call of the app's own carried: the
// app puts the same set on every /alice/, /samantha/ and /biz/ request it
// makes, and it is the only place some of those values exist — the page keeps
// no runtime_version anywhere (its localStorage, its <meta>s, its globals),
// and Doubao answers the account's own campaign only to a request that has it.
// "" when the page has made no such call yet, as a window that has only just
// opened has not.
const commonQueryOwn = () => {
  const names = performance.getEntriesByType("resource").map((e) => e.name).filter((u) => u.startsWith("https://www.doubao.com/") && u.includes("?"));
  // A request is the app's own when it carries runtime_version: that is the
  // one value the page cannot build (see commonQuery below), so the plugin's
  // own calls never pass for the app's — and they do carry device_id and aid,
  // because the built query has them. Reading device_id and aid alone did let
  // them pass, and then every later read copied the plugin's own query: the
  // campaign answers that one with its reduced task list, which has no
  // daily_signin, so a check-in said "inactive" for an account Doubao does
  // offer one to.
  const own = (u) => /[?&]device_id=/.test(u) && /[?&]aid=/.test(u) && /[?&]runtime_version=/.test(u);
  const found = names.filter((u) => u.includes("/alice/") && own(u)).pop() || names.filter(own).pop();
  if (!found) return "";
  const q = new URL(found).searchParams;
  q.delete("msToken"); q.delete("a_bogus");
  return String(q);
};
// commonQuery is what ALICE and LIST send. The app's own query when the page
// has made a call; otherwise only what the page really has about this
// install — its device (client_device_info: device_id, aid, pc_version,
// chromium_version), its build channel (client_brand_info) and the country it
// signed in from (flow_user_country). Nothing is made up to fill the gaps:
// version_code, runtime_version, fp, web_id and web_tab_id are not on the page
// and are left out, so Doubao answers a request built here as it does a client
// it can't place — an /alice/ call with no query at all is answered
// ${NOT_QUERY_CODE} 系统错误 instead.
const commonQuery = () => {
  const own = commonQueryOwn();
  if (own) return own;
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || "{}") } catch (e) { return {} } };
  const info = read("client_device_info"), brand = read("client_brand_info");
  const device = String(info.deviceId || info.deviceIdCustom || "");
  const aid = String(info.appId || ""), version = String(info.appVersion || "");
  const country = String(localStorage.getItem("flow_user_country") || "");
  const q = {
    language: "zh", device_platform: "web", doubao_device_platform: "desktop",
    aid, real_aid: aid, pkg_type: "release_version", device_id: device,
    pc_version: version, doubao_pc_version: version, tea_uuid: device,
    samantha_web: "1", web_platform: "desktop", "use-olympus-account": "1",
    runtime: "web", client_platform: "pc_client",
    chromium_version: String(info.chromiumVersion || ""),
    os: String(info.osName || ""), channel: String(brand.buildChannel || ""),
    region: country, sys_region: country,
  };
  return String(new URLSearchParams(Object.entries(q).filter(([, v]) => v !== "")));
};
`

const js = (body) => `(async () => { ${LIB}\n${body} })()`

export const STATE = js(`
  const sb = $("[data-testid=sidebar_bottom]");
  const login = sb ? $$("button, [role=button]", sb).some((b) => b.innerText.trim() === "登录") : false;
  const out = location.href.includes("from_logout");
  return { url: location.href, signedIn: !!sb && !login && !out, out: login || out, name: sb ? sb.innerText.split("\\n")[0].trim() : "",
    input: !!($(".ProseMirror") && $(".ProseMirror").editor), sends: $$("[data-testid=send_message]").length };
`)

export const NEW_TASK = js(`
  const b = $("[data-testid=create_office_task_button] [role=button]") || $("[data-testid=create_office_task_button]");
  if (!b) return "no new-task button";
  b.click();
  for (let i = 0; i < 50; i++) {
    await wait(100);
    if (!$$("[data-testid=send_message]").length && $(".ProseMirror") && $(".ProseMirror").editor && /\\/chat\\/?$/.test(location.pathname + "")) return "";
    if (!$$("[data-testid=send_message]").length && $(".ProseMirror") && $(".ProseMirror").editor && !/\\/chat\\/\\d/.test(location.href)) return "";
  }
  return "the new task did not open";
`)

// Work tasks start on 本地电脑, which lets Doubao's agent read and run
// things on this computer. A request is the client's, so it goes on 云电脑.
// 云电脑 alone is not enough: a task there has been seen going back to the
// computer the app runs on ("已切回 Mac 环境") and editing the project in
// it. READ watches for that, and ask stops the task (see ACTS).
//
// The mode button's label is read only once it has settled (the same on
// three reads in a row, 100ms apart): a task that has just opened can show
// the last task's label, or 本地电脑, for a moment (#1908). The button is
// looked up again on every read, as the page can replace it. Its menu gets
// five seconds to open, with a second press after each second it hasn't,
// since a press on a button being replaced is lost ("no 云电脑 in the mode
// menu", #1908).
export const CLOUD = js(`
  // Doubao 2.40 renamed the mode button (本地运行 / 云端运行, no testid, in
  // the input's config-action-toolbar) and its menu items (在云端运行 /
  // 在本地电脑运行). It opens on click(), where the old one opened on
  // pointerdown; the old testid and words are still read when they are there.
  const MODE = /^(本地运行|云端运行|本地电脑|云电脑)$/;
  const modeBtn = () => $("[data-testid=chat_input_action_mode]") || $$("[data-testid=config-action-toolbar] button[aria-haspopup=menu]").find((b) => MODE.test((b.innerText || "").trim()) || MODE.test((b.getAttribute("aria-label") || "").trim()));
  const label = () => { const b = modeBtn(); return b && b.isConnected !== false ? ((b.innerText || "").trim() || (b.getAttribute("aria-label") || "").trim()) : null; };
  const cloud = (t) => t === "云电脑" || t === "云端运行";
  const settled = async (want) => {
    let last, same = 0;
    for (let i = 0; i < 30; i++) {
      const now = label();
      same = now === last ? same + 1 : 0;
      last = now;
      if (same >= 2 && now !== null && (!want || (want === "cloud" ? cloud(now) : now === want))) return now;
      await wait(100);
    }
    return last;
  };
  // The 147 build of 豆包工作 has no mode button: the device a task runs on
  // is a mention in the editor (#2618). A request goes on only once that
  // names the cloud, read the same three times as the button is. This
  // computer, another device or none at all is said before anything is
  // typed: a task sent there could act here before READ sees where it runs.
  // The button is looked for as well meanwhile, as the page replaces it
  // while it renders (#1908).
  for (let i = 0, same = 0; i < 30 && !modeBtn(); i++) {
    same = cloud(device()) ? same + 1 : 0;
    if (same >= 3) return "";
    await wait(100);
  }
  if (!modeBtn()) return device() ? "the editor's device is " + device() + ", not 云电脑" : "no mode button";
  const now = await settled();
  if (now === null) return "no mode button";
  if (cloud(now)) return "";
  const find = () => $$("[role=menuitem]").find((e) => /云电脑|云端运行/.test(e.innerText));
  let it;
  for (let i = 0; i < 50 && !it; i++) {
    const b = modeBtn();
    if (i % 10 === 0 && b && !$$("[role=menuitem]").length) { if ($("[data-testid=chat_input_action_mode]")) press(b); else b.click(); }
    await wait(100);
    it = find();
  }
  if (!it) return "no 云电脑 in the mode menu";
  press(it);
  const after = await settled("cloud");
  return after !== null && cloud(after) ? "" : "the mode stayed " + (after ?? "");
`)

// Pointer input at the DevTools level (Input.dispatchMouseEvent). Doubao
// 2.40's model menu opens only on trusted pointer input, and opens a model's
// card (推理强度, 上下文窗口) when its row is hovered; page-side dispatchEvent
// can do neither. A real click works on older builds as well.
const pointerClick = async (page, x, y) => {
  await page.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
  await sleep(100)
  await page.call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 })
  await sleep(60)
  await page.call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 })
  await sleep(80)
}
const pointerHover = async (page, x, y) => {
  await page.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
  await sleep(250)
  await page.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + 2, y: y + 1 })
  await sleep(250)
  await page.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: x - 1, y })
  await sleep(500)
}
const escapeMenus = async (page) => {
  await page.key("Escape", { keyCode: 27 })
  await sleep(120)
  await page.key("Escape", { keyCode: 27 })
  await sleep(200)
}
// MAIN_MENU is the widest visible [role=menu] that has rows: the model list
// sits at the top level; a model's submenu (推理强度, 上下文窗口) is narrower.
const MAIN_MENU = '(() => { const ms = $$("[role=menu]").filter((m) => { const r = m.getBoundingClientRect(); return r.width > 0 && r.height > 0 && $$("[role=menuitem]", m).length; }); return ms.reduce((a, b) => (!a || b.getBoundingClientRect().width > a.getBoundingClientRect().width ? b : a), null); })()'
const EFFORT_ROW = '(() => { const ms = $$("[role=menu]").filter((m) => { const r = m.getBoundingClientRect(); return r.width > 0 && r.height > 0 && $$("[role=menuitem]", m).length; }); for (const m of ms) { const it = $$("[role=menuitem]", m).find((e) => e.innerText.includes("推理强度")); if (it) return it; } return null; })()'
// levelExpr is the row that sets one of names. Doubao 2.43.6 has rows of the
// same names at the top of the model menu (较快 0.01x, 均衡, 深度) that only
// open a submenu: one of those was clicked for a level, and every request
// at 低 or 中 failed with "推理强度 stayed 高" (#3252).
const levelExpr = (names) => `(() => { const NAMES = ${JSON.stringify(names)}; const ms = $$("[role=menu]").filter((m) => { const r = m.getBoundingClientRect(); return r.width > 0 && r.height > 0 && $$("[role=menuitem]", m).length; }); for (const m of ms) { const it = $$("[role=menuitem]", m).find((e) => e.getAttribute("aria-haspopup") !== "menu" && NAMES.includes((e.innerText.split("\\n")[0] || "").trim())); if (it) return it; } return null; })()`
// centre gives the point in the page to click or hover for the element expr
// finds; with scroll the element is first scrolled into view (a long model
// list scrolls inside its own popup).
const centre = (page, expr, scroll = false) =>
  page.eval(js(`
  const el = (${expr});
  if (!el) return null;
  if (${scroll}) { el.scrollIntoView({ block: "center" }); await wait(150); }
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return { x: r.x + Math.min(r.width / 2, 60), y: r.y + r.height / 2 };
`))
// openModelMenu opens the model button's menu with a real click at its
// centre; "" when the menu is open, else why not.
const openModelMenu = async (page) => {
  await escapeMenus(page)
  const at = await centre(page, `$("[data-testid=chat_input_action_model]")`)
  if (!at) return "no model button"
  await pointerClick(page, at.x, at.y)
  for (let i = 0; i < 30; i++) {
    await sleep(100)
    if (await page.eval(js(`return !!(${MAIN_MENU});`))) return ""
  }
  await escapeMenus(page)
  return "no model menu"
}

// pickModel picks the model whose menu row is label. A row's first line
// is the model's name, maybe followed by a badge ("限时优惠", "0.01x"): a
// row is taken by its exact name first, then by the name and a badge, never
// by a longer name ("Kimi K3.1 Pro" is not "Kimi K3.1 Pro 高速").
// Builds before 2.40 press the model button and read its menu. Doubao 2.40
// opens the menu only on trusted pointer input, which a page script cannot
// make: such a page answers "trusted" here and pickModelAt below drives it.
export const pickModel = (label) =>
  js(`
  const label = ${JSON.stringify(label)};
  const b = $("[data-testid=chat_input_action_model]");
  if (!b) return "no model button";
  if (!$("[data-testid=chat_input_action_mode]") && $("[data-testid=config-action-toolbar] button[aria-haspopup=menu]")) return "trusted";
  if (b.innerText.split("\\n")[0].trim() === label) return "";
  const esc = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  const first = (e) => e.innerText.split("\\n")[0].trim();
  const badge = (t) => t.startsWith(label + " ") && /^(限时|优惠|小额|免费|新|热|推荐|hot|new|beta|[\\d.]+\\s*[x×倍]|[x×]\\s*[\\d.]+)/i.test(t.slice(label.length + 1).trim());
  press(b);
  let it, open = false;
  for (let i = 0; i < 20 && !it; i++) {
    await wait(100);
    const rows = $$("[role=menu] [role=menuitem]").filter((e) => e.getAttribute("aria-haspopup") !== "menu");
    open = open || rows.length > 0;
    it = rows.find((e) => first(e) === label) || rows.find((e) => badge(first(e)));
  }
  // the menu never opened: the page opens it only on a trusted click, and
  // the caller drives it through DevTools then (#2618)
  if (!it) { esc(); return open ? "no " + label + " in the model menu" : "trusted"; }
  if (it.innerText.includes("升级")) { esc(); return "upgrade"; }
  press(it);
  await wait(200);
  return "";
`)

// pickModelAt is pickModel for Doubao 2.40: every row is a submenu trigger
// (hover shows the model's card and 推理强度), the menu opens only on
// trusted pointer input, and a real click on the row picks the model.
const pickModelAt = async (page, label) => {
  const shown = () => page.eval(js(`const b = $("[data-testid=chat_input_action_model]"); return b ? (b.innerText.split("\\n")[0] || "").trim() : null;`))
  if ((await shown()) === label) return ""
  const opened = await openModelMenu(page)
  if (opened) return opened
  const row = await page.eval(js(`
    const label = ${JSON.stringify(label)};
    const menu = ${MAIN_MENU};
    if (!menu) return { err: "no model menu" };
    const rows = $$("[role=menuitem]", menu);
    const first = (e) => (e.innerText.split("\\n")[0] || "").trim();
    const badge = (t) => t.startsWith(label + " ") && /^(限时|优惠|小额|免费|新|热|推荐|hot|new|beta|[\\d.]+\\s*[x×倍]|[x×]\\s*[\\d.]+)/i.test(t.slice(label.length + 1).trim());
    const it = rows.find((e) => first(e) === label) || rows.find((e) => badge(first(e)));
    if (!it) return { err: "no " + label + " in the model menu" };
    if (it.innerText.includes("升级")) return { upgrade: true };
    it.scrollIntoView({ block: "center" });
    await wait(150);
    const r = it.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return { err: "no " + label + " in the model menu" };
    return { x: r.x + Math.min(r.width / 2, 60), y: r.y + r.height / 2 };
  `))
  if (row?.err) { await escapeMenus(page); return row.err }
  if (row?.upgrade) { await escapeMenus(page); return "upgrade" }
  await pointerClick(page, row.x, row.y)
  for (let i = 0; i < 15; i++) {
    await sleep(100)
    if ((await shown()) === label) return ""
  }
  await escapeMenus(page)
  return "the model stayed " + ((await shown()) ?? "")
}

// EFFORT sets the 推理强度 of the model picked: the model button shows it
// under the model's name (``自动`` then ``中``), or — as Doubao now does — the
// level alone (``高``), with the model's name gone from the button; otherwise
// the model menu's 推理强度 row opens a submenu (hovered, then ArrowRight, as
// Radix opens one) and the level is pressed there.
// Doubao 2.40's 推理强度 lives in the model card and needs trusted pointer
// input: such a page answers "trusted" here and effortAt below drives it.
export const EFFORT = (name) =>
  js(`
  const want = ${JSON.stringify(levelOf(name) || name)};
  const NAMES = ${JSON.stringify(namesOf(name))};
  const b = $("[data-testid=chat_input_action_model]");
  if (!b) return "no model button";
  if (!$("[data-testid=chat_input_action_mode]") && $("[data-testid=config-action-toolbar] button[aria-haspopup=menu]")) return "trusted";
  // the level is the line that names one, whichever of the button's layouts
  // Doubao uses: reading the second line alone said "stayed " and failed
  // every request once the model's name left the button. The 147 build
  // renamed the levels (较快 / 均衡 / 深度), so the readback knows both
  // their names (#2618).
  const CANON = ${JSON.stringify(ALIASES)};
  const LEVELS = ${JSON.stringify([...EFFORTS.map(([n]) => n), ...Object.keys(ALIASES)])};
  const now = () => { const t = b.innerText.split("\\n").map((x) => x.trim()).filter(Boolean).find((x) => LEVELS.includes(x)); return t ? (CANON[t] || t) : ""; };
  if (now() === want) return "";
  const esc = () => { for (let i = 0; i < 2; i++) document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); };
  const first = (e) => (e.innerText.split("\\n")[0] || "").trim();
  const opens = (e) => e.getAttribute("aria-haspopup") === "menu";
  press(b);
  // the 推理强度 submenu of the older builds, or a row of the model menu
  // itself: the 147 build moved the levels into the menu (#2618). A row of
  // that name that opens a submenu is not the level (#3252): 推理强度 is in
  // the hovered model's card then, which effortAt drives.
  let row, it, open = false, card = false;
  for (let i = 0; i < 20 && !row && !it; i++) {
    await wait(100);
    const items = $$("[role=menu] [role=menuitem]");
    open = open || items.length > 0;
    it = items.find((e) => NAMES.includes(first(e)) && !opens(e));
    if (!it) row = items.find((e) => opens(e) && e.innerText.includes("推理强度"));
    card = card || items.some((e) => LEVELS.includes(first(e)) && opens(e));
  }
  if (!it) {
    // the menu never opened: the page opens it only on a trusted click, and
    // the caller drives it through DevTools then (#2618)
    if (!row) { esc(); return open && !card ? "no 推理强度 in the model menu" : "trusted"; }
    for (const t of ["pointerenter", "pointermove", "pointerover"]) row.dispatchEvent(new PointerEvent(t, { bubbles: true, pointerType: "mouse" }));
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    for (let i = 0; i < 20 && !it; i++) { await wait(100); it = $$("[role=menu]").filter((m) => !m.contains(row)).flatMap((m) => $$("[role=menuitem]", m)).find((e) => NAMES.includes(first(e)) && !opens(e)); }
    if (!it) { esc(); return "no " + want + " under 推理强度"; }
  }
  press(it);
  for (let i = 0; i < 10 && now() !== want; i++) await wait(100);
  await dismiss();
  return now() === want ? "" : "推理强度 stayed " + now();
`)

// effortAt is EFFORT for Doubao 2.40: 推理强度 sits in the hovered model
// row's own card and opens its levels on hover; the level is clicked there.
const effortAt = async (page, name) => {
  const want = levelOf(name) || name
  const NAMES = namesOf(name)
  const level = async () => {
    const t = await page.eval(js(`
    const b = $("[data-testid=chat_input_action_model]");
    if (!b) return null;
    const LEVELS = ${JSON.stringify([...EFFORTS.map(([n]) => n), ...Object.keys(ALIASES)])};
    return b.innerText.split("\\n").map((x) => x.trim()).filter(Boolean).find((x) => LEVELS.includes(x)) || "";
  `))
    return t === null ? null : ALIASES[t] || t
  }
  const now = await level()
  if (now === null) return "no model button"
  if (now === want) return ""
  const opened = await openModelMenu(page)
  if (opened) return opened
  // the 147 build: the levels are rows of the model menu themselves (#2618)
  let opt = await centre(page, levelExpr(NAMES))
  if (!opt) {
    let rowAt = await centre(page, EFFORT_ROW)
    if (!rowAt) {
      const model = await page.eval(js(`const b = $("[data-testid=chat_input_action_model]"); return b ? (b.innerText.split("\\n")[0] || "").trim() : "";`))
      const cur = await centre(page, `(() => { const menu = ${MAIN_MENU}; if (!menu) return null; const LEVELS = ${JSON.stringify([...EFFORTS.map(([n]) => n), ...Object.keys(ALIASES)])}; const first = (e) => (e.innerText.split("\\n")[0] || "").trim(); const rows = $$("[role=menuitem]", menu).filter((e) => !LEVELS.includes(first(e))); return rows.find((e) => first(e) === ${JSON.stringify(model)}) || rows.find((e) => e.querySelectorAll("svg").length > 1); })()`, true)
      if (!cur) { await escapeMenus(page); return "no 推理强度 in the model menu" }
      await pointerHover(page, cur.x, cur.y)
      for (let i = 0; i < 20 && !rowAt; i++) {
        await sleep(100)
        rowAt = await centre(page, EFFORT_ROW)
      }
    }
    if (!rowAt) { await escapeMenus(page); return "no 推理强度 in the model menu" }
    await pointerHover(page, rowAt.x, rowAt.y)
    for (let i = 0; i < 20 && !opt; i++) {
      await sleep(100)
      opt = await centre(page, levelExpr(NAMES))
    }
  }
  if (!opt) { await escapeMenus(page); return "no " + want + " under 推理强度" }
  await pointerClick(page, opt.x, opt.y)
  for (let i = 0; i < 15 && (await level()) !== want; i++) await sleep(100)
  await escapeMenus(page)
  return (await level()) === want ? "" : "推理强度 stayed " + (await level())
}

// MENU reads the model list off the app's own menu: press the model button,
// wait for the menu that has rows, and take the first line of each row.
// Rows that open a submenu ("推理强度", a "more models" entry) are not
// models and are left out. The menu is closed again with Escape. Doubao 2.40
// needs trusted pointer input (see pickModel): it answers { error: "trusted" }
// here and readMenuAt below reads it.
export const MENU = js(`
  const b = $("[data-testid=chat_input_action_model]");
  if (!b) return { error: "no model button" };
  if (!$("[data-testid=chat_input_action_mode]") && $("[data-testid=config-action-toolbar] button[aria-haspopup=menu]")) return { error: "trusted" };
  press(b);
  let menu;
  for (let i = 0; i < 30 && !menu; i++) {
    await wait(100);
    menu = $$("[role=menu]").find((m) => $$("[role=menuitem]", m).length);
  }
  if (!menu) return { error: "no model menu" };
  await wait(250);
  const LEVELS = ${JSON.stringify([...EFFORTS.map(([n]) => n), ...Object.keys(ALIASES)])};
  const rows = $$("[role=menuitem]", menu)
    .filter((e) => e.getAttribute("aria-haspopup") !== "menu")
    .filter((e) => !LEVELS.includes((e.innerText.split("\\n")[0] || "").trim()))
    .map((e) => { const l = e.innerText.split("\\n").map((x) => x.trim()).filter(Boolean); return { label: l[0] || "", lines: l.slice(1), upgrade: e.innerText.includes("升级") }; })
    .filter((r) => r.label);
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  return { rows };
`)

// readMenuAt is MENU for Doubao 2.40: opens the model button's menu with a
// trusted click, waits for the menu that has rows, and takes the first line
// of each row. Rows that are not models are left out. The menu is closed
// again with Escape.
const readMenuAt = async (page) => {
  const opened = await openModelMenu(page)
  if (opened) return { error: opened === "no model menu" ? "no model menu" : opened }
  const read = await page.eval(js(`
    const menu = ${MAIN_MENU};
    if (!menu) return { error: "no model menu" };
    await wait(250);
    const LEVELS = ${JSON.stringify([...EFFORTS.map(([n]) => n), ...Object.keys(ALIASES)])};
    const rows = $$("[role=menuitem]", menu)
      .filter((e) => { const l = (e.innerText.split("\\n")[0] || "").trim(); return l && !/^(推理强度|上下文窗口|更多|查看更多)/.test(l) && !LEVELS.includes(l); })
      .map((e) => { const l = e.innerText.split("\\n").map((x) => x.trim()).filter(Boolean); return { label: l[0] || "", lines: l.slice(1), upgrade: e.innerText.includes("升级") }; })
      .filter((r) => r.label);
    return { rows };
  `))
  await escapeMenus(page)
  return read
}

// fill puts the prompt in the editor, one paragraph a line: that is how
// Doubao sends newlines (a hard break is dropped).
export const fill = (text) =>
  js(`
  await dismiss();
  const ed = $(".ProseMirror") && $(".ProseMirror").editor;
  if (!ed) return -1;
  const lines = ${JSON.stringify(String(text).split("\n"))};
  // the device the task runs on is a mention in the editor on the 147 build
  // of 豆包工作 (#2618): clearing the editor drops it, so it is written again
  // before the prompt's first line, where a person types after it. -2 is a
  // device that didn't come back: the task could run anywhere then.
  const kept = devices();
  const at = device();
  const paragraphs = lines.map((l, i) => ({ type: "paragraph", content: [...(i ? [] : kept), ...(l ? [{ type: "text", text: l }] : [])] }));
  ed.chain().clearContent(true).insertContent(paragraphs).focus("end").run();
  if (device() !== at) return -2;
  return ed.getText({ blockSeparator: "\\n" }).length;
`)

// SEND presses the send button; false when there is none to press.
export const SEND = js(`
  await dismiss();
  const b = $("[data-testid=chat_input_send_button]");
  if (!b || b.disabled || b.getAttribute("aria-disabled") === "true") return false;
  b.click();
  return true;
`)

// ACTS are the content blocks (block_type, as the app's own enum names
// them) of Doubao's agent doing something instead of writing: running code,
// files, the computer, the browser, tools. The client asked for text, and
// its own agent carries the task out with its own tools; a Doubao agent that
// acts too works on the same files (a 云电脑 task has reached this
// computer's project). So an answer with one of these is no answer: ask
// stops the task at once and fails. Search (10004, 10005) only reads the
// web and is left alone.
export const ACTS = {
  10008: "运行代码", // BLOCK_CODE
  10016: "调用工具", // BLOCK_SUPERTASK_TOOL
  10019: "操作文件", // BLOCK_FILE_OPERATION
  10020: "生成文件", // BLOCK_FILE
  10021: "写代码文件", // BLOCK_ARTIFACT_CODE_FILE
  10022: "编程", // BLOCK_CODE_ASSIST_PROCESS_BLOCK
  10024: "调用工具", // BLOCK_GENERICTOOL
  10028: "打开本地文件夹", // BLOCK_CLIENT_FOLDER
  10030: "生成产物", // BLOCK_ARTIFACT
  10041: "请求确认操作", // BLOCK_O_CALL_CONFIRM
  10047: "操作电脑", // BLOCK_O_OMNI_DETAIL_GUI_PROCESS
  10058: "修改产物", // BLOCK_ARTIFACT_OP
  10063: "读写本地文件", // BLOCK_LOCAL_FILE_BLOCK
  10066: "申请权限", // BLOCK_PERMISSION_APPLY
  10068: "操作电脑", // BLOCK_GUI_TOOL
  10069: "操作浏览器", // BLOCK_BROWSER_CONTROL
  10071: "调用工具", // BLOCK_AGGREGATION_TOOL
  10083: "运行代码", // BLOCK_CUA_CODE
  10086: "调用 MCP", // BLOCK_MCP_APP
  10087: "改代码", // BLOCK_CODE_EDIT_DIFF
  10100: "操作电脑", // BLOCK_PC_EVENT
}

// local says the task's mode button names something other than the cloud:
// 本地电脑, or a device of the account ("Mac"). "" is no button to read.
export const local = (mode) => !!mode && !String(mode).includes("云")

// RUNTIME is where a task's message says the task runs: its
// ext.general_task_param's runtime_type, the app's own RuntimeType
// (RuntimeType_Cloud_VM 1, RuntimeType_Local_PC 2, RuntimeType_Cloud_Host 3).
// It is what the app itself reports as computer_type and
// is_local_computer_on ("1" for Local_PC alone), and what its mode button
// follows: a message whose runtime differs from the task's moves the task
// there. So it is the task's real place; the button's label is only read
// when no message says (see Doubao#follow).
export const RUNTIME = { 1: "cloud", 2: "local", 3: "cloud" }

// FULL_SIZE is where a creation keeps its picture at full size: the keys
// the app's own download and viewer read, in their order (image_ori
// first, the previews after it).
export const FULL_SIZE = [["image_ori", "url"], ["image_preview", "url"], ["image_preview_resize", "url"], ["imageOri", "url"], ["imagePreview", "url"], ["imagePreviewResize", "url"]]

// IMAGES_MAX is the most pictures one request asks the task for.
export const IMAGES_MAX = 4

// ratioOf is an images request's size as the ratio a person asks Doubao
// for: "16:9" as it is, "1536x1024" reduced to "3:2"; "" when it names
// none ("auto", "2K").
export function ratioOf(size) {
  const s = String(size ?? "").trim()
  let m = /^(\d+)\s*:\s*(\d+)$/.exec(s)
  if (m) return `${+m[1]}:${+m[2]}`
  m = /^(\d+)\s*[x×*]\s*(\d+)$/i.exec(s)
  if (!m || !+m[1] || !+m[2]) return ""
  const gcd = (a, b) => (b ? gcd(b, a % b) : a)
  const g = gcd(+m[1], +m[2])
  return `${m[1] / g}:${m[2] / g}`
}

// drawPrompt is the message a drawing request sends: the agent is asked
// to draw with its own image tool and do nothing else, as a person would
// ask it.
export function drawPrompt({ prompt, n = 1, size = "" }) {
  const count = Math.min(Math.max(1, Math.floor(Number(n)) || 1), IMAGES_MAX)
  const ratio = ratioOf(size)
  return (
    `请用你的图片生成工具，按下面的描述生成 ${count} 张图片${ratio ? `，画面比例 ${ratio}` : ""}。` +
    `只生成图片：不要写文件、不要运行代码、不要搜索，图片生成后就结束，不用再做别的。\n\n描述：\n${String(prompt ?? "").trim()}`
  )
}

export const READ = js(`
  const sends = $$("[data-testid=send_message]");
  const ACTS = ${JSON.stringify(ACTS)};
  // every reply of the task: each request opens a task of its own, and an
  // agent's steps can come as messages before the one that answers
  const acts = [];
  // the pictures the task drew, from every reply too: the agent's image
  // tool (gen_image_block, 10010) and a creation (creation_block, 2074, or
  // a rich media layout's, 10084), each at the full size the app's own
  // viewer and download use (FULL_SIZE). One Doubao refused (banned 3,
  // failed 4) is counted, not kept.
  const FULL = ${JSON.stringify(FULL_SIZE)};
  const at = (o, keys) => {
    for (const k of keys) {
      let v = o;
      for (const p of k) v = v && typeof v === "object" ? v[p] : undefined;
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return "";
  };
  const images = [];
  let refused = 0;
  const add = (u) => { if (u && /^https?:\\/\\//.test(u) && !images.includes(u)) images.push(u); };
  const creation = (im) => {
    if (!im || typeof im !== "object") return;
    if (im.status === 3 || im.status === 4) { refused++; return; }
    add(at(im, FULL));
  };
  for (const el of $$("[data-testid=receive_message]")) {
    const m = message(el);
    for (const b of (m && m.content_blocks_v2) || []) {
      const a = ACTS[b && b.block_type];
      if (a && !acts.includes(a)) acts.push(a);
      const c = (b && b.content) || {};
      if (b && b.block_type === 10010)
        for (const im of (c.gen_image_block && c.gen_image_block.images) || [])
          add(im && ((im.full_size_url && im.full_size_url[0]) || im.main_site_url || im.thumb_url));
      else if (b && b.block_type === 2074)
        for (const cr of (c.creation_block && c.creation_block.creations) || []) { if (cr && Number(cr.type) === 1) creation(cr.image); }
      else if (b && b.block_type === 10084)
        for (const md of (c.rich_media_layout_block && c.rich_media_layout_block.media) || []) {
          const cr = md && Number(md.type) === 6 && (md.creation || md.creationItem);
          if (cr) creation(cr.image);
        }
    }
  }
  // 2.40 renamed the mode button's label to 本地运行 / 云端运行 and dropped
  // its testid; local() still tells them apart by the 云 in 云端运行. The
  // 147 build has no mode button at all: the device the task runs on is a
  // mention in the editor, and that is what is read then (#2618). A device
  // that is missing says nothing: it is never taken for the cloud.
  const MODE = /^(本地运行|云端运行|本地电脑|云电脑)$/;
  const mb = $("[data-testid=chat_input_action_mode]") || $$("[data-testid=config-action-toolbar] button[aria-haspopup=menu]").find((b) => MODE.test((b.innerText || "").trim()) || MODE.test((b.getAttribute("aria-label") || "").trim()));
  const mode = mb ? ((mb.innerText || "").trim() || (mb.getAttribute("aria-label") || "").trim()) : device();
  // where the task runs (RUNTIME), from its sent message and its replies:
  // "local" when one says this computer, "cloud" when they say the cloud,
  // "" when none says
  const RUNTIME = ${JSON.stringify(RUNTIME)};
  const said = (el) => {
    const k = el && Object.keys(el).find((k) => k.startsWith("__reactFiber"));
    let f = k && el[k];
    for (let d = 0; f && d < 40; d++, f = f.return) { const m = f.memoizedProps && f.memoizedProps.message; if (m && m.ext && typeof m.ext === "object") return m; }
    return null;
  };
  const places = [];
  for (const el of [...sends, ...$$("[data-testid=receive_message]")]) {
    const m = said(el);
    let p = m && m.ext.general_task_param;
    if (typeof p === "string") { try { p = JSON.parse(p); } catch (e) { p = null; } }
    const at = p && typeof p === "object" ? RUNTIME[Number(p.runtime_type)] : "";
    if (at) places.push(at);
  }
  const runtime = places.includes("local") ? "local" : places.length ? "cloud" : "";
  const r = message($$("[data-testid=receive_message]").pop());
  if (!r) return { sends: sends.length, reply: false, acts, mode, runtime, images, refused };
  const blocks = r.content_blocks_v2 || [];
  const thinking = new Set(blocks.filter((b) => b.block_type === 10040).map((b) => b.block_id));
  let text = "", reasoning = "";
  for (const b of blocks) {
    const t = b.content && b.content.text_block;
    if (b.block_type !== 10000 || !t || typeof t.text !== "string") continue;
    if (b.parent_id && thinking.has(b.parent_id)) reasoning += t.text;
    else text += t.text;
  }
  const ext = r.ext || {};
  return { sends: sends.length, reply: true, acts, mode, runtime, images, refused, id: String(r.message_id || r.unique_id || ""), text, reasoning,
    finished: ext.is_finish === "1" || !!(r.final_status && r.final_status.session),
    status: (r.final_status && r.final_status.session) || "", reason: ext.finish_reason_chat || "",
    usage: ext.context_window_usage || "", error: r.error_details ? JSON.stringify(r.error_details) : "" };
`)

// STOP stops the task the way its own button does: the input's break
// button while a task runs (hidden, "!hidden", when none does), else the
// reply's 停止. A confirmation the app asks for is answered.
export const STOP = js(`
  const shown = (e) => !String(e.getAttribute("class") || "").split(/\\s+/).includes("!hidden");
  const b = $$("[data-testid=chat_input_local_break_button]").find(shown) || $("[data-testid=stop_generate]");
  if (!b) return "no stop button";
  press(b);
  for (let i = 0; i < 5; i++) {
    await wait(100);
    const ok = $$("[role=dialog] button, [role=alertdialog] button").find((e) => /^(停止|确定|确认)/.test(e.innerText.trim()));
    if (ok) { press(ok); break; }
  }
  return "";
`)

// OWN_QUERY says the page has made a call of its own that carries the app's
// query (commonQueryOwn — one with runtime_version, which the plugin's own
// calls never have). A check-in read before that is a read whose query the page
// could only partly build, and the campaign's answer to it is not this
// account's (see checkinOf's complete).
export const OWN_QUERY = js(`return !!commonQueryOwn();`)

// QUOTA_PATH is the plan's allowance endpoint: the app's 订阅 view asks it.
export const QUOTA_PATH = "/alice/commerce/sale/subscription/quota/summary/"

// SESSION is what the app's own page can hand over before it closes: the
// query its /alice/ calls carried (commonQueryOwn: runtime_version, aid,
// device_id — the values the page can't build alone), its user agent, and the
// Chromium hints its requests carry (sec-ch-ua*), so a replay is not a client
// wearing a copied UA and nothing else. With QUOTA/ALICE's own shapes, the
// cookies are the only other thing a call needs (see #keep and replayOf).
export const SESSION = js(`return {
  query: commonQueryOwn(),
  ua: navigator.userAgent,
  uaData: navigator.userAgentData ? {
    brands: navigator.userAgentData.brands,
    mobile: navigator.userAgentData.mobile,
    platform: navigator.userAgentData.platform,
  } : null,
};`)

// SIGN_IN is the cookie /alice/ is signed by, and the only one kept: on the
// account this was read from, a jar of 25 (ttwid, sid_tt, the passport
// tokens, Lark's SSO pair, …) answers the allowance and the check-in exactly
// as sessionid alone does. Keeping more would be keeping a sign-in nobody
// needs.
export const SIGN_IN = ["sessionid"]

// onlySignIn is what a jar or a kept cookie is reduced to: the sign-in, in
// the order the source had it.
export const onlySignIn = (cookie) => String(cookie ?? "")
  .split(/;\s*/)
  .map((p) => p.trim())
  .filter((p) => SIGN_IN.includes(p.split("=")[0]))
  .join("; ")

// SESSION_AGE is how long a kept session is used: past it the cookies may be
// stale (Doubao rotates them on its own) and the query's runtime_version is
// older than the app, so a window is asked for again instead.
export const SESSION_AGE = 7 * 24 * 60 * 60 * 1000

// replayGone says Doubao refused the kept session itself (not the call), so
// the file it came from must not be sent again. A refused sign-in is 401/403,
// and — the way this vendor says it — 200 with code 710012001 (登录已过期),
// which an HTTP status alone would keep replaying every poll for a week.
export const replayGone = (got) =>
  got?.status === 401 || got?.status === 403 || String(got?.body?.code ?? "") === "710012001"

// QUOTA asks the app's own page for the plan's allowance, the way the
// page's 订阅 view does (its cookies sign the call). The body is the app's
// own (product_line membership); with the app's query beside it Doubao also
// answers the amounts — used_amount / total_amount, quota_remaining_amount —
// while the bare path answers the percentages alone, so the bare path is the
// fallback for a query Doubao doesn't take.
export const QUOTA = js(`
  const read = async (url) => {
    const r = await fetch(url, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ product_line: "membership" }) });
    const t = await r.text();
    let j = null;
    try { j = JSON.parse(t); } catch {}
    return { status: r.status, body: j };
  };
  const query = commonQuery();
  const path = "https://www.doubao.com" + ${JSON.stringify(QUOTA_PATH)};
  try {
    let got = query ? await read(path + "?" + query) : null;
    if (!got || !got.body || got.body.code !== 0) got = await read(path);
    return got;
  } catch (e) { return { error: String(e && e.message || e) }; }
`)

// ALICE posts a JSON body to one of Doubao's /alice/ paths the way the
// page's own calls go: with its cookies and the query its other calls carry
// (commonQuery; msToken and a_bogus left out, as LIST leaves them). It
// answers {status, body} or, when nothing answered, {error}.
export const ALICE = (path, body) => js(`
  const query = commonQuery();
  try {
    const r = await fetch("https://www.doubao.com" + ${JSON.stringify(path)} + (query ? "?" + query : ""), { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(body ?? {}))} });
    const t = await r.text();
    let j = null;
    try { j = JSON.parse(t); } catch {}
    return { status: r.status, body: j, text: t, logId: (r.headers && typeof r.headers.get === "function" ? r.headers.get("x-tt-logid") : "") || "" };
  } catch (e) { return { error: String(e && e.message || e) }; }
`)

// CLIENT_HINTS are the sec-ch-ua headers the app's own Chromium puts on its
// /alice/ calls, built from what the page read (SESSION's uaData) so an app
// update moves them with it instead of leaving a frozen version behind.
const clientHints = (d) => {
  const brands = Array.isArray(d?.brands) ? d.brands.filter((b) => b?.brand && b?.version) : []
  if (!brands.length) return {}
  return {
    "sec-ch-ua": brands.map((b) => `"${b.brand}";v="${b.version}"`).join(", "),
    "sec-ch-ua-mobile": d.mobile ? "?1" : "?0",
    "sec-ch-ua-platform": `"${d.platform ?? ""}"`,
  }
}

// replayOf posts to Doubao's /alice/ paths from the plugin's own process
// instead of from the app's page, with the query and the cookies the page had
// when it was last open (SESSION, #keep): /alice/ is signed by the account's
// cookies and the query carries no msToken or a_bogus (commonQueryOwn strips
// both), so a kept session still asks as this account does after the window
// closes. That is what lets 额度 and 签到 be read with no window open — the
// app itself always made these calls without opening anything. The headers
// are the app's own, header for header (its /alice/ POSTs carry accept,
// agw-js-conv, the launch referer and the Chromium hints, and send no origin),
// so Doubao sees the client it saw before and not a new one with a copy of the
// user agent. It answers {status, body, text} or, when nothing answered, {error}, as
// ALICE.
export const replayOf = (session, fetchImpl = fetch) => async (path, body = {}) => {
  const { query = "", cookie = "", ua = "", uaData = null } = session ?? {}
  try {
    const r = await fetchImpl("https://www.doubao.com" + path + (query ? "?" + query : ""), {
      method: "POST",
      headers: {
        accept: "application/json, text/plain, */*",
        "content-type": "application/json",
        "agw-js-conv": "str",
        referer: "chrome://doubao-chat/",
        ...(cookie ? { cookie } : {}),
        ...(ua ? { "user-agent": ua } : {}),
        ...clientHints(uaData),
      },
      body: JSON.stringify(body),
    })
    const t = await r.text()
    const secrets = []
    for (const pair of String(cookie ?? "").split(";")) {
      const separator = pair.indexOf("=")
      if (separator < 0) continue
      const value = pair.slice(separator + 1).trim()
      if (value.length >= 8) secrets.push(value)
    }
    const mask = (text) => {
      for (const secret of secrets) text = text.split(secret).join("…")
      return text
    }
    let j = null
    try {
      j = JSON.parse(t, (_, value) => typeof value === "string" ? mask(value) : value)
    } catch {}
    return { status: r.status, body: j, text: mask(t), logId: (r.headers && typeof r.headers.get === "function" ? r.headers.get("x-tt-logid") : "") || "" }
  } catch (e) { return { error: String(e && e.message || e) }; }
}

// quotaReplay asks quota/summary the way QUOTA does, from here: with the kept
// query first (Doubao answers the amounts to it), and the bare path as the
// fallback for a query Doubao won't take.
export async function quotaReplay(session, fetchImpl = fetch) {
  const body = { product_line: "membership" }
  if (session?.query) {
    const got = await replayOf(session, fetchImpl)(QUOTA_PATH, body)
    if (got?.body?.code === 0) return got
  }
  return replayOf({ ...session, query: "" }, fetchImpl)(QUOTA_PATH, body)
}

// Doubao's daily check-in (签到) has two surfaces, both read from the app's
// own bundle (UgCampaignApiService). Which one an account gets is Doubao's,
// and it has no make-up check-in (补签):
//
//   1. the desktop app's own 每日签到 task (daily_signin) of its PC incentive
//      campaign — what the app shows as 每日签到 / "每天签到领 200 额度". Its
//      detail says whether today is already in (daily_checkin) and what the
//      streak is; landing/checkin presses it. That press is idempotent: a
//      second one the same day answers checked_in with idempotent true and the
//      day's reward, so a check-in magpie isn't sure it made claims nothing
//      twice.
//   2. the landing page of the growth campaign (豆包探索计划), for the
//      accounts Doubao still shows it to: landing/get says what to show, and a
//      签到 button there reports the press (landing/report) and checks in.
//
// An account with neither gets no 签到 today — that is "inactive", not a
// failure.
export const LANDING = "/alice/ug/campaign/landing/get"
export const CHECKIN = "/alice/ug/campaign/landing/checkin"
export const REPORT = "/alice/ug/campaign/landing/report"
export const DETAIL = "/alice/ug/campaign/v3/detail/"
// CHECKIN_GROUP is the campaign the app's 每日签到 belongs to (its bundle's
// own constant), SIGNIN the task inside it.
export const CHECKIN_GROUP = "pc_incentive_task_mvp_v3"
const SIGNIN = "daily_signin"

// landing/get's chosen_type: 1 the check-in page, 2 the page after it (today
// is in), 3 cards. A button's type: button_type on the pages, interaction_type
// on a card; 2 is 签到 on both.
const MAIN_PAGE = 1, CHECKED_IN = 2, CARDS = 3, CHECK_IN = 2
// reward_status 4 is a check-in whose reward failed
const REWARD_FAILED = 4

const words = (info) => [info?.title, info?.content].map((s) => String(s ?? "").trim()).filter(Boolean).join("，")

// saidText keeps the first ~200 characters of a reply's words,
// whitespace collapsed and an HTML page's tags dropped, with
// token-like runs masked. It is the reply alone; no header, cookie or query
// of the request goes in (plugins#2342).
const SAID_MAX = 200
function saidText(text) {
  const raw = String(text ?? "").trim()
  if (!raw) return ""
  const head = raw.slice(0, 16384) // a page's start is enough for its first words
  let said = (/^\s*</.test(head) ? head.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ") : head)
    .replace(/\s+/g, " ")
    .trim()
  said = said
    .replace(/\b(bearer)\s+[^\s"',;]+/gi, "$1 …")
    .replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*/g, "…")
  return said.length > SAID_MAX ? said.slice(0, SAID_MAX).trimEnd() + "…" : said
}

function saidBody(b) {
  const said = [b.msg, b.message, b.error_description, typeof b.error === "string" ? b.error : b.error?.message ?? b.error?.msg]
    .find((v) => typeof v === "string" && v.trim())
  return saidText(said)
}

// refusal is a reply that isn't Doubao's yes, as magpie's outcome: codes 0
// and 200 (or none) are the page's yes, but only on a 2xx.
function refusal(read, what, { complete = true } = {}) {
  if (read?.error) throw new DoubaoError(`${what}没有回复：${read.error}`, "doubao_network")
  if (read?.status === 401 || read?.status === 403) return { outcome: "failed", message: "豆包登录已过期，请重新登录豆包工作窗口。" }
  const b = read?.body
  if (!b || typeof b !== "object") {
    const said = saidText(read?.text)
    return { outcome: "failed", message: `${what}的回复不是 JSON（HTTP ${read?.status ?? "?"}）${said ? `：${said}` : ""}` }
  }
  // A failed HTTP reply can still carry Doubao's success code (plugins#2342).
  if (read?.status < 200 || read?.status >= 300) {
    const said = saidBody(b)
    return { outcome: "failed", message: `${what}失败：HTTP ${read.status}${said ? `：${said}` : ""}` }
  }
  if (b.code != null && !["0", "200"].includes(String(b.code))) {
    const logId = String(b.log_id || b.logId || read?.logId || "").trim()
    const tag = logId ? `（code ${b.code}，logId ${logId}）` : `（code ${b.code}）`
    if (Number(b.code) === NOT_QUERY_CODE) {
      // Only blame a missing app query / unopened window when the plugin
      // actually lacked the app's own query (complete === false). When the
      // complete query was sent and Doubao still answered 710010702 系统错误
      // (as Doubao's own app does during server errors, plugins#2799), report
      // it as Doubao's server error with code/logId instead. It can last for
      // days in the plugin's window, a press by hand there included, while
      // the user's own Doubao app checks the same account in (plugins#2935):
      // say that way too, not only "later".
      if (!complete) {
        return { outcome: "failed", message: `${what}失败：豆包没有认这次请求（系统错误，code ${b.code}）。请在豆包工作窗口打开后重试。` }
      }
      return { outcome: "failed", message: `${what}失败：豆包服务端返回系统错误${tag}。稍后再试还是这样时，请在你平时用的豆包客户端里登录同一账号签到，额度是同一份。` }
    }
    return { outcome: "failed", message: `${what}失败：${b.msg || b.message || "code " + b.code}${logId ? `（logId ${logId}）` : ""}` }
  }
  return null
}

// offerOf is the 签到 button landing/get offers: on the check-in page, or
// on a card (whose press is reported with the card's id).
function offerOf(d) {
  const type = Number(d?.chosen_type)
  if (type === MAIN_PAGE && (d.main_page_info?.buttons ?? []).some((b) => Number(b?.button_type) === CHECK_IN)) return {}
  if (type === CARDS)
    for (const c of d.landing_cards ?? []) {
      const b = (c?.buttons ?? []).find((b) => Number(b?.interaction_type) === CHECK_IN)
      if (b && c.card_id) return { card: { card_id: String(c.card_id), ...(b.button_id ? { button_id: String(b.button_id) } : {}) } }
    }
  return null
}

// signinOf reads the 每日签到 task of the PC incentive campaign out of its
// detail, as the app's own page does: {checked_in_today, continuous_days,
// reward, reward_status, ...}, or null when that campaign offers this account
// no 签到 at all.
export function signinOf(read) {
  const tasks = read?.body?.data?.tasks
  const task = (Array.isArray(tasks) ? tasks : []).find((t) => t?.campaign_code === SIGNIN)
  if (!task) return null
  return task.daily_checkin && typeof task.daily_checkin === "object" ? task.daily_checkin : {}
}

// REPORT_GRACE caps the press report: it is instrumentation beside the press,
// and a report the page never answers must not hold a check-in that landed.
const REPORT_GRACE = 2000

// CHECKIN_CALL_TIMEOUT is the ceiling on each of a check-in's calls: a reply
// that never comes is a failed check-in, not a card that never loads.
export const CHECKIN_CALL_TIMEOUT = 15000

// bounded runs p with a deadline of its own, as the check-in's calls go
// through a page that can stop answering halfway (a navigation, a renderer
// busy with a long task) while the caller's own timeout is magpie's, not the
// call's.
function bounded(p, ms) {
  if (!(ms > 0)) return p
  return new Promise((resolve, reject) => {
    const t = setTimeout(
      () => reject(Object.assign(Error(`豆包签到没有在 ${Math.round(ms / 1000)} 秒内答复`), { code: "doubao_timeout", status: 504 })),
      ms,
    )
    p.then(
      (v) => { clearTimeout(t); resolve(v) },
      (e) => { clearTimeout(t); reject(e) },
    )
  })
}

// awaitOr waits for p, and stops waiting at once when signal aborts — without
// cancelling p. A check-in is shared between the client that asked for it and
// the next one, so the client going away ends its own wait only.
function awaitOr(p, signal) {
  if (!signal) return p
  if (signal.aborted) return Promise.reject(signal.reason ?? Error("aborted"))
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason ?? Error("aborted"))
    signal.addEventListener("abort", stop, { once: true })
    p.then(
      (v) => { signal.removeEventListener("abort", stop); resolve(v) },
      (e) => { signal.removeEventListener("abort", stop); reject(e) },
    )
  })
}

// pressCheckIn presses the app's 签到 (landing/checkin) and says the reply as
// magpie's outcome. The press report beside it (landing/report) is the landing
// page's own instrumentation — event_type user_operate, biz_event_name
// check_in, and the card the button sits on when it sits on one — so it goes
// out only for a landing page's press: `report` is false for the campaign's
// own 每日签到, which is not a landing page and whose press the app reports, if
// at all, through the campaign's own calls.
async function pressCheckIn(call, newId, { card, report = true, complete = true } = {}) {
  // the page reports the press beside the check-in and doesn't wait for it
  const pressed = report
    ? bounded(call(REPORT, { event_type: "user_operate", biz_event_name: "check_in", ...(card ? { card_event: { ...card, event_id: newId() } } : {}) }), REPORT_GRACE).catch(() => {})
    : Promise.resolve()
  let got
  try {
    got = await call(CHECKIN, {})
  } finally {
    await pressed
  }
  const refused = refusal(got, "豆包签到", { complete })
  if (refused) return refused
  const r = got.body.data ?? {}
  if (!r.checked_in) return { outcome: "failed", message: got.body.msg || got.body.message || "豆包没有完成签到" }
  const streak = Number(r.continuous_days)
  const credit = Number(r.reward_amount)
  const lost = Number(r.reward_status) === REWARD_FAILED
  // idempotent: today's check-in was already in, and this press granted
  // nothing new — the day's check-in is done, not one magpie just made
  const already = r.idempotent === true
  return {
    outcome: already ? "done" : "claimed",
    ...(streak > 0 ? { streak } : {}),
    ...(credit > 0 && !lost ? { credit } : {}),
    ...(lost ? { message: "已签到，但豆包这次没有发放签到奖励" } : already ? { message: "今日已签到" } : {}),
  }
}

// checkinOf checks the account in the way the app's own 签到 button does,
// through call(path, body) ({status, body, text} or {error}), and says it as
// magpie's check-in outcome. `complete` says the query the calls carried was
// the app's own (commonQueryOwn): the campaign detail answers for this account
// only to one that has runtime_version, so a detail read with a query built
// without it is not a "this account has no 签到" — it is a read that told
// nothing, and it is said as a failure to try again rather than as `inactive`.
// A request nothing answered is thrown.
export async function checkinOf(call, { newId = randomUUID, complete = true, timeout = CHECKIN_CALL_TIMEOUT } = {}) {
  // every call of a check-in goes through the same deadline: the detail, the
  // landing page read and the press itself
  const ask = (p, b) => bounded(call(p, b), timeout)
  // the app's own 每日签到 task first: one read says whether Doubao gives this
  // account one today and whether it is already in
  const detail = await ask(DETAIL, { campaign_group_code: CHECKIN_GROUP })
  const trouble = refusal(detail, "读取豆包签到", { complete })
  const signin = trouble ? null : signinOf(detail)
  if (signin) {
    const streak = Number(signin.continuous_days) > 0 ? Number(signin.continuous_days) : 0
    const reward = Number(signin.reward?.reward_amount) > 0 ? Number(signin.reward.reward_amount) : 0
    if (signin.checked_in_today) {
      const said = [streak > 0 ? `已连续 ${streak} 天` : "", reward > 0 ? `今天领 ${reward} 额度` : ""].filter(Boolean)
      return {
        outcome: "done",
        ...(streak > 0 ? { streak } : {}),
        ...(reward > 0 ? { credit: reward } : {}),
        message: "今日已签到" + (said.length ? `（${said.join("，")}）` : ""),
      }
    }
    const got = await pressCheckIn(ask, newId, { report: false, complete })
    // the reply of a press that landed names no amount when Doubao already
    // handed the day's reward out: the task's own reward is the day's
    if (got.outcome === "claimed") {
      if (!(got.credit > 0) && reward > 0 && Number(signin.reward_status) !== REWARD_FAILED) got.credit = reward
      if (!(got.streak > 0) && streak > 0) got.streak = streak
    }
    return got
  }
  // the accounts Doubao still shows the growth campaign's landing page to
  const landing = await ask(LANDING, {})
  const no = refusal(landing, "读取豆包签到", { complete })
  if (no) return no
  const d = landing.body.data ?? {}
  if (Number(d.chosen_type) === CHECKED_IN) return { outcome: "done", ...(words(d.complete_page_info) ? { message: words(d.complete_page_info) } : {}) }
  const offer = offerOf(d)
  if (!offer) {
    // Doubao answered, and nothing of its is a 签到: the account has none
    // today. A read that failed is said as it failed, not as this — and a
    // query built without the app's own runtime_version makes even that
    // answer not this account's, so it is asked again later instead.
    if (trouble) return trouble
    if (!complete) return { outcome: "failed", message: "豆包工作的页面还没有发出自己的请求，这次读到的可能不是这个账号的活动：稍后再试。" }
    return { outcome: "inactive", message: "豆包今天没有给这个账号签到入口（签到由豆包按账号推送）。" }
  }
  const got = await pressCheckIn(ask, newId, { card: offer.card, complete })
  if (got.outcome === "claimed" && !got.message && words(d.complete_page_info)) got.message = words(d.complete_page_info)
  return got
}

// BOT_ID is the bot Doubao's page names when it asks for its action bar
// (the app's code has it as a constant); without it brief_list answers
// 710010202.
export const BOT_ID = "7338286299411103781"

// LIST asks Doubao for the action bar its own page builds the model menu
// from (POST /alice/slot/action_bar_v3/brief_list), the way the page does:
// with the page's cookies and the query its own calls carry (commonQuery).
// It returns the deep-thinking entry's menu_conf_v2 with the icons left out.
export const LIST = js(`
  const query = commonQuery();
  const url = "https://www.doubao.com/alice/slot/action_bar_v3/brief_list" + (query ? "?" + query : "");
  try {
    const r = await fetch(url, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ bot_id: ${JSON.stringify(BOT_ID)}, language_code: "zh" }) });
    const j = await r.json().catch(() => null);
    if (!j || j.code !== 0) return { status: r.status, code: j && j.code, msg: j && j.msg };
    const e = ((j.data && j.data.entry_list) || []).find((e) => e.action_bar_key === "coco_deep_thinking");
    const v = e && e.active_switch_conf && e.active_switch_conf.menu_conf_v2;
    const bare = (x) => JSON.parse(JSON.stringify(x == null ? null : x, (k, val) => (/icon/i.test(k) ? undefined : val)));
    return { status: r.status, code: 0, conf: bare(v) };
  } catch (e) { return { error: String(e && e.message || e) }; }
`)

const HOUR = 3600000

// amountOf reads one of Doubao's own amounts ("1,400") as a number; 0 when it
// says none.
const amountOf = (v) => {
  const n = Number(String(v ?? "").replace(/[,\s]/g, ""))
  return Number.isFinite(n) && n > 0 ? n : 0
}

// compact writes a number back as Doubao does ("1,400").
const compact = (n) => n.toLocaleString("en-US")

// quotaOf turns quota/summary into magpie's usage: the plan's short name and
// one window per limit, as a percent used.
//
// Doubao splits an account's allowance into sections and any of them can be
// the whole of it: a paid plan's limits are in window_limit_section, an
// enterprise plan's in enterprise_window_limit_section, and the gift quotas
// of its campaigns (活动赠送额度 — what a free account has) in
// incentive_quota_section. Reading only the first two left a free account
// with no quota at all ("当前套餐没有额度限制数据"), which is what
// incentive_quota_section is read for here; every *_window_limit_section is
// read, so a section Doubao adds later is not lost either.
//
// A window names its span when the reply gives one (a plan's 5 小时 / 每周 /
// 本月); a campaign's quota has no start (start_time 0) and is named as
// Doubao names the group (活动赠送额度). The amounts, when the reply carries
// them, are shown as 已用 / 总量.
export function quotaOf(read) {
  const d = read?.body?.data
  if (!d || typeof d !== "object") return null
  // every section that has window limits: the plan's own window_limit_section,
  // an enterprise plan's, the campaigns' incentive_quota_section and any
  // section Doubao adds later
  const sections = Object.keys(d).filter((k) => Array.isArray(d[k]?.window_limit_groups))
  // the plan's own section first, then the rest as Doubao lists them
  sections.sort((a, b) => (a === "window_limit_section" ? -1 : b === "window_limit_section" ? 1 : 0))
  const windows = []
  for (const key of sections) {
    const s = d[key] ?? {}
    const exhausted = s.usage_exhausted === true
    for (const g of s.window_limit_groups ?? []) {
      const group = String(g?.feature_group_name ?? "").trim()
      for (const w of g?.window_limits ?? []) {
        const pct = Number(w?.used_percent)
        if (!Number.isFinite(pct)) continue
        const start = Number(w?.start_time) || 0
        const end = Number(w?.end_time) || 0
        const span = end - start
        let name = group || "额度"
        if (start > 0 && span > 0) name = span <= 6 * HOUR ? "5 小时" : span <= 8 * 24 * HOUR ? "每周" : "本月"
        const out = { name, used: exhausted ? 100 : Math.max(0, Math.min(100, pct)) }
        const used = amountOf(w?.used_amount)
        const total = amountOf(w?.total_amount)
        if (total > 0) Object.assign(out, { display: `${compact(used)} / ${compact(total)} 额度`, amount: used, limit: total, unit: "额度" })
        else if (w?.less_than_one_percent && pct === 0) out.display = "不到 1%"
        if (end > 0) out.resetsAt = new Date(end).toISOString()
        windows.push(out)
      }
    }
  }
  return { plan: String(d.current_subscription?.display?.short_name || d.current_subscription?.display?.product_name || ""), windows }
}

export const usageOf = (raw) => {
  try {
    const u = typeof raw === "string" ? JSON.parse(raw) : raw
    const n = ["system_prompt", "messages", "skills", "tools"].reduce((s, k) => s + (Number(u?.[k]) || 0), 0)
    return n > 0 ? n : 0
  } catch {
    return 0
  }
}

// A spent allowance is no error on Doubao's page. In place of running the
// task, Doubao answers with a reply of its own, as ordinary text (aaron0x10
// on X, 2026-11):
//
//   本月额度已用完，下个月恢复为你服务。升级到标准套餐畅享更多额度。
//
//   升级正式订阅
//
// Given to the agent as the model's answer, it ended the agent's work. It is
// a 429 instead (doubao_quota), with Doubao's own words, so magpie rests the
// account and asks the next one. Only a reply that is that notice whole is
// one: its head (本月, or a shorter window's 本周, 今日, 今天), maybe when it
// is back, then nothing but lines offering an upgrade. An answer that only
// mentions 额度 is an answer.
const SPENT_HEADS = ["本月", "本周", "今日", "今天"].map((s) => s + "额度已用完")
const SPENT = /^(本月|本周|今日|今天)额度已用完(?:[，,]\s*(下个月|下月|下周|明天|明日)恢复为你服务)?[。！!.]?/
// the longest a notice is: a reply longer than this is an answer
const SPENT_MAX = 160

// spentNotice reads a whole reply as Doubao's notice that the allowance is
// spent: { words, when } (when: 下个月, 明天..., "" when it doesn't say), or
// null when the reply is anything else.
export function spentNotice(text) {
  const t = String(text ?? "").trim()
  if (!t || t.length > SPENT_MAX) return null
  const m = t.match(SPENT)
  if (!m) return null
  // what may follow the head: the upgrade offer, sentence by sentence or
  // line by line, each beginning 升级
  const rest = t.slice(m[0].length).split(/[。！!\n]+/).map((s) => s.trim()).filter(Boolean)
  if (!rest.every((s) => s.startsWith("升级") && s.length <= 30)) return null
  return { words: t.replace(/\s*\n\s*/g, " "), when: m[2] ?? "" }
}

// maySpend says whether a reply still growing could be that notice: empty
// yet, part of a head, or a head and short enough. A stream holds such a
// reply back, so a notice is a 429 and never an answer begun.
export function maySpend(text) {
  const t = String(text ?? "").trimStart()
  if (!t) return true
  if (SPENT_HEADS.some((h) => h.startsWith(t))) return true
  return SPENT_HEADS.some((h) => t.startsWith(h)) && t.length <= SPENT_MAX
}

// BEIJING is the clock Doubao's allowance runs on: Doubao is ByteDance's
// China service, so a month (or a day, or a week) is Beijing's, UTC+8 with
// no summer time.
const BEIJING = 8 * HOUR

// backAt is when a notice's "下个月 恢复为你服务" says the allowance is
// back, in ms: the start of next month, tomorrow or next Monday on Beijing's
// clock. 0 when it doesn't say.
export function backAt(when, now = Date.now()) {
  const d = new Date(now + BEIJING) // read in UTC, its fields are Beijing's
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate()
  if (when === "下个月" || when === "下月") return Date.UTC(y, m + 1, 1) - BEIJING
  if (when === "明天" || when === "明日") return Date.UTC(y, m, day + 1) - BEIJING
  if (when === "下周") return Date.UTC(y, m, day + 7 - ((d.getUTCDay() + 6) % 7)) - BEIJING
  return 0
}

// spentError is the doubao_quota error for a notice: a 429 with Doubao's
// words and, when it says, the time it is back (resetsAt, ms).
export function spentError(notice, now = Date.now()) {
  const at = backAt(notice.when, now)
  return new DoubaoError("豆包工作：" + notice.words, "doubao_quota", { status: 429, ...(at > now ? { resetsAt: at } : {}) })
}

// CACHE is the models.json format: 3 since the list's tag_list gives each
// model's 倍率 (0.1.20), so a list read before it has none and is read again —
// its models kept until then; 2 was the list from brief_list.
const CACHE = 3

// CHAT_ONLY are the 对话 menu's models, which 0.1.9 could list
const CHAT_ONLY = ["快速", "专家"]

// rateIn finds the multiple the model menu shows for the model named label:
// its row is the one with that name, or that name and a badge ("Kimi K3
// 0.65x") when no other model has the longer name.
export function rateIn(menu, label, rows = []) {
  for (const r of menu ?? []) {
    const l = String(r?.label ?? "").trim()
    if (l === label) return Number(r.rate) || rateOf(r.lines)
  }
  for (const r of menu ?? []) {
    const l = String(r?.label ?? "").trim()
    if (l.startsWith(label + " ") && !rows.some((o) => o.label !== label && l.startsWith(o.label) && o.label.length > label.length))
      return Number(r.rate) || rateOf([l.slice(label.length), ...(r.lines ?? [])])
  }
  return 0
}

export class DoubaoError extends Error {
  constructor(message, code, extra = {}) {
    super(message)
    Object.assign(this, { code }, extra)
  }
}

// actedError is the answer when Doubao's agent did something itself (what)
// instead of only writing.
export const actedError = (what) =>
  new DoubaoError(`豆包的智能体没有只回复文字，而是开始自己动手（${what}），任务已停止，这次回复没有采用。`, "doubao_acted", { status: 502 })

// Doubao drives the app. One request runs at a time: there is one window.
// queryWait is how long a check-in waits for the app's own first call after a
// window that has only just opened: a cold launch here took 6.4s from the
// window answering to its first request, so 8s had little room, and magpie
// gives a check-in 25s.
export class Doubao {
  // settle is how long the mode button must keep naming something other
  // than the cloud, after the message is sent and while no message of the
  // task says where it runs, before the task counts as gone from 云电脑.
  constructor({ app, openPage = Page.open, poll = 150, pollMax = 900, evalTimeout = 15000, checkinTtl = 60000, idle = 180000, total = 900000, fresh = 6 * 60 * 60 * 1000, sessionAge = SESSION_AGE, pageWait = 20000, queryWait = 15000, settle = 5000, fetch = globalThis.fetch } = {}) {
    if (!app) {
      const c = choose()
      app = new App({ binary: c.binary, dataDir: c.dataDir, owns })
    }
    this.app = app
    Object.assign(this, { openPage, poll, pollMax, evalTimeout, checkinTtl, idle, total, fresh, sessionAge, queryWait, settle, fetch, pageWait })
    this.checkinResult = null
    this.checkinUntil = 0
    this.checkinFlight = null
    this.missAt = 0
    this.readAt = 0
    this.cacheFile = this.app?.dataDir ? path.join(this.app.dataDir, "models.json") : ""
    this.sessionFile = this.app?.dataDir ? path.join(this.app.dataDir, "replay.json") : ""
    this.table = null
    this.tableAt = 0
    this.page = null
    this.queue = Promise.resolve()
  }

  // modelList is what the plugin offers: the list read last time, or the
  // fallback before it has ever been read. It never opens the app — the
  // list is read by discover(), on sign-in and on a stale request. A
  // models.json older than CACHE is not used: up to 0.1.9 it could hold the
  // 对话 menu's 快速 and 专家, so it is read again.
  modelList() {
    if (this.table) return this.table
    try {
      const d = JSON.parse(fs.readFileSync(this.cacheFile, "utf8"))
      if (d?.v === CACHE && d?.models && typeof d.at === "number" && Object.keys(d.models).length) {
        this.table = d.models
        this.tableAt = d.at
        return this.table
      }
      // an older one keeps its models, less the 对话 menu's, until the
      // next read (#1117: a model picked from it was dropped when an
      // update made it unreadable); it counts as never read
      const old = Object.fromEntries(Object.entries(d?.models ?? {}).filter(([, m]) => m?.label && !CHAT_ONLY.includes(m.label)))
      if (Object.keys(old).length) {
        this.table = old
        this.tableAt = 0
        return this.table
      }
    } catch {}
    this.table = { ...MODELS }
    this.tableAt = 0
    return this.table
  }

  stale() {
    this.modelList()
    return !this.tableAt || Date.now() - this.tableAt > this.fresh
  }

  #save(table) {
    this.table = table
    this.tableAt = Date.now()
    if (!this.cacheFile) return
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true })
      const tmp = this.cacheFile + ".tmp"
      fs.writeFileSync(tmp, JSON.stringify({ v: CACHE, at: this.tableAt, models: table }, null, 1))
      fs.renameSync(tmp, this.cacheFile)
    } catch {}
  }

  // discover reads the models Doubao's 工作任务 offers and keeps them. It
  // asks Doubao's own list first (LIST), the one the page builds its menu
  // from. When that can't be read it reads the model menu of a new work
  // task: the page may sit on a 对话 page, whose menu (快速, 专家) is
  // another list. Nothing is sent, so no task runs. inTask says the page is
  // on a new work task already (ask), so its menu is read too, for the
  // multiple each model costs, which only the menu shows.
  async discover({ signal, inTask = false, launch = true } = {}) {
    const page = await this.connect(signal, { launch })
    const old = this.modelList()
    let rows = null
    try { rows = listOf(await page.eval(LIST)) } catch {}
    // the list sends a model's tags whole, so a model it gives tags but no
    // rate in (小额免费) has none, and the rate it showed before is not kept
    // (#1798). The menu can still miss a row, so from it the earlier rate is
    // the best answer there is.
    const saidNoRate = new Set((rows ?? []).filter((r) => r.lines?.length).map((r) => String(r.label ?? "").trim()))
    let menu = null
    if (!rows || inTask) {
      if (!inTask) {
        const why = await page.eval(NEW_TASK)
        if (why) throw new DoubaoError("豆包读取模型列表失败：" + why, "doubao_ui")
      }
      const listed = await page.eval(MENU)
      const read = listed?.error === "trusted" ? await readMenuAt(page) : listed
      if (read?.error && !rows) throw new DoubaoError("豆包读取模型列表失败：" + read.error, "doubao_ui")
      menu = read?.rows ?? null
    }
    if (!rows) rows = menu
    else if (menu) rows = rows.map((r) => ({ ...r, rate: rateIn(menu, r.label, rows) }))
    const table = tableFrom(rows)
    // a model whose multiple the menu didn't show this time keeps the one
    // it showed before
    for (const m of Object.values(table)) {
      if (saidNoRate.has(m.label)) continue
      const was = Object.values(old).find((o) => o?.label === m.label)
      if (!(m.rate > 0) && was?.rate > 0) m.rate = was.rate
    }
    this.#save(table)
    return table
  }

  // ensureList reads the menu once when it has never been read, for an
  // account that signed in before the plugin read menus (or whose sign-in
  // read failed): without it the list stays at the three built-in models
  // until the first request. It reads it only from a window already open:
  // a model list is no reason to bring Doubao up (#1117), so a closed one
  // is read on the next request. A failed read is tried again after a
  // minute. It queues behind a running ask.
  async ensureList({ signal } = {}) {
    this.modelList()
    if (this.tableAt || !this.app?.running || !this.cacheFile) return
    if (Date.now() - this.readAt < 60000) return
    this.readAt = Date.now()
    const run = this.queue.then(() => this.tableAt || this.discover({ signal, launch: false }))
    this.queue = run.catch(() => {})
    try { await run } catch {}
  }

  // known says whether Doubao offers model. A model the list read last
  // doesn't have sends the plugin back to the menu at once (Doubao adds
  // models between reads, #1048), at most once a minute, so a client
  // asking for a name Doubao never had doesn't open the menu each time.
  // The read waits its turn behind a running ask: both press the same
  // controls.
  async known(model, { signal } = {}) {
    if (lookup(this.modelList(), model)) return true
    if (!this.app?.start || Date.now() - this.missAt < 60000) return false
    this.missAt = Date.now()
    const run = this.queue.then(() => this.discover({ signal }))
    this.queue = run.catch(() => {})
    try { await run } catch { return false }
    return !!lookup(this.modelList(), model)
  }

  // #kept is the session the app's page handed over the last time it was
  // open: the query and the cookie a read-outside-the-window asks with. A
  // file without either is no session (an older one, or a half-written one),
  // and neither is one older than sessionAge: its cookies and its query are
  // the ones the app had weeks ago. Whatever the file holds, only the
  // sign-in cookie is used (a file kept before it was reduced still has 25).
  #kept() {
    try {
      const d = JSON.parse(fs.readFileSync(this.sessionFile, "utf8"))
      const cookie = onlySignIn(d?.cookie)
      if (cookie && d?.query && typeof d.at === "number" && Date.now() - d.at <= this.sessionAge) return { ...d, cookie }
    } catch {}
    return null
  }

  // #drop forgets the kept session: Doubao refused it (401/403) or it went
  // stale, so sending it again would only ask a second time with a session
  // that is known not to work.
  #drop() {
    try { fs.unlinkSync(this.sessionFile) } catch {}
  }

  // #keep writes down what the open page can give, so a quota read or a
  // check-in still asks as this account after the window closes. A page that
  // has made no call of its own has no query yet (commonQueryOwn is ""), and
  // a session without one is not kept: replaying it would lift a check-in's
  // `complete` for nothing. Only the sign-in cookie is kept (SIGN_IN), and the
  // file is written where only this user can read it (0o600) through a temp
  // file and a rename, as models.json is.
  async #keep(page) {
    if (!this.sessionFile) return
    try {
      const s = await page.eval(SESSION)
      if (!s?.query) return
      const { cookies = [] } = await page.call("Network.getCookies", { urls: ["https://www.doubao.com/"] })
      const cookie = onlySignIn(cookies
        .filter((c) => String(c?.domain ?? "").endsWith("doubao.com"))
        .map((c) => `${c.name}=${c.value}`)
        .join("; "))
      if (!cookie) return
      fs.mkdirSync(path.dirname(this.sessionFile), { recursive: true })
      const tmp = this.sessionFile + ".tmp"
      // a tmp left by a crashed write would keep its own mode through the
      // rename, so it goes first, and "wx" keeps anything else from writing
      // into ours between the two calls
      fs.rmSync(tmp, { force: true })
      fs.writeFileSync(tmp, JSON.stringify({ query: s.query, cookie, ua: s.ua ?? "", uaData: s.uaData ?? null, at: Date.now() }), { mode: 0o600, flag: "wx" })
      fs.renameSync(tmp, this.sessionFile)
    } catch {}
  }

  // #window is the app's chat page, or the error a read that needs one would
  // raise when no window is open — kept so that a read with nothing to
  // replay from still says what it always said.
  async #window(signal) {
    if (this.page && !this.page.closed) return { page: this.page }
    if (!this.app?.start) return { error: new DoubaoError("没有找到豆包。", "app_missing") }
    if (this.app.dataDir && !fs.existsSync(this.app.dataDir)) return { error: new DoubaoError("还没有登录过豆包工作窗口。", "doubao_signin") }
    try { return { page: await this.connect(signal, { launch: false }) } } catch (error) { return { error } }
  }

  // quota reads the plan's allowance through the app's page, from a window
  // already open only: a usage read never brings Doubao up (#1117). With the
  // window closed it asks from here with the kept session (replayOf), so the
  // allowance of an app nobody opened is still this account's. A session
  // Doubao turns down is dropped, so it is not sent on every later poll.
  async quota({ signal } = {}) {
    const { page, error } = await this.#window(signal)
    if (page) {
      const read = await page.eval(QUOTA)
      await this.#keep(page)
      return read
    }
    const kept = this.#kept()
    if (kept) {
      const got = await quotaReplay(kept, this.fetch)
      if (replayGone(got)) this.#drop()
      return got
    }
    throw error
  }

  // checkin presses Doubao's daily 签到 through the app's page, from a
  // window already open only, as quota reads: a check-in never brings
  // Doubao up (#1117). With the window closed it presses it from here (as a
  // closed window's own `complete` session, the page having made a call of
  // its own when the session was kept).
  //
  // A check-in is asked once at a time, and a day that is in is remembered for
  // checkinTtl: magpie's panel and a second window ask the same question, and
  // the press is idempotent but the two reads around it are requests Doubao
  // did not need. Only a day that is in is remembered — a failure is not, so
  // it can be tried again at once. The shared run carries no caller's signal:
  // a press already sent is not cut in half by the client that asked for it
  // going away, and its calls have a deadline of their own
  // (CHECKIN_CALL_TIMEOUT).
  async checkin({ signal } = {}) {
    if (this.checkinUntil > Date.now()) return this.checkinResult
    if (!this.checkinFlight) {
      const run = this.#checkinOnce()
        .then((got) => {
          if (got?.outcome === "claimed" || got?.outcome === "done") {
            this.checkinResult = got
            this.checkinUntil = Date.now() + this.checkinTtl
          }
          return got
        })
        .finally(() => { this.checkinFlight = null })
      // a run no caller is waiting on any more has still to answer: its
      // rejection is the caller's to see, not the process's
      run.catch(() => {})
      this.checkinFlight = run
    }
    return awaitOr(this.checkinFlight, signal)
  }

  // #checkinOnce is one check-in: through the app's page when the window is
  // open, from the kept session when it is not.
  async #checkinOnce({ signal } = {}) {
    const { page, error } = await this.#window(signal)
    if (page) {
      // a window that has only just opened has made no call of its own yet, and
      // the query the page can build alone lacks runtime_version, which the
      // campaign's detail needs to answer for this account: wait a moment for
      // the app's first call, and say `complete` when there was one
      const complete = await this.#ownQuery(page, signal)
      const got = await checkinOf((p, body) => page.eval(ALICE(p, body)), { complete })
      await this.#keep(page)
      return got
    }
    const kept = this.#kept()
    if (kept) {
      // a refusal anywhere in the check-in (the detail's or the press's) drops
      // a session Doubao no longer takes, even when checkinOf raises on it
      let gone = false
      const call = async (p, b) => {
        const got = await replayOf(kept, this.fetch)(p, b)
        if (replayGone(got)) gone = true
        return got
      }
      try { return await checkinOf(call, {}) } finally { if (gone) this.#drop() }
    }
    throw error
  }

  // #ownQuery waits up to queryWait for the page to make a call of its own
  // (OWN_QUERY), and says whether it did. A document being replaced by a
  // navigation is not an error here: the next look finds the new one.
  async #ownQuery(page, signal) {
    for (const until = Date.now() + this.queryWait; ; ) {
      try { if (await page.eval(OWN_QUERY)) return true } catch {}
      if (Date.now() >= until) return false
      await sleep(Math.min(250, Math.max(0, until - Date.now())), signal)
    }
  }

  // connect gives the page of the app's chat window, starting the app
  // when launch says so; without it a closed app is the app_closed error
  async connect(signal, { launch = true } = {}) {
    if (this.page && !this.page.closed) return this.page
    let port
    if (launch) port = await this.app.start({ signal })
    else {
      port = this.app?.running ? await this.app.running() : 0
      if (!port) throw new DoubaoError("豆包工作窗口没有打开：额度和模型列表在它打开时读取，下一次请求会打开它。", "app_closed")
    }
    this.page = await this.openPage(port, (t) => isChat(t.url))
    if (!this.page) throw new DoubaoError("豆包的对话窗口没有打开。请在豆包里打开一个对话窗口后再试。", "doubao_no_window")
    return this.page
  }

  async state(signal) {
    const page = await this.connect(signal)
    return page.eval(STATE)
  }

  // waitSignedIn opens the app and waits until the user has signed in to
  // it, for a first sign-in.
  async waitSignedIn({ timeout = 300000, signal } = {}) {
    const until = Date.now() + timeout
    for (;;) {
      let s
      // the app not starting is said at once; a window still loading is
      // waited for
      try { s = await this.state(signal) } catch (e) { if (String(e?.code ?? "").startsWith("app_") || signal?.aborted) throw e; s = null }
      if (s?.signedIn && s.name) return s
      if (Date.now() > until) return null
      await sleep(1500, signal)
    }
  }

  // ask runs one prompt in a new task. onUpdate gets each new read of the
  // reply ({text, reasoning}); it returns the finished read.
  ask(prompt, opts = {}) {
    const run = this.queue.then(() => this.#ask(prompt, opts))
    this.queue = run.catch(() => {})
    return run
  }

  // draw asks a new task for n pictures (drawPrompt) and gives the URLs
  // of what it drew, at full size. The task runs on the default model, as
  // the agent only calls Doubao's image tool (Seedream).
  async draw({ prompt, n = 1, size = "", signal } = {}) {
    const r = await this.ask(drawPrompt({ prompt, n, size }), { model: "auto", signal, images: true })
    return { images: r.images.slice(0, Math.min(Math.max(1, Math.floor(Number(n)) || 1), IMAGES_MAX)), text: r.text }
  }

  // reload loads the chat page again: a running app keeps the model menu
  // it loaded when it started, and Doubao adds models in between.
  async #reload(page, signal) {
    await page.call("Page.reload", { ignoreCache: true })
    for (const until = Date.now() + 30000; Date.now() < until; ) {
      await sleep(500, signal)
      let s
      try { s = await page.eval(STATE) } catch { continue }
      if (s?.input) return
    }
    throw new DoubaoError("豆包的页面重新加载后没有打开。", "doubao_ui")
  }

  // #loaded reads the page's state once it says who is signed in. A window
  // that has just started has no sidebar yet, and that was read as signed
  // out (#3252). One that shows 登录 is asked again for a moment only.
  async #loaded(page, signal) {
    const from = Date.now()
    for (;;) {
      const s = await page.eval(STATE)
      if (s.signedIn || Date.now() - from >= (s.out ? this.pageWait / 10 : this.pageWait)) return s
      await sleep(Math.min(500, this.pageWait / 10), signal)
    }
  }

  // effort is the client's reasoning_effort ("low" ... "max"); "" is the
  // model's own default.
  async #ask(prompt, { model = "auto", effort = "", signal, onUpdate = () => {}, images = false }) {
    signal?.throwIfAborted()
    const page = await this.connect(signal)
    const s = await this.#loaded(page, signal)
    if (!s.signedIn) throw new DoubaoError("豆包没有登录。请在 magpie 里重新登录豆包工作。", "doubao_signed_out", { signIn: "expired" })
    const step = async (expr, what) => {
      const why = await page.eval(expr)
      if (why) throw new DoubaoError(`豆包${what}失败：${why}`, "doubao_ui")
    }
    await step(NEW_TASK, "新建任务")
    await step(CLOUD, "切换到云电脑")
    // refresh the list while here when it has not been read for a while
    if (this.cacheFile && this.stale()) { try { await this.discover({ signal, inTask: true }) } catch {} }
    const table = this.modelList()
    const m = lookup(table, model) ?? table.auto ?? MODELS.auto
    const label = m.label
    const pick = async () => {
      const picked = await page.eval(pickModel(label))
      return picked === "trusted" ? pickModelAt(page, label) : picked
    }
    let picked = await pick()
    if (/^no .* in the model menu$/.test(picked)) {
      // the list has it and the menu doesn't: the menu is the one the page
      // loaded with, older than the list. Load the page again, once.
      await this.#reload(page, signal)
      await step(NEW_TASK, "新建任务")
      await step(CLOUD, "切换到云电脑")
      picked = await pick()
    }
    if (picked === "upgrade") throw new DoubaoError(`${label} 需要升级豆包会员。`, "doubao_upgrade", { status: 403 })
    if (picked) throw new DoubaoError(`豆包选择模型失败：${picked}`, "doubao_ui")
    // no effort asked: the model's own default, not the level the last
    // request left the app on (the app keeps that)
    const level = effortFor(effort, m.efforts) || (m.efforts?.includes(m.effort) ? levelOf(m.effort) || m.effort : "")
    if (level) {
      const why = await page.eval(EFFORT(level))
      const failed = why === "trusted" ? await effortAt(page, level) : why
      if (failed) throw new DoubaoError(`豆包设置推理强度失败：${failed}`, "doubao_ui")
    }
    const n = await page.eval(fill(prompt))
    if (n === -2) throw new DoubaoError("写入内容后，豆包输入框里的云电脑标记不见了，没有发送。", "doubao_ui")
    if (n < 0) throw new DoubaoError("豆包的输入框没有找到。", "doubao_ui")
    signal?.throwIfAborted()
    // the send button, as a person sends; Enter when there is none. Enter
    // alone was seen not to send while a menu of the page stayed open.
    if (!(await page.eval(SEND))) await page.key("Enter", { keyCode: 13, text: "\r" })
    // a task left running goes on without anyone reading it, and Doubao's
    // agent can act in it: whatever ends the read before the reply did
    // (an abort, a timeout, an agent that acts) stops the task too
    let done = false
    try {
      return await this.#follow(page, signal, onUpdate, () => (done = true), images)
    } finally {
      if (!done) { try { await page.eval(STOP) } catch {} }
    }
  }

  // drawing is a task asked for pictures: what it drew is its answer, and
  // an agent that goes on to act after drawing is stopped (by #ask, as the
  // task isn't finished) with the pictures kept.
  //
  // Where the task runs is what its messages say (READ's runtime, see
  // RUNTIME). The mode button's label can name 本地电脑 for a moment while
  // the task runs on 云电脑 (#1908: computer_type "cloud",
  // is_local_computer_on 0, the label read 本地电脑, and the picture Doubao
  // drew and charged for was thrown away), so the label counts only when no
  // message says, after the message was sent, and once it has named
  // something other than the cloud for settle.
  async #follow(page, signal, onUpdate, finished, drawing = false) {
    let last = null
    let changed = Date.now()
    const start = Date.now()
    let away = 0
    // a page that is navigating, or a renderer busy with a long task, answers
    // no read for a moment: that is not the end of the reply, so the read is
    // tried again — with the reply's own deadlines still counting, and with a
    // slower poll while it keeps failing, so a reloading page is not hammered
    let wait = this.poll
    for (let sent = false; ; ) {
      await sleep(wait, signal)
      let r
      try {
        r = await page.eval(READ, { signal, timeout: this.evalTimeout })
      } catch (e) {
        if (signal?.aborted) throw e
        wait = Math.min(this.pollMax, Math.max(this.poll, wait * 2))
        if (Date.now() - changed > this.idle) throw new DoubaoError("豆包的回复停了三分钟。", "doubao_timeout", { status: 504 })
        if (Date.now() - start > this.total) throw new DoubaoError("豆包的回复超过了 15 分钟。", "doubao_timeout", { status: 504 })
        continue
      }
      if (!r || typeof r !== "object") {
        wait = Math.min(this.pollMax, Math.max(this.poll, wait * 2))
        if (Date.now() - changed > this.idle) throw new DoubaoError("豆包的回复停了三分钟。", "doubao_timeout", { status: 504 })
        if (Date.now() - start > this.total) throw new DoubaoError("豆包的回复超过了 15 分钟。", "doubao_timeout", { status: 504 })
        continue
      }
      const runtime = r.runtime || ""
      if (runtime || !sent || !local(r.mode)) away = 0
      else away ||= Date.now()
      const left = runtime === "local" || (!!away && Date.now() - away >= this.settle)
      if (r.acts?.length || left) {
        if (drawing && r.images?.length) return r
        const what = r.acts?.length ? r.acts.join("、") : `切到了${local(r.mode) ? r.mode : "本地电脑"}`
        throw actedError(what)
      }
      if (!sent) {
        if (r.sends > 0) sent = true
        else if (Date.now() - start > 15000) throw new DoubaoError("豆包没有发出这条消息。", "doubao_ui")
        else continue
      }
      if (!r.reply) {
        if (Date.now() - start > 120000) throw new DoubaoError("豆包两分钟没有回复。", "doubao_timeout", { status: 504 })
        continue
      }
      if (!last || r.text !== last.text || r.reasoning !== last.reasoning || r.images?.length !== last.images?.length) {
        changed = Date.now()
        onUpdate(r)
        // a reply that is growing is read as fast as the page renders it
        wait = this.poll
      } else {
        // a reply that has gone quiet is read less often: a poll costs a DevTools
        // round trip, and waiting costs nothing
        wait = Math.min(this.pollMax, Math.max(this.poll, Math.round(wait * 1.5)))
      }
      last = r
      if (r.finished) {
        finished()
        const spent = spentNotice(r.text)
        if (spent) throw spentError(spent)
        if (drawing && !r.images?.length) {
          const said = r.text.trim().slice(0, 300)
          const why = r.refused ? "豆包拒绝了这次生图" : "豆包这次没有生成图片"
          throw new DoubaoError(said ? `${why}：${said}` : `${why}。`, "doubao_no_image", { status: r.refused ? 400 : 502 })
        }
        if (!r.text && !r.reasoning && (r.error || !/^succeed/i.test(r.reason || "succeed")))
          throw new DoubaoError(`豆包没有回复（${r.status || r.reason || r.error || "unknown"}）`, "doubao_failed", { status: 502 })
        return r
      }
      if (Date.now() - changed > this.idle) throw new DoubaoError("豆包的回复停了三分钟。", "doubao_timeout", { status: 504 })
      if (Date.now() - start > this.total) throw new DoubaoError("豆包的回复超过了 15 分钟。", "doubao_timeout", { status: 504 })
    }
  }
}
