import { afterEach, beforeEach, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { KEY_ENV, applyKey, applyModel, filesIn, pathsFor, revertKey, startBridge, sync, wanted, zycodeHome } from "./bridge.mjs"
import { agent, connect } from "./zycode.agent.js"

const gateway = { url: "http://127.0.0.1:3425", v1: "http://127.0.0.1:3425/v1", key: "magpie-zycode" }

// What magpie writes to its file for this agent: the model, then connect's keys
const envText = (model, extra = "") =>
  `${extra}MAGPIE_ZYCODE_MODEL=${model}\nMAGPIE_ZYCODE_API_KEY=magpie-zycode\n# magpie: points at magpie's local gateway\nMAGPIE_ZYCODE_BASE_URL=${gateway.v1}\n`

// A real-looking agent.toml: comments, unknown keys, a multi-line string
// that holds a line that looks like a header, and tables after [model].
const user = `# my zycode
permission = "ask" # ask | auto | always-approve
thinking_level = "off"
future_key = { nested = [1, 2, 3] }

[model]
provider = "deepseek"   # my own provider
id = "deepseek-ai/DeepSeek-V4-Flash"
base_url = "https://api.example.com/v1"
api_key_env = "REAL_LLM_API_KEY"
reasoning = true
unknown_model_key = "keep"

[[models]]
id = "deepseek-ai/DeepSeek-V4-Pro"

[prompt]
append_system_prompt = """
[model]
id = "not a header"
"""

[skills]
paths = [
  "~/.pi-python/skills",
  ".pi/skills",
]
`

// root is the user's home folder; zycode's home in it is ~/.zycode, made
// as zycode makes it, unless a test says otherwise
let root
let p
let home
let f
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-zycode-"))
  p = pathsFor(root, {})
  home = path.join(root, ".zycode")
  fs.mkdirSync(home)
  f = filesIn(home)
  f.state = p.state
  fs.mkdirSync(path.dirname(p.control), { recursive: true })
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const put = (file, text) => fs.writeFileSync(file, text)
const get = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null)
const pick = (model, extra) => put(p.control, envText(model, extra))
const off = (extra = "") => put(p.control, extra)

test("names zycode, and magpie writes to a file outside zycode's home", () => {
  expect(agent).toMatchObject({ id: "zycode", name: "zycode", config: "~/.config/magpie-zycode/connection.env", model: "MAGPIE_ZYCODE_MODEL" })
  expect(agent.dir).toBe("~/.zycode")
  expect(p.control).toBe(path.join(root, ".config", "magpie-zycode", "connection.env"))
  expect(p.state).toBe(path.join(root, ".config", "magpie-zycode", "state.json"))
})

test("connect gives zycode the gateway and its own key", () => {
  const out = connect({ gateway, model: { id: "deepseek/pro" }, models: [], agent: { id: "zycode", config: "/home/u/.pi-python/local.env" } })
  expect(out).toEqual({ MAGPIE_ZYCODE_API_KEY: "magpie-zycode", MAGPIE_ZYCODE_BASE_URL: "http://127.0.0.1:3425/v1" })
  expect(Object.keys(out)).toContain(KEY_ENV)
})

test("declares a plain agent package with a host part and no dependencies", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  expect(pkg.name).toBe("@magpie-community/agent-zycode")
  expect(pkg.magpie.agent).toBe("./zycode.agent.js")
  expect(pkg.main).toBe("./index.mjs")
  expect(pkg.dependencies).toBeUndefined()
  expect(pkg.scripts).toBeUndefined()
  for (const f of ["zycode.agent.js", "index.mjs", "bridge.mjs", "README.md"]) expect(pkg.files).toContain(f)
})

