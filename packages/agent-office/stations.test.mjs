// Each worker walks to a spot that matches what it is doing: a shell at the
// terminal, reading at the bookshelf, the web at the globe, thinking at the
// board, replying at the outbox, editing at its own desk.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const read = (file) => readFileSync(new URL("./page/" + file, import.meta.url), "utf8")
const scope = { matchMedia: () => ({ matches: false }) }
new Function("globalThis", read("model.js"))(scope)
new Function("globalThis", read("scene.js"))(scope)
const M = scope.AgentOfficeModel
const { Scene, NAV, DOOR, STATIONS, STATION_SIGNS, DESKS } = scope.AgentOfficeScene

// the tool names each agent's log carries, as lib/readers.mjs reads them
const AGENT_TOOLS = {
  "Claude Code": {
    shell: ["Bash", "BashOutput", "KillShell"],
    read: ["Read", "Grep", "Glob", "LS", "NotebookRead"],
    edit: ["Edit", "MultiEdit", "Write", "NotebookEdit"],
    web: ["WebFetch", "WebSearch"],
  },
  Codex: {
    shell: ["shell", "exec_command", "local_shell", "write_stdin", "shell_command"],
    edit: ["apply_patch"],
    web: ["web_search"],
  },
  "Gemini CLI / Qwen Code": {
    shell: ["run_shell_command"],
    read: ["read_file", "read_many_files", "list_directory", "glob", "search_file_content"],
    edit: ["write_file", "replace"],
    web: ["web_fetch", "google_web_search"],
  },
  "Copilot CLI": {
    shell: ["bash", "read_bash", "write_bash", "stop_bash"],
    read: ["view", "grep", "glob"],
    edit: ["edit", "create", "str_replace_editor"],
    web: ["web_fetch"],
  },
  "Kimi Code": {
    shell: ["Shell"],
    read: ["ReadFile", "Glob", "Grep"],
    edit: ["WriteFile", "StrReplaceFile"],
    web: ["SearchWeb", "FetchURL"],
  },
  "Pi / omp": {
    shell: ["bash"],
    read: ["read", "grep", "find", "ls"],
    edit: ["edit", "write"],
  },
  "Antigravity (agy)": {
    shell: ["run_command", "command_status", "send_command_input"],
    read: ["view_file", "view_file_outline", "list_dir", "grep_search", "find_by_name", "codebase_search"],
    edit: ["write_to_file", "replace_file_content", "multi_replace_file_content"],
    web: ["read_url_content", "search_web", "browser_navigate", "browser_click"],
  },
  Cursor: {
    shell: ["run_terminal_cmd"],
    read: ["read_file", "grep_search", "file_search", "list_dir", "codebase_search"],
    edit: ["edit_file", "search_replace", "delete_file"],
    web: ["web_search"],
  },
  "Grok Build titles": {
    read: ["Read file", "Grep TODO"],
    shell: ["Bash ls"],
  },
  "MCP and namespaced tools": {
    web: ["mcp__fetch__fetch", "mcp__plugin_web_tools__WebSearch", "mcp__exa__web_search_exa"],
    shell: ["functions.shell", "mcp__desktop__execute_command"],
    read: ["mcp__filesystem__read_file", "mcp__github__search_code"],
    edit: ["mcp__filesystem__write_file"],
  },
}

describe("tool → activity", () => {
  for (const [agent, kinds] of Object.entries(AGENT_TOOLS)) {
    test(agent, () => {
      for (const [kind, names] of Object.entries(kinds)) {
        for (const name of names) expect(M.toolKind(name), name).toBe(kind)
      }
    })
  }

  test("unknown tools, plans and questions have no kind of their own", () => {
    for (const name of ["", null, undefined, "TodoWrite", "Task", "update_plan", "image_gen", "AskUserQuestion", "Run terminal"]) {
      expect(M.toolKind(name)).toBe("")
    }
  })

  test("a step's tool decides while running; thinking and replying have their spots", () => {
    expect(M.activity("Bash · bun test", "executing")).toBe("shell")
    expect(M.activity("Read · src/a.ts", "executing")).toBe("read")
    expect(M.activity("apply_patch", "executing")).toBe("edit")
    expect(M.activity("web_fetch · https://example.com · x", "executing")).toBe("web")
    expect(M.activity("image_gen · cover.png", "executing")).toBe("desk")
    expect(M.activity("", "executing")).toBe("desk")
    expect(M.activity("Bash · ls", "thinking")).toBe("think")
    expect(M.activity("", "replying")).toBe("reply")
    for (const status of ["waiting", "done", "error", "idle", "stale"]) expect(M.activity("Bash · ls", status)).toBeNull()
    for (const kind of Object.keys(M.TOOL_KINDS)) expect(M.ACTIVITY_KINDS).toContain(kind)
  })

  test("agents() carries the activity, and redaction keeps it", () => {
    const now = Date.now()
    const S = (key, phase, step) => ({ key, agent: "claude", session: key, source: "files", phase, step, updated: now - 500, touched: now - 500, turns: 1 })
    const list = M.agents({ sessions: [S("a", "tool", "Bash · bun test"), S("b", "tool", "Grep · TODO"), S("c", "thinking", ""), S("d", "ask", "AskUserQuestion · ?")] }, now)
    const by = Object.fromEntries(list.map((a) => [a.key, a.activity]))
    expect(by).toEqual({ a: "shell", b: "read", c: "think", d: null })
    expect(M.redact(list.filter((a) => a.key === "a"))[0].activity).toBe("shell")
  })
})

