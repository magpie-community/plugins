import { describe, expect, test } from "bun:test"
import { requestLang, translateMessage } from "../lib/i18n.mjs"

describe("backend message localization", () => {
  test("keeps Chinese by default and translates common errors to English", () => {
    const samples = [
      ["缺少 serverId", "Missing serverId"],
      ["不支持的 agent：foo", "Unsupported agent: foo"],
      ["请选择一个模型", "Pick a model"],
      ["未找到接口", "Endpoint not found"],
      ["服务器配置格式不正确", "Invalid server entry"],
      ["请填写 SSH 主机", "Enter an SSH host"],
      ["~/.claude/settings.json 不是合法的 JSON 对象，已停止写入", "~/.claude/settings.json is not a valid JSON object; stopped writing"],
      ["SSH 认证失败：Permission denied（请先在终端确认 ssh 可以免密登录该服务器）", "SSH authentication failed: Permission denied (confirm key-based ssh login in a terminal)"],
      ["探测服务器失败：PROTO 1", "Probing the server failed: PROTO 1"],
      ["Magpie 没有返回 Codex 的配置文件", "Magpie did not return Codex's config files"],
      ["Codex 目前不由本插件管理（没有可恢复的备份）", "Codex is not managed by this plugin (no backup to restore)"],
      ["probe box: SSH 认证失败：Permission denied（请先在终端确认 ssh 可以免密登录该服务器）", "probe box: SSH authentication failed: Permission denied (confirm key-based ssh login in a terminal)"],
      ["codex-ssh: 模型 prov/x 不在本机 Magpie 模型列表里", "codex-ssh: Model prov/x is not in Magpie's model list"],
      ["allowedModels 必须是数组或 null", "allowedModels must be an array or null"],
      ["模型可见范围至少选择一个模型", "Select at least one model for the visibility list"],
      ["模型 prov/x 不在该 Agent 允许的模型列表里", "Model prov/x is not in this agent's allowed model list"],
      ["读取 codex 的模型列表失败：HTTP 500", "Could not read codex's model list: HTTP 500"],
      ["magpie 命令超时", "magpie command timed out"],
      ["无法读取 /tmp/plugins.json：bad", "Cannot read /tmp/plugins.json: bad"],
      ["magpie gateway-key list 失败：boom", "magpie gateway-key list failed: boom"],
    ]
    for (const [zh, en] of samples) {
      expect(translateMessage(zh, "zh")).toBe(zh)
      expect(translateMessage(zh, "en")).toBe(en)
      expect(translateMessage(zh, "en")).not.toMatch(/[一-鿿]/)
    }
    expect(translateMessage("已存在自定义消息未知", "en")).toBe("已存在自定义消息未知")
  })

  test("requestLang prefers the explicit UI language header", () => {
    const req = (headers) => ({ headers: new Headers(headers) })
    expect(requestLang(req({}))).toBe("zh")
    expect(requestLang(req({ "x-magpie-lang": "en" }))).toBe("en")
    expect(requestLang(req({ "x-magpie-lang": "zh" }))).toBe("zh")
    expect(requestLang(req({ "accept-language": "en-US,en;q=0.9" }))).toBe("en")
    expect(requestLang(req({ "accept-language": "zh-CN,zh;q=0.9" }))).toBe("zh")
  })
})