test("reads what magpie wrote, as zycode reads local.env", () => {
  expect(wanted(envText("deepseek/pro"))).toEqual({ model: "deepseek/pro", url: gateway.v1, key: "magpie-zycode" })
  expect(wanted(`export MAGPIE_ZYCODE_MODEL="a/b"\nMAGPIE_ZYCODE_API_KEY='k'\nMAGPIE_ZYCODE_BASE_URL=http://localhost:3425/v1\n`)).toEqual({ model: "a/b", url: "http://localhost:3425/v1", key: "k" })
  expect(wanted("")).toBeNull()
  expect(wanted(null)).toBeNull()
  expect(wanted("MAGPIE_ZYCODE_MODEL=a/b\nMAGPIE_ZYCODE_API_KEY=k\n")).toBeNull()
  expect(() => wanted("MAGPIE_ZYCODE_MODEL=a\nMAGPIE_ZYCODE_API_KEY=a key\nMAGPIE_ZYCODE_BASE_URL=http://127.0.0.1:3425/v1\n")).toThrow()
  expect(() => wanted("MAGPIE_ZYCODE_MODEL=a\nMAGPIE_ZYCODE_API_KEY=k#1\nMAGPIE_ZYCODE_BASE_URL=http://127.0.0.1:3425/v1\n")).toThrow()
  expect(() => wanted("MAGPIE_ZYCODE_MODEL=a\nMAGPIE_ZYCODE_API_KEY=k\nMAGPIE_ZYCODE_BASE_URL=ftp://127.0.0.1:3425/v1\n")).toThrow()
  expect(() => wanted("MAGPIE_ZYCODE_MODEL=a\nMAGPIE_ZYCODE_API_KEY=k\nMAGPIE_ZYCODE_BASE_URL=not a url\n")).toThrow()
  expect(() => wanted("MAGPIE_ZYCODE_MODEL=a\nMAGPIE_ZYCODE_API_KEY=k\nMAGPIE_ZYCODE_BASE_URL=http://user:pass@127.0.0.1:3425/v1\n")).toThrow()
})

test("connect: a home with no agent.toml and no local.env gets both, and disconnect removes them", () => {
  pick("deepseek/pro")
  expect(sync(p)).toBe("connected")
  expect(get(f.toml)).toBe(
    `[model]\nprovider = "openai"\nid = "deepseek/pro"\nbase_url = "http://127.0.0.1:3425/v1"\napi_key_env = "MAGPIE_ZYCODE_API_KEY"\n`,
  )
  expect(get(f.env)).toBe("MAGPIE_ZYCODE_API_KEY=magpie-zycode\n")
  off()
  expect(sync(p)).toBe("disconnected")
  expect(get(f.toml)).toBeNull()
  expect(get(f.env)).toBeNull()
  expect(get(p.state)).toBeNull()
  expect(fs.readdirSync(home)).toEqual([])
})

test("connect: replaces the four keys of [model] and keeps every other line", () => {
  put(f.toml, user)
  pick("deepseek/pro")
  sync(p)
  const out = get(f.toml)
  expect(out).toBe(
    user
      .replace(/^provider = .*$/m, 'provider = "openai"')
      .replace(/^id = "deepseek-ai\/DeepSeek-V4-Flash"$/m, 'id = "deepseek/pro"')
      .replace(/^base_url = .*$/m, 'base_url = "http://127.0.0.1:3425/v1"')
      .replace(/^api_key_env = .*$/m, 'api_key_env = "MAGPIE_ZYCODE_API_KEY"'),
  )
  // the unknown key, the comments, [[models]] and the string that holds "[model]" are all still there
  for (const kept of ["# my zycode", "future_key = { nested = [1, 2, 3] }", 'unknown_model_key = "keep"', "reasoning = true", '[[models]]', '[model]\nid = "not a header"']) {
    expect(out).toContain(kept)
  }
})

test("switching the model changes only id, and disconnect still restores the first file", () => {
  put(f.toml, user)
  pick("deepseek/pro")
  sync(p)
  const first = get(f.toml)
  pick("codex/gpt-5.5")
  sync(p)
  const second = get(f.toml)
  expect(second).toBe(first.replace('id = "deepseek/pro"', 'id = "codex/gpt-5.5"'))
  pick("deepseek/pro")
  sync(p)
  expect(get(f.toml)).toBe(first)
  off()
  sync(p)
  expect(get(f.toml)).toBe(user)
})

test("disconnect restores the original file byte for byte, CRLF and a missing final newline included", () => {
  const crlf = user.replaceAll("\n", "\r\n").replace(/\r\n$/, "")
  put(f.toml, crlf)
  pick("a/b")
  sync(p)
  expect(get(f.toml)).not.toBe(crlf)
  expect(get(f.toml)).toContain('id = "a/b"\r\n')
  off()
  sync(p)
  expect(Buffer.from(get(f.toml))).toEqual(Buffer.from(crlf))
})