describe("settling", () => {
  const A = (key, activity) => ({ key, activity })

  test("a change between two spots waits until it has held, then shows", () => {
    const memo = new Map()
    expect(M.settleActivity(memo, [A("w", "shell")], 0)[0].activity).toBe("shell")
    expect(M.settleActivity(memo, [A("w", "think")], 1000)[0].activity).toBe("shell")
    // back before the hold: the walk never started
    expect(M.settleActivity(memo, [A("w", "shell")], 1800)[0].activity).toBe("shell")
    expect(M.settleActivity(memo, [A("w", "read")], 2000)[0].activity).toBe("shell")
    expect(M.settleActivity(memo, [A("w", "read")], 3000)[0].activity).toBe("shell")
    expect(M.settleActivity(memo, [A("w", "read")], 3500)[0].activity).toBe("read")
  })

  test("asking, finishing and failing show at once, and gone workers are forgotten", () => {
    const memo = new Map()
    M.settleActivity(memo, [A("w", "shell"), A("v", "web")], 0)
    expect(M.settleActivity(memo, [A("w", null), A("v", "web")], 100)[0].activity).toBeNull()
    expect(M.settleActivity(memo, [A("w", "edit")], 200)[0].activity).toBe("edit")
    expect([...memo.keys()]).toEqual(["w"])
  })
})

describe("station text", () => {
  test("every language names every station sign", () => {
    expect(M.LANGS.length).toBe(9)
    for (const lang of M.LANGS) {
      const t = M.text(lang)
      for (const sign of STATION_SIGNS) {
        expect(typeof t[sign.key], `${lang} ${sign.key}`).toBe("string")
        expect(t[sign.key].trim().length, `${lang} ${sign.key}`).toBeGreaterThan(0)
      }
    }
  })
})

describe("ISO and 2D stations", () => {
  test("every activity with a station has free, reachable slots", () => {
    for (const kind of ["shell", "read", "web", "think", "reply"]) {
      expect(STATIONS[kind].length, kind).toBeGreaterThan(1)
      for (const [x, y] of STATIONS[kind]) {
        expect(NAV.freeAt(x, y), `${kind} ${x},${y}`).toBe(true)
        const path = NAV.path(DOOR, [x, y])
        expect(path.length, `${kind} from the door`).toBeGreaterThan(0)
        const end = path.at(-1)
        expect(Math.hypot(end[0] - x, end[1] - y)).toBeLessThan(1e-6)
        for (const desk of DESKS) expect(NAV.path(desk.seat.slice(0, 2), [x, y]).length, `${kind} from a desk`).toBeGreaterThan(0)
      }
    }
  })

  const fresh = (dim, reduced = false) => {
    const s = Object.create(Scene.prototype)
    Object.assign(s, { dim, workers: new Map(), first: false, t: 0, reducedMotion: reduced })
    return s
  }
  const settle = (s) => { for (let i = 0; i < 3000; i++) s.step(1 / 60) }
  const worker = (key, seed, status, activity) => ({ key, seed, status, activity, brand: { color: "#4466ff" } })

  for (const dim of ["2d", "3d"]) {
    test(`${dim}: each worker walks to its activity's station and back to its own desk`, () => {
      const s = fresh(dim)
      const kinds = ["shell", "read", "web", "think", "reply"]
      s.setAgents(kinds.map((k, i) => worker("w" + i, i * 7, k === "think" ? "thinking" : k === "reply" ? "replying" : "executing", k)))
      settle(s)
      kinds.forEach((k, i) => {
        const w = s.workers.get("w" + i)
        expect(w.kind, k).toBe(k)
        const [x, y] = STATIONS[k][w.slot]
        expect(w.walking).toBe(false)
        expect(w.x).toBeCloseTo(x)
        expect(w.y).toBeCloseTo(y)
      })
      // an edit, or a tool with no station, is done at the worker's desk
      const w = s.workers.get("w0")
      s.setAgents([worker("w0", 0, "executing", "edit")])
      settle(s)
      expect(w.kind).toBe("seat")
      expect(w.slot).toBe(w.desk)
      expect(w.walking).toBe(false)
    })

    test(`${dim}: a full station sends the rest to their desks`, () => {
      const s = fresh(dim)
      const n = STATIONS.think.length + 2
      s.setAgents(Array.from({ length: n }, (_, i) => worker("t" + i, i, "thinking", "think")))
      const kinds = [...s.workers.values()].map((w) => w.kind)
      expect(kinds.filter((k) => k === "think").length).toBe(STATIONS.think.length)
      expect(kinds.filter((k) => k === "seat").length).toBe(2)
    })
  }

  test("with reduced motion a worker fades out and in at its station, never walking", () => {
    const s = fresh("3d", true)
    s.setAgents([worker("r", 3, "executing", "edit")])
    settle(s)
    const w = s.workers.get("r")
    s.setAgents([worker("r", 3, "executing", "web")])
    let walked = false, dimmed = false
    for (let i = 0; i < 60; i++) {
      s.step(1 / 60)
      walked ||= w.walking
      dimmed ||= w.alpha < 1
    }
    expect(walked).toBe(false)
    expect(dimmed).toBe(true)
    expect(w.alpha).toBe(1)
    const [x, y] = STATIONS.web[w.slot]
    expect(w.x).toBeCloseTo(x)
    expect(w.y).toBeCloseTo(y)
  })
})
