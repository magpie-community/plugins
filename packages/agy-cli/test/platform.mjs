import assert from "node:assert/strict"
import { test } from "node:test"
import { agyCandidates, agySpawnSpec, childEnv, childSpawn, spawnAgy, windowsMcpShim } from "../platform.mjs"
import { inAccount } from "../account.mjs"

test("Windows discovery considers exe/cmd/bat, Path and LOCALAPPDATA", () => {
  const candidates = agyCandidates({ Path: 'C:\\Program Files\\agy;D:\\tools', LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local' }, 'C:\\Users\\Test', 'win32')
  assert.deepEqual(candidates.slice(0, 3), ['C:\\Program Files\\agy\\agy.exe', 'C:\\Program Files\\agy\\agy.cmd', 'C:\\Program Files\\agy\\agy.bat'])
  assert.ok(candidates.includes('D:\\tools\\agy.cmd'))
  assert.ok(candidates.includes('C:\\Users\\Test\\AppData\\Local\\agy\\bin\\agy.exe'))
  assert.equal(agyCandidates({ AGY_PATH: 'C:\\custom\\agy.bat' }, 'C:\\Users\\Test', 'win32')[0], 'C:\\custom\\agy.bat')
})

test("POSIX discovery and direct executable arguments do not use a shell", () => {
  assert.deepEqual(agyCandidates({ PATH: '/usr/bin:/opt/bin' }, '/home/test', 'linux').slice(0, 2), ['/usr/bin/agy', '/opt/bin/agy'])
  for (const [file, platform] of [['/opt/agy', 'linux'], ['C:\\agy.exe', 'win32'], ['/opt/agy.cmd', 'linux']]) {
    const args = ['acp', '--add-dir', 'space & percent% quote"']
    assert.deepEqual(agySpawnSpec(file, args, platform), { file, args, options: {} })
  }
})

test("Windows batch wrappers use cmd explicitly and escape shell metacharacters", () => {
  for (const extension of ['cmd', 'bat', 'CMD']) {
    const spec = agySpawnSpec(`C:\\Program Files\\agy.${extension}`, ['acp', '--add-dir', 'C:\\a & b\\%NAME%!\\'], 'win32', { ComSpec: 'C:\\Windows\\System32\\cmd.exe' })
    assert.equal(spec.file, 'C:\\Windows\\System32\\cmd.exe')
    assert.deepEqual(spec.args.slice(0, 4), ['/d', '/v:off', '/s', '/c'])
    assert.equal(spec.options.windowsVerbatimArguments, true)
    assert.equal(spec.options.windowsHide, true)
    const command = spec.args.at(-1)
    assert.ok(command.includes('Program^ Files'))
    for (const character of ['&', '%', '!']) assert.ok(command.includes('^' + character), command)
    assert.ok(command.includes('b\\^%NAME^%^!\\\\'), command)
  }
})

test("batch invocation rejects command line breaks", () => {
  for (const value of ['bad\npath', 'bad\rpath', 'bad\0path']) {
    assert.throws(() => agySpawnSpec('agy.cmd', ['--add-dir', value], 'win32'), /line break or NUL/)
    assert.throws(() => agySpawnSpec(value + '.cmd', [], 'win32'), /line break or NUL/)
  }
})

test("nc.cmd quotes paths, escapes percent expansion and disables delayed expansion", () => {
  const script = windowsMcpShim('C:\\Program Files\\node.exe', 'C:\\user%name%!\\mcp-server.mjs')
  assert.equal(script, '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"C:\\Program Files\\node.exe" "C:\\user%%name%%!\\mcp-server.mjs"\r\n')
  assert.throws(() => windowsMcpShim('node.exe', 'bad"path'), /invalid Windows MCP shim path/)
})

test("npm cmd-shims escape metacharacters for the second expansion pass", () => {
  const spec = agySpawnSpec('C:\\project\\node_modules\\.bin\\agy.cmd', ['a & %NAME%!'], 'win32', {})
  for (const character of ['&', '%', '!']) assert.ok(spec.args.at(-1).includes('^^^' + character))
})

function captureSpawn(platform, inherited, callback) {
  const originalSpawn = childSpawn.spawn
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")
  const originalEnv = process.env
  const calls = []
  const child = {}
  try {
    Object.defineProperty(process, "platform", { ...platformDescriptor, value: platform })
    process.env = inherited
    childSpawn.spawn = (file, args, options) => {
      calls.push({ file, args, options })
      return child
    }
    callback(calls, child)
  } finally {
    childSpawn.spawn = originalSpawn
    process.env = originalEnv
    Object.defineProperty(process, "platform", platformDescriptor)
  }
}

// plugins#2747: the swap has to reach the plugin. Replacing
// childProcess.spawn never did, so the plugin spawned for real and the test
// failed with "Executable not found in $PATH" instead of asserting on the
// spawn. The plugin's children go through childSpawn, so a test replaces that.
test("the plugin's agy children go through the spawn a test replaces", () => {
  const original = childSpawn.spawn
  const calls = []
  const agy = process.platform === "win32" ? "C:\\agy.exe" : "/opt/agy"
  try {
    childSpawn.spawn = (file, args, options) => {
      calls.push({ file, args, options })
      return {}
    }
    spawnAgy(agy, ["--version"])
    assert.equal(calls.length, 1, "the plugin must not spawn for real once a test replaced its spawn")
    assert.equal(calls[0].file, agy)
    assert.deepEqual(calls[0].args, ["--version"])
  } finally {
    childSpawn.spawn = original
  }
})

for (const platform of ["win32", "linux", "darwin"]) {
  test(`spawnAgy hides windows and keeps a user-set update value on ${platform}`, () => {
    const parent = Object.freeze({ PATH: "parent-path", PARENT_ONLY: "kept", AGY_CLI_DISABLE_AUTO_UPDATE: "false" })
    captureSpawn(platform, parent, (calls, child) => {
      const file = platform === "win32" ? "C:\\Program Files\\Antigravity\\agy.exe" : "/opt/agy"
      const args = Object.freeze(["models", "space & percent% quote\""])
      const signal = new AbortController().signal
      const env = Object.freeze({ PATH: "caller-path", CALLER_ONLY: "kept", AGY_CLI_DISABLE_AUTO_UPDATE: "false" })
      const options = Object.freeze({ env, cwd: "workspace", stdio: ["ignore", "pipe", "pipe"], detached: true, windowsHide: false, signal })
      const before = structuredClone({ parent, env, args, options: { ...options, signal: undefined } })
      for (const supplied of [undefined, {}, { env: {} }, options]) {
        assert.equal(spawnAgy(file, args, supplied), child)
        const actual = calls.at(-1)
        assert.equal(actual.file, file)
        assert.equal(actual.args, args)
        assert.equal(actual.options.windowsHide, true, "spawnAgy must hide every child window")
        assert.equal(actual.options.env.AGY_CLI_DISABLE_AUTO_UPDATE, "false", "a value the user set is passed on as written")
        assert.equal(actual.options.env.PARENT_ONLY, "kept")
        assert.notEqual(actual.options.env, parent)
        assert.notEqual(actual.options.env, supplied?.env)
      }
      const actual = calls.at(-1).options
      for (const key of ["cwd", "stdio", "detached", "signal"]) assert.equal(actual[key], options[key])
      assert.equal(actual.env.PATH, "caller-path")
      assert.equal(actual.env.CALLER_ONLY, "kept")
      assert.deepEqual({ parent, env, args, options: { ...options, signal: undefined } }, before)
    })
  })
}

test("spawnAgy deduplicates Windows env aliases without losing caller PATH or MCP settings", () => {
  const parent = Object.freeze({ Path: "parent-path", path: "duplicate-parent", agy_cli_disable_auto_update: "false", PARENT_ONLY: "kept", Mixed: "parent" })
  const env = Object.freeze({ PATH: "shim;caller-path", AGY_CLI_DISABLE_AUTO_UPDATE: "false", Agy_Cli_Disable_Auto_Update: "false", MIXED: "caller", AGY_BRIDGE_CONTROL_PORT: "12345", AGY_BRIDGE_TOKEN: "fixture" })
  captureSpawn("win32", parent, calls => {
    spawnAgy("C:\\Program Files\\Antigravity\\agy.exe", [], { env, windowsHide: false })
    const actual = calls[0].options.env
    assert.deepEqual(Object.keys(actual).filter(key => /^path$/i.test(key)), ["PATH"])
    assert.equal(actual.PATH, "shim;caller-path")
    const update = Object.keys(actual).filter(key => /^agy_cli_disable_auto_update$/i.test(key))
    assert.equal(update.length, 1)
    assert.equal(actual[update[0]], "false")
    assert.equal(actual.MIXED, "caller")
    assert.equal(actual.Mixed, undefined)
    for (const key of ["AGY_BRIDGE_CONTROL_PORT", "AGY_BRIDGE_TOKEN"]) assert.equal(actual[key], env[key])
    assert.equal(parent.Path, "parent-path")
    assert.equal(parent.agy_cli_disable_auto_update, "false")
    assert.equal(env.Agy_Cli_Disable_Auto_Update, "false")
  })
})

for (const extension of ["cmd", "bat"]) {
  test(`spawnAgy preserves Windows .${extension} escaping and hides the window`, () => {
    const parent = Object.freeze({ ComSpec: "C:\\Windows\\System32\\cmd.exe", AGY_CLI_DISABLE_AUTO_UPDATE: "false" })
    captureSpawn("win32", parent, calls => {
      const file = `C:\\Program Files\\Antigravity & Tools\\agy.${extension}`
      const args = ["acp", "--add-dir", "C:\\space & percent% !\\"]
      const expected = agySpawnSpec(file, args, "win32", parent)
      spawnAgy(file, args, { windowsHide: false, windowsVerbatimArguments: false, env: { AGY_CLI_DISABLE_AUTO_UPDATE: "false" } })
      assert.equal(calls[0].file, expected.file)
      assert.deepEqual(calls[0].args, expected.args)
      assert.equal(calls[0].options.windowsVerbatimArguments, true)
      assert.equal(calls[0].options.windowsHide, true)
      assert.equal(calls[0].options.env.AGY_CLI_DISABLE_AUTO_UPDATE, "false")
    })
  })
}

test("with nothing set, the plugin's agy children run with auto-update off", () => {
  for (const platform of ["win32", "linux", "darwin"]) {
    captureSpawn(platform, Object.freeze({ PATH: "parent-path" }), calls => {
      spawnAgy(platform === "win32" ? "C:\\agy.exe" : "/opt/agy", [], { env: { CALLER_ONLY: "kept" } })
      assert.equal(calls[0].options.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true")
      assert.equal(calls[0].options.env.CALLER_ONLY, "kept")
    })
  }
})

test("childEnv keeps any user-set update value, in any case, from the parent or the caller", () => {
  for (const value of ["false", "0", "", "true"]) {
    assert.equal(childEnv({ AGY_CLI_DISABLE_AUTO_UPDATE: value }, {}, "linux").AGY_CLI_DISABLE_AUTO_UPDATE, value)
    assert.equal(childEnv({}, { AGY_CLI_DISABLE_AUTO_UPDATE: value }, "linux").AGY_CLI_DISABLE_AUTO_UPDATE, value)
  }
  const windows = childEnv({ agy_cli_disable_auto_update: "false" }, {}, "win32")
  assert.deepEqual(Object.keys(windows).filter(key => /^agy_cli_disable_auto_update$/i.test(key)), ["agy_cli_disable_auto_update"])
  assert.equal(childEnv({ PATH: "p" }, { X: undefined }, "linux").AGY_CLI_DISABLE_AUTO_UPDATE, "true")
  assert.equal("X" in childEnv({ PATH: "p" }, { X: undefined }, "linux"), false)
})

test("agy children default compaction to the native window without changing the parent", () => {
  for (const platform of ["win32", "linux", "darwin"]) {
    const parent = Object.freeze({ PATH: "parent-path" })
    captureSpawn(platform, parent, calls => {
      spawnAgy(platform === "win32" ? "C:\\agy.exe" : "/opt/agy", ["acp"])
      assert.equal(calls[0].options.env.AGY_CLI_AUTO_COMPACT_OVERRIDE, "100%")
      assert.equal(parent.AGY_CLI_AUTO_COMPACT_OVERRIDE, undefined)
    })
  }
})

test("compaction overrides from the parent or caller, including opt-out, are preserved", () => {
  for (const platform of ["win32", "linux", "darwin"]) {
    for (const value of ["", "100%", "80%", "512K", "1048576"]) {
      assert.equal(childEnv({ AGY_CLI_AUTO_COMPACT_OVERRIDE: value }, {}, platform).AGY_CLI_AUTO_COMPACT_OVERRIDE, value)
      assert.equal(childEnv({}, { AGY_CLI_AUTO_COMPACT_OVERRIDE: value }, platform).AGY_CLI_AUTO_COMPACT_OVERRIDE, value)
    }
  }
  const windows = childEnv({ agy_cli_auto_compact_override: "80%" }, {}, "win32")
  assert.deepEqual(Object.keys(windows).filter(key => /^agy_cli_auto_compact_override$/i.test(key)), ["agy_cli_auto_compact_override"])
  assert.equal(windows.agy_cli_auto_compact_override, "80%")
  const caller = childEnv({ agy_cli_auto_compact_override: "80%" }, { AGY_CLI_AUTO_COMPACT_OVERRIDE: "" }, "win32")
  assert.deepEqual(Object.keys(caller).filter(key => /^agy_cli_auto_compact_override$/i.test(key)), ["AGY_CLI_AUTO_COMPACT_OVERRIDE"])
  assert.equal(caller.AGY_CLI_AUTO_COMPACT_OVERRIDE, "")
})

// plugins#2164: agy installed with mise. An added account's agy runs with
// HOME in the account's home, so the mise shim agy is found as (and the
// shims agy itself starts) found no tools there: "mise ERROR agy is not a
// valid shim". The managers' folders stay where the user's own runs find
// them.
test("an account's agy finds the tool managers' folders under the real home (plugins#2164)", () => {
  const linux = inAccount("/acct", () => childEnv({ HOME: "/real", PATH: "/bin" }, {}, "linux"))
  assert.equal(linux.HOME, "/acct")
  assert.equal(linux.MISE_DATA_DIR, "/real/.local/share/mise")
  assert.equal(linux.MISE_CONFIG_DIR, "/real/.config/mise")
  assert.equal(linux.MISE_STATE_DIR, "/real/.local/state/mise")
  assert.equal(linux.MISE_CACHE_DIR, "/real/.cache/mise")
  assert.equal(linux.MISE_TILDE_HOME, "/real")
  for (const [name, dir] of [["ASDF_DATA_DIR", ".asdf"], ["ASDF_CONFIG_FILE", ".asdfrc"], ["VOLTA_HOME", ".volta"], ["RUSTUP_HOME", ".rustup"], ["CARGO_HOME", ".cargo"], ["PYENV_ROOT", ".pyenv"], ["RBENV_ROOT", ".rbenv"], ["NODENV_ROOT", ".nodenv"]]) {
    assert.equal(linux[name], `/real/${dir}`, name)
  }
  // macOS keeps caches in Library/Caches; XDG folders the user named are followed
  assert.equal(inAccount("/acct", () => childEnv({ HOME: "/real" }, {}, "darwin")).MISE_CACHE_DIR, "/real/Library/Caches/mise")
  const xdg = inAccount("/acct", () => childEnv({ HOME: "/real", XDG_DATA_HOME: "/data", XDG_CONFIG_HOME: "/cfg", XDG_STATE_HOME: "/state", XDG_CACHE_HOME: "/cache" }, {}, "darwin"))
  assert.deepEqual([xdg.MISE_DATA_DIR, xdg.MISE_CONFIG_DIR, xdg.MISE_STATE_DIR, xdg.MISE_CACHE_DIR], ["/data/mise", "/cfg/mise", "/state/mise", "/cache/mise"])
  // a folder the user or the caller named is kept as written
  const named = inAccount("/acct", () => childEnv({ HOME: "/real", MISE_DATA_DIR: "/mine", VOLTA_HOME: "" }, { CARGO_HOME: "/c" }, "linux"))
  assert.equal(named.MISE_DATA_DIR, "/mine")
  assert.equal(named.CARGO_HOME, "/c")
  assert.equal(named.VOLTA_HOME, "/real/.volta")
  // agy's own account keeps the real HOME and gets nothing added
  const own = childEnv({ HOME: "/real", PATH: "/bin" }, {}, "linux")
  assert.equal(own.HOME, "/real")
  assert.equal(Object.keys(own).some((k) => /^(MISE|ASDF|VOLTA|RUSTUP|CARGO|PYENV|RBENV|NODENV)_/.test(k)), false)
})

test("on Windows an account's agy keeps mise's config and rustup under the real profile, names in any case (plugins#2164)", () => {
  const win = inAccount("C:\\acct", () => childEnv({ UserProfile: "C:\\Users\\me", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", rustup_home: "D:\\rustup" }, {}, "win32"))
  assert.equal(win.HOME, "C:\\acct")
  assert.equal(win.USERPROFILE, "C:\\acct")
  assert.equal(win.MISE_CONFIG_DIR, "C:\\Users\\me\\.config\\mise")
  assert.equal(win.MISE_STATE_DIR, "C:\\Users\\me\\.local\\state\\mise")
  assert.equal(win.CARGO_HOME, "C:\\Users\\me\\.cargo")
  // mise's tools (LOCALAPPDATA) and cache (TEMP) aren't moved by an account
  assert.equal("MISE_DATA_DIR" in win, false)
  assert.equal("MISE_CACHE_DIR" in win, false)
  assert.deepEqual(Object.keys(win).filter((k) => /^rustup_home$/i.test(k)), ["rustup_home"])
  assert.equal(win.rustup_home, "D:\\rustup")
})