test("a file with no [model] table gets one at the end, and loses it again", () => {
  const plain = '# only a mode\npermission = "auto"\n\n[[models]]\nid = "x"'
  put(f.toml, plain)
  pick("a/b")
  sync(p)
  const out = get(f.toml)
  expect(out.startsWith(plain + "\n\n[model]\n")).toBe(true)
  off()
  sync(p)
  expect(get(f.toml)).toBe(plain)
})

test("a [model] table that lacks some keys gets them, and loses them again", () => {
  const partial = '[model]\nprovider = "openai"  # same as ours\nreasoning = false\n'
  put(f.toml, partial)
  pick("a/b")
  sync(p)
  const out = get(f.toml)
  expect(out).toContain('provider = "openai"  # same as ours\n')
  expect(out).toContain('id = "a/b"')
  expect(out).toContain("reasoning = false")
  off()
  sync(p)
  expect(get(f.toml)).toBe(partial)
})

test("a second pass with nothing new writes nothing", () => {
  put(f.toml, user)
  pick("a/b")
  sync(p)
  const before = fs.statSync(f.toml).mtimeMs
  const state = get(p.state)
  sync(p)
  expect(fs.statSync(f.toml).mtimeMs).toBe(before)
  expect(get(p.state)).toBe(state)
})

test("keeps the file's own mode, and makes the state file private", () => {
  if (process.platform === "win32") return
  put(f.toml, user)
  fs.chmodSync(f.toml, 0o640)
  pick("a/b")
  sync(p)
  expect(fs.statSync(f.toml).mode & 0o777).toBe(0o640)
  expect(fs.statSync(p.state).mode & 0o777).toBe(0o600)
})

test("an edit made while connected stays when magpie is switched off", () => {
  put(f.toml, user)
  pick("a/b")
  sync(p)
  // the user edits other lines and zycode --setup rewrites nothing of ours
  put(f.toml, get(f.toml).replace('permission = "ask"', 'permission = "auto"').replace('reasoning = true', 'reasoning = false'))
  off()
  sync(p)
  expect(get(f.toml)).toBe(user.replace('permission = "ask"', 'permission = "auto"').replace("reasoning = true", "reasoning = false"))
})

test("a [model] key the user changed while connected is not put back over their change", () => {
  put(f.toml, user)
  pick("a/b")
  sync(p)
  put(f.toml, get(f.toml).replace('id = "a/b"', 'id = "mine/own"'))
  off()
  sync(p)
  const out = get(f.toml)
  expect(out).toContain('id = "mine/own"')
  expect(out).toContain('provider = "deepseek"   # my own provider')
  expect(out).toContain('api_key_env = "REAL_LLM_API_KEY"')
})

test("a table magpie made, with an edit made after it, is removed down to that edit", () => {
  pick("a/b")
  sync(p)
  put(f.toml, `permission = "ask"\n\n` + get(f.toml))
  off()
  sync(p)
  expect(get(f.toml)).toBe('permission = "ask"\n\n')
})

test("a file that is gone while connected is not brought back", () => {
  put(f.toml, user)
  pick("a/b")
  sync(p)
  fs.rmSync(f.toml)
  off()
  sync(p)
  expect(get(f.toml)).toBeNull()
  expect(get(p.state)).toBeNull()
})

test("refuses layouts it cannot edit safely and writes nothing", () => {
  const bad = [
    'model = { id = "x" }\n',
    'model.id = "x"\n',
    '[model]\nid = "x"\n[model.extra]\na = 1\n',
    '[[model]]\nid = "x"\n',
    '[model]\nid = """\nx\n"""\n',
    '[model]\nid = "x"\nid = "y"\n',
    "[model\nid = 1\n",
    '[prompt]\nappend_system_prompt = """\nnever closed\n',
  ]
  for (const text of bad) {
    put(f.toml, text)
    pick("a/b")
    expect(() => sync(p)).toThrow()
    try { sync(p) } catch (e) { expect(e.refusal).toBe(true) }
    expect(get(f.toml)).toBe(text)
    expect(get(p.state)).toBeNull()
  }
})

test("refuses a symbolic link in place of agent.toml", () => {
  if (process.platform === "win32") return
  const real = path.join(root, "dotfiles-agent.toml")
  put(real, user)
  fs.symlinkSync(real, f.toml)
  pick("a/b")
  expect(() => sync(p)).toThrow()
  expect(get(real)).toBe(user)
  expect(fs.lstatSync(f.toml).isSymbolicLink()).toBe(true)
})

