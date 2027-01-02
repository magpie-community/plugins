// Trae's agent task sends the conversation as one text (agentv3's flatten), which renders
// a historical call as flatten's own bracket line. A model that gives up on the structured
// channel and copies that line can blend it with the Anthropic parameter tags it sees on
// the client side of the same conversation: flatten's bracket head with the tool's name but
// no `(call_id=…) with arguments:` tail, then parameter tags, then an invoke close. That
// hybrid is between #3176's copiedCall (needs the whole head) and xmlInvoke (needs an
// <invoke name=> opener), so neither read it and it went to the client as the answer,
// finish stop, no call (takomitkm, plugins#3219). The three replies below are as captured
// from the client's database; the third also invented a `call_id` parameter Bash never
// declared.
import "./nonet.mjs"
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const fn = (name, properties = {}, required = []) => ({ type: "function", function: { name, parameters: { type: "object", properties, required } } })
const TOOLS = [fn("Bash", { command: { type: "string" }, description: { type: "string" } }, ["command"]), fn("Read", { file_path: { type: "string" } }, ["file_path"])]

const CMD = "cd /s/apps/llm/agentwork/.tmp/pg-0102-drainfix && MSYS_NO_PATHCONV=1 wsl -d Ubuntu -- go test -C /mnt/s/apps/llm/agentwork/.tmp/pg-0102-drainfix -count=1 -v -run '^TestSpeedMacroErrorPageNotDrained$' ./measurement/netmacro 2>&1 | tail -n 14"
const CMD3 = "cd /s/apps/llm/agentwork/.tmp/pg-0102-drainfix && mv -- apply-mutation.py /s/apps/llm/agentwork/.tmp/pg-0102-apply-mutation.py && git --no-optional-locks checkout -- measurement/netmacro/netmacro.go && echo done"
const HEAD = "[Assistant called tool Bash\">"
const PO_COMMAND = "<parameter name=\"command\">"
const PO_DESC = "<parameter name=\"description\">"
const PO_CALLID = "<parameter name=\"call_id\">"
const PCLOSE = "</parameter>"
const ICLOSE = "</invoke>"
const STD = "[Assistant called tool Bash (call_id=call_x) with arguments: {\"command\":\"ls\",\"description\":\"d\"}]"
const NOPE = "[Assistant called tool nobody_has_it\">"

const one = (cmd, desc, extra = "") =>
  HEAD + "\n" + extra + PO_COMMAND + cmd + PCLOSE + "\n" + PO_DESC + desc + PCLOSE + "\n" + ICLOSE

const LEAK1 = "工具调用格式又出错了，重新执行：跑红端看读数。\n" + one(CMD, "施加变异后跑测试，查看 upload 子测试的读数与首断行")
const LEAK2 = "先把预检做完。核对磁盘状态后跑红端：\n" + one(CMD, "施加变异后跑测试，看 upload 读数是否读满 64 KiB 及首断行")
const LEAK3 = "现在还原变异、跑绿端与整包套件。\n" + one(CMD3, "移出变异脚本并还原产品代码到 f85ebe0，确认只剩测试文件改动", PO_CALLID + "call_green0102" + PCLOSE + "\n")

function read(s, size = 0, tools = TOOLS) {
  const t = new _internal.TextTools(tools)
  const out = { text: "", calls: [], error: null }
  const pieces = size ? Array.from({ length: Math.ceil(s.length / size) }, (_, k) => s.slice(k * size, (k + 1) * size)) : [s]
  for (const [k, p] of [...pieces, ""].entries()) {
    const r = t.push(p, k === pieces.length)
    out.text += r.text
    out.calls.push(...r.calls.map((c) => [c.name, JSON.parse(c.arguments)]))
    if (r.error) {
      out.error = r.error
      break
    }
  }
  return out
}
const SIZES = [0, 1, 3, 7, 13, 64]

test("each report reply is its one real Bash call: prose kept, tags and invented call_id dropped", () => {
  for (const size of SIZES)
    for (const [s, cmd, desc] of [
      [LEAK1, CMD, "施加变异后跑测试，查看 upload 子测试的读数与首断行"],
      [LEAK2, CMD, "施加变异后跑测试，看 upload 读数是否读满 64 KiB 及首断行"],
      [LEAK3, CMD3, "移出变异脚本并还原产品代码到 f85ebe0，确认只剩测试文件改动"],
    ]) {
      const r = read(s, size)
      expect(r.error).toBeNull()
      expect(r.calls.length).toBe(1)
      expect(r.calls[0][0]).toBe("Bash")
      expect(r.calls[0][1].command).toBe(cmd)
      expect(r.calls[0][1].description).toBe(desc)
      expect("call_id" in r.calls[0][1]).toBe(false)
      expect(r.text.includes(HEAD)).toBe(false)
      expect(r.text.includes(PCLOSE)).toBe(false)
      expect(r.text.length > 0).toBe(true)
    }
})

test("a hybrid call the stream ends inside is cut short, not sent on as the answer", () => {
  const cut = "跑红端：\n" + HEAD + "\n" + PO_COMMAND + CMD
  for (const size of SIZES) {
    const r = read(cut, size)
    expect(r.calls).toEqual([])
    expect(r.error).toContain("cut short")
  }
})

test("the hybrid format in code, in a sentence, or for an undeclared tool stays text", () => {
  const lines = [
    "例子：\n\n```\n" + one("echo hi", "d") + "\n```\n完",
    "它写成 `" + one("echo hi", "d") + "` 这样。",
    NOPE + "\n" + PO_COMMAND + "echo hi" + PCLOSE + "\n" + ICLOSE,
  ]
  for (const s of lines)
    for (const size of [0, 7]) expect(read(s, size)).toEqual({ text: s, calls: [], error: null })
})

test("a hybrid line under a standard flatten line is read too: the copied branch re-check", () => {
  for (const size of [0, 5]) {
    const r = read(STD + "\n" + one("echo hi", "第二个"), size)
    expect(r.error).toBeNull()
    expect(r.calls.map((c) => c[0])).toEqual(["Bash", "Bash"])
    expect(r.calls[0][1].command).toBe("ls")
    expect(r.calls[1][1].command).toBe("echo hi")
  }
})

test("two hybrid lines one under the other are both read", () => {
  const s = one("echo a", "一") + "\n" + one("echo b", "二")
  for (const size of [0, 5]) {
    const r = read(s, size)
    expect(r.error).toBeNull()
    expect(r.calls.map((c) => c[0])).toEqual(["Bash", "Bash"])
    expect(r.calls[0][1].command).toBe("echo a")
    expect(r.calls[1][1].command).toBe("echo b")
  }
})