test("applyModel never changes a table it already matches", () => {
  const done = applyModel(user, { model: "a/b", url: gateway.v1 })
  expect(applyModel(done, { model: "a/b", url: gateway.v1 })).toBe(done)
})

test("the host part follows magpie's file: connect, switch, disconnect", () => {
  put(f.toml, user)
  const stop = startBridge(p, { interval: 20, onError: () => { throw new Error("bridge paused") } })
  const settle = (ok) => new Promise((resolve, reject) => {
    const t0 = Date.now()
    const look = () => (ok() ? resolve() : Date.now() - t0 > 3000 ? reject(new Error("timeout")) : setTimeout(look, 10))
    look()
  })
  return (async () => {
    try {
      pick("a/b")
      await settle(() => get(f.toml).includes('id = "a/b"'))
      pick("c/d")
      await settle(() => get(f.toml).includes('id = "c/d"'))
      off()
      await settle(() => get(f.toml) === user && get(p.state) === null)
    } finally {
      stop()
    }
  })()
})

// --- zycode's home (zycode 1.3.0) ------------------------------------------

test("finds zycode's home as zycode 1.3.0 does (zycode's own test cases)", () => {
  // testdata/home-dir-vectors.json is tests/conformance/home-dir-vectors.json
  // of zycode's repository (zy1233/pi-python 65ec070); its override cases are
  // for zycode's own --home argument, which the bridge has no use for
  const { vectors } = JSON.parse(fs.readFileSync(new URL("./testdata/home-dir-vectors.json", import.meta.url), "utf8"))
  const cases = vectors.filter((v) => v.override === null)
  expect(cases.length).toBeGreaterThan(10)
  for (const v of cases) {
    const user = fs.mkdtempSync(path.join(os.tmpdir(), "zycode-user-"))
    const abs = fs.mkdtempSync(path.join(os.tmpdir(), "zycode-abs-"))
    const sub = (s) => s.replaceAll("$ABS", abs)
    try {
      for (const d of v.existing_dirs) fs.mkdirSync(path.join(user, d), { recursive: true })
      for (const file of v.existing_files) fs.writeFileSync(path.join(user, file), "")
      const env = Object.fromEntries(Object.entries(v.env).filter(([, x]) => x !== null).map(([k, x]) => [k, sub(x)]))
      const want = v.expected_read.startsWith("$ABS") ? path.normalize(sub(v.expected_read)) : path.join(user, v.expected_read)
      const got = zycodeHome(user, env)
      expect({ id: v.id, path: path.normalize(got.path), source: got.source }).toEqual({ id: v.id, path: want, source: v.expected_source })
    } finally {
      fs.rmSync(user, { recursive: true, force: true })
      fs.rmSync(abs, { recursive: true, force: true })
    }
  }
})

test("a relative ZYCODE_HOME or PI_HOME is refused, since zycode reads it against its own folder", () => {
  expect(() => zycodeHome(root, { ZYCODE_HOME: "zy" })).toThrow(/ZYCODE_HOME/)
  expect(() => zycodeHome(root, { PI_HOME: "./p" })).toThrow(/PI_HOME/)
})

test("an install not yet moved: the bridge writes in ~/.pi-python and never makes ~/.zycode", () => {
  fs.rmSync(home, { recursive: true })
  const legacy = path.join(root, ".pi-python")
  fs.mkdirSync(legacy)
  const lf = filesIn(legacy)
  put(lf.toml, user)
  put(lf.env, "DEEPSEEK_API_KEY=sk-mine\n")
  pick("a/b")
  sync(p)
  expect(get(lf.toml)).toContain('id = "a/b"')
  expect(get(lf.env)).toBe("DEEPSEEK_API_KEY=sk-mine\nMAGPIE_ZYCODE_API_KEY=magpie-zycode\n")
  expect(fs.existsSync(home)).toBe(false)
  // the user's other keys are not copied into the state
  expect(get(p.state)).not.toContain("sk-mine")
  off()
  sync(p)
  expect(get(lf.toml)).toBe(user)
  expect(get(lf.env)).toBe("DEEPSEEK_API_KEY=sk-mine\n")
  expect(fs.existsSync(home)).toBe(false)
})

test("a fresh install with no home yet: the bridge waits for zycode to make ~/.zycode", () => {
  fs.rmSync(home, { recursive: true })
  pick("a/b")
  expect(() => sync(p)).toThrow(/not there yet/)
  expect(fs.existsSync(home)).toBe(false)
  expect(fs.existsSync(path.join(root, ".pi-python"))).toBe(false)
  expect(get(p.state)).toBeNull()
  fs.mkdirSync(home)
  expect(sync(p)).toBe("connected")
  expect(get(f.toml)).toContain('id = "a/b"')
})

test("ZYCODE_HOME and PI_HOME are followed", () => {
  const custom = path.join(root, "custom-z")
  fs.mkdirSync(custom)
  const q = pathsFor(root, { ZYCODE_HOME: "~/custom-z", PI_HOME: "~/custom-p" })
  pick("a/b")
  sync(q)
  expect(get(filesIn(custom).toml)).toContain('id = "a/b"')
  expect(get(f.toml)).toBeNull()
})

test("zycode migrate-home while connected: the old home is put back, the copy in the new one keeps the user's file", () => {
  fs.rmSync(home, { recursive: true })
  const legacy = path.join(root, ".pi-python")
  fs.mkdirSync(legacy)
  const lf = filesIn(legacy)
  put(lf.toml, user)
  put(lf.env, "DEEPSEEK_API_KEY=sk-mine\n")
  pick("a/b")
  sync(p)
  // what migrate-home does: copy the folder, keep the old one, leave a marker
  fs.cpSync(legacy, home, { recursive: true })
  put(path.join(home, ".migrated-from-pi-python"), "")
  sync(p)
  expect(get(lf.toml)).toBe(user)
  expect(get(lf.env)).toBe("DEEPSEEK_API_KEY=sk-mine\n")
  expect(get(f.toml)).toContain('id = "a/b"')
  expect(get(f.env)).toBe("DEEPSEEK_API_KEY=sk-mine\nMAGPIE_ZYCODE_API_KEY=magpie-zycode\n")
  expect(JSON.parse(get(p.state)).home).toBe(home)
  off()
  sync(p)
  expect(get(f.toml)).toBe(user)
  expect(get(f.env)).toBe("DEEPSEEK_API_KEY=sk-mine\n")
})

test("a home whose files are not a copy keeps its own originals when the bridge moves there", () => {
  const legacy = path.join(root, ".pi-python")
  fs.rmSync(home, { recursive: true })
  fs.mkdirSync(legacy)
  pick("a/b")
  sync(p)
  fs.mkdirSync(home)
  put(f.toml, '[model]\nid = "own"\n')
  put(f.env, "MAGPIE_ZYCODE_API_KEY=user-set\n")
  sync(p)
  expect(fs.readdirSync(legacy)).toEqual([])
  off()
  sync(p)
  expect(get(f.toml)).toBe('[model]\nid = "own"\n')
  expect(get(f.env)).toBe("MAGPIE_ZYCODE_API_KEY=user-set\n")
})

// --- the key line of local.env ---------------------------------------------

test("local.env: the first key line is set and put back as it was; the other lines are not touched", () => {
  const env = '# keys\nexport MAGPIE_ZYCODE_API_KEY="old"\nOTHER=1\nMAGPIE_ZYCODE_API_KEY=second\n'
  put(f.env, env)
  pick("a/b")
  sync(p)
  expect(get(f.env)).toBe("# keys\nMAGPIE_ZYCODE_API_KEY=magpie-zycode\nOTHER=1\nMAGPIE_ZYCODE_API_KEY=second\n")
  off()
  sync(p)
  expect(get(f.env)).toBe(env)
})

test("local.env: CRLF and a missing final newline come back byte for byte", () => {
  const env = "A=1\r\nB=2"
  put(f.env, env)
  pick("a/b")
  sync(p)
  expect(get(f.env)).toBe("A=1\r\nB=2\r\nMAGPIE_ZYCODE_API_KEY=magpie-zycode\r\n")
  pick("c/d")
  sync(p)
  off()
  sync(p)
  expect(Buffer.from(get(f.env))).toEqual(Buffer.from(env))
})

test("local.env: a key line the user changed while connected stays", () => {
  put(f.env, "A=1\n")
  pick("a/b")
  sync(p)
  put(f.env, get(f.env).replace("magpie-zycode", "theirs") + "B=2\n")
  off()
  sync(p)
  expect(get(f.env)).toBe("A=1\nMAGPIE_ZYCODE_API_KEY=theirs\nB=2\n")
})

test("applyKey and revertKey round trip", () => {
  for (const text of [null, "", "A=1", "A=1\n", "MAGPIE_ZYCODE_API_KEY=x\n", "A=1\r\nMAGPIE_ZYCODE_API_KEY=x"]) {
    const k = applyKey(text, "k1")
    expect(revertKey(k.text, { line: k.line, wrote: `${KEY_ENV}=k1`, created: text === null, tail: k.tail })).toBe(text)
  }
})

test("a second pass with nothing new writes neither file", () => {
  put(f.toml, user)
  put(f.env, "A=1\n")
  pick("a/b")
  sync(p)
  const times = [f.toml, f.env, p.state].map((x) => fs.statSync(x).mtimeMs)
  const state = get(p.state)
  sync(p)
  expect([f.toml, f.env, p.state].map((x) => fs.statSync(x).mtimeMs)).toEqual(times)
  expect(get(p.state)).toBe(state)
})

test("refuses a symbolic link in place of local.env", () => {
  if (process.platform === "win32") return
  const real = path.join(root, "dotfiles-local.env")
  put(real, "A=1\n")
  fs.symlinkSync(real, f.env)
  pick("a/b")
  expect(() => sync(p)).toThrow()
  expect(get(real)).toBe("A=1\n")
})

// --- from 0.1.0 --------------------------------------------------------------

test("0.1.0's lines and state in ~/.pi-python are taken out, and the new bridge takes over", () => {
  fs.rmSync(home, { recursive: true })
  const legacy = path.join(root, ".pi-python")
  fs.mkdirSync(legacy)
  const lf = filesIn(legacy)
  // what 0.1.0 left: magpie's three lines in local.env, agent.toml edited, its state
  const last = applyModel(user, { model: "old/model", url: gateway.v1 })
  put(lf.toml, last)
  put(lf.env, "DEEPSEEK_API_KEY=sk-mine\n" + envText("old/model"))
  put(path.join(legacy, ".magpie-zycode.json"), JSON.stringify({ version: 1, original: user, last }))
  pick("a/b")
  sync(p)
  expect(fs.existsSync(path.join(legacy, ".magpie-zycode.json"))).toBe(false)
  expect(get(lf.env)).toBe("DEEPSEEK_API_KEY=sk-mine\n# magpie: points at magpie's local gateway\nMAGPIE_ZYCODE_API_KEY=magpie-zycode\n")
  expect(get(lf.toml)).toBe(applyModel(user, { model: "a/b", url: gateway.v1 }))
  off()
  sync(p)
  expect(get(lf.toml)).toBe(user)
  expect(get(lf.env)).toBe("DEEPSEEK_API_KEY=sk-mine\n# magpie: points at magpie's local gateway\n")
})

test("0.1.0's state with magpie switched off: agent.toml is put back all the same", () => {
  const last = applyModel(null, { model: "old/model", url: gateway.v1 })
  put(f.toml, last)
  put(f.env, envText("old/model"))
  put(path.join(home, ".magpie-zycode.json"), JSON.stringify({ version: 1, original: null, last }))
  expect(sync(p)).toBe("disconnected")
  expect(fs.readdirSync(home).filter((n) => n !== ".migrated-from-pi-python")).toEqual(["local.env"])
  expect(get(f.env)).toBe("# magpie: points at magpie's local gateway\n")
})

test("the host part follows a move of zycode's home", () => {
  fs.rmSync(home, { recursive: true })
  const legacy = path.join(root, ".pi-python")
  fs.mkdirSync(legacy)
  put(filesIn(legacy).toml, user)
  const stop = startBridge(p, { interval: 20, onError: () => {} })
  const settle = (ok) => new Promise((resolve, reject) => {
    const t0 = Date.now()
    const look = () => (ok() ? resolve() : Date.now() - t0 > 3000 ? reject(new Error("timeout")) : setTimeout(look, 10))
    look()
  })
  return (async () => {
    try {
      pick("a/b")
      await settle(() => get(filesIn(legacy).toml)?.includes('id = "a/b"'))
      fs.cpSync(legacy, home, { recursive: true })
      await settle(() => get(filesIn(legacy).toml) === user && get(f.toml)?.includes('id = "a/b"'))
      off()
      await settle(() => get(f.toml) === user && get(p.state) === null)
    } finally {
      stop()
    }
  })()
})
