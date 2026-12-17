// English renderings of the backend's error/log text. The UI sends its
// language as x-magpie-lang; zh (the default) keeps the original strings.

const PATTERNS = [
  [/^不支持的 agent：(.+)$/, (m) => `Unsupported agent: ${m[1]}`],
  [/^不支持的 agent$/, () => "Unsupported agent"],
  [/^allowedModels 必须是数组或 null$/, () => "allowedModels must be an array or null"],
  [/^模型可见范围至少选择一个模型$/, () => "Select at least one model for the visibility list"],
  [/^模型 (.+) 不在允许的模型列表里$/, (m) => `Model ${m[1]} is not in the allowed model list`],
  [/^允许的模型列表必须包含当前模型 (.+)，请先切换模型$/, (m) => `The allowed model list must include the current model ${m[1]}; switch models first`],
  [/^模型 (.+) 不在该 Agent 允许的模型列表里$/, (m) => `Model ${m[1]} is not in this agent's allowed model list`],
  [/^未找到对应的 Agent，请先探测服务器$/, () => "Agent not found; probe the server first"],
  [/^读取模型列表失败$/, () => "Could not read the model list"],
  [/^读取 (.+) 的模型列表失败：(.+)$/, (m) => `Could not read ${m[1]}'s model list: ${m[2]}`],
  [/^magpie 命令超时$/, () => "magpie command timed out"],
  [/^无法运行 magpie：(.+)$/, (m) => `Cannot run magpie: ${m[1]}`],
  [/^无法读取 (.+)：(.+)$/, (m) => `Cannot read ${m[1]}: ${m[2]}`],
  [/^magpie (.+) 失败：(.+)$/, (m) => `magpie ${m[1]} failed: ${m[2]}`],
  [/^请选择一个模型$/, () => "Pick a model"],
  [/^模型 (.+) 不支持推理强度 (.+)$/, (m) => `Model ${m[1]} does not support reasoning effort ${m[2]}`],
  [/^(.+) 不支持设置推理强度$/, (m) => `${m[1]} does not support reasoning effort`],
  [/^尚未实现 (.+) 的配置写入$/, (m) => `Writing ${m[1]} config is not implemented yet`],
  [/^不安全的远端路径：(.+)$/, (m) => `Unsafe remote path: ${m[1]}`],
  [/^(.+) 目前不由本插件管理（没有可恢复的备份）$/, (m) => `${m[1]} is not managed by this plugin (no backup to restore)`],
  [/^SSH 认证失败：(.+)（请先在终端确认 ssh 可以免密登录该服务器）$/, (m) => `SSH authentication failed: ${m[1]} (confirm key-based ssh login in a terminal)`],
  [/^SSH 主机密钥校验失败：(.+)（请先在终端 ssh 一次确认主机指纹）$/, (m) => `SSH host key verification failed: ${m[1]} (run ssh once in a terminal to confirm the host key)`],
  [/^无法解析主机名：(.+)$/, (m) => `Cannot resolve hostname: ${m[1]}`],
  [/^无法连接 SSH 服务器：(.+)$/, (m) => `Cannot connect to the SSH server: ${m[1]}`],
  [/^远端缺少命令：(.+)$/, (m) => `Missing remote command: ${m[1]}`],
  [/^(探测服务器|读取远端文件|写入远端配置|恢复远端配置)失败：(.+)$/, (m) => `${({ 探测服务器: "Probing the server", 读取远端文件: "Reading remote files", 写入远端配置: "Writing remote config", 恢复远端配置: "Restoring remote config" })[m[1]]} failed: ${m[2]}`],
  [/^读取本机 Magpie 模型列表失败：(.+)$/, (m) => `Could not read Magpie's model list: ${m[1]}`],
  [/^Magpie 生成 (.+) 配置失败：返回格式不正确$/, (m) => `Magpie failed to generate ${m[1]} config: invalid response`],
  [/^Magpie 生成 (.+) 配置失败：(.+)$/, (m) => `Magpie failed to generate ${m[1]} config: ${m[2]}`],
  [/^(.+)失败：(.+)$/, (m) => `${m[1]} failed: ${m[2]}`],
  [/^(.+)超时$/, (m) => `${m[1]} timed out`],
  [/^退出码 (\d+)$/, (m) => `exit code ${m[1]}`],
  [/^无法启动 (.+)：(.+)$/, (m) => `Cannot start ${m[1]}: ${m[2]}`],
  [/^读取本机 Magpie 模型列表失败：(.+)$/, (m) => `Could not read Magpie's model list: ${m[1]}`],
  [/^Magpie 生成 (.+) 配置失败：返回格式不正确$/, (m) => `Magpie failed to generate ${m[1]} config: invalid response`],
  [/^Magpie 生成 (.+) 配置失败：(.+)$/, (m) => `Magpie failed to generate ${m[1]} config: ${m[2]}`],
  [/^模型 (.+) 不在本机 Magpie 模型列表里$/, (m) => `Model ${m[1]} is not in Magpie's model list`],
  [/^本机 Magpie 的模型列表里没有 (.+)$/, (m) => `Magpie's model list has no ${m[1]}`],
  [/^缺少 serverId、agent 或 model$/, () => "Missing serverId, agent or model"],
  [/^缺少 serverId 或 agent$/, () => "Missing serverId or agent"],
  [/^缺少 serverId$/, () => "Missing serverId"],
  [/^请求体太大$/, () => "Request body too large"],
  [/^请求体不是合法的 JSON$/, () => "Request body is not valid JSON"],
  [/^未找到接口$/, () => "Endpoint not found"],
  [/^服务器已不存在$/, () => "Server no longer exists"],
  [/^服务器上已有 DeepSeek Harness 配置（~\/\.dsh）.*$/, () => "The server already has a DeepSeek Harness config (~/.dsh). Merging YAML profiles is not supported; configure DSH manually or remove ~/.dsh and try again."],
  [/^本机 Magpie 没有配置网关密钥：.*$/, () => "No gateway key configured: set the gatewayKey plugin option to a revocable named Magpie gateway key (create or rotate it from the SSH Agents page)"],
  [/^SSH 服务器无法访问本机 Magpie 网关（(.*)）。.*$/, (m) => `The SSH server cannot reach this computer's Magpie gateway (${m[1]}). Check LAN sharing, port 3425 and allowIPs, or set a reachable gateway URL on the server.`],
  [/^(.+)（网关已响应，未带密钥）$/, (m) => `${m[1]} (gateway answered, no key sent)`],
  [/^无法连接$/, () => "unreachable"],
  [/^同时存在 opencode\.json 与 opencode\.jsonc$/, () => "both opencode.json and opencode.jsonc exist"],
  [/^(.+) 太大或无法读取，已停止写入$/, (m) => `${m[1]} is too large or unreadable; stopped writing`],
  [/^Magpie 没有返回 Claude 的配置文件$/, () => "Magpie did not return Claude's config file"],
  [/^Magpie 没有返回 Codex 的配置文件$/, () => "Magpie did not return Codex's config files"],
  [/^Magpie 没有返回 OpenCode 的配置文件$/, () => "Magpie did not return OpenCode's config file"],
  [/^~\/\.claude\/settings\.json 不是合法的 JSON 对象，已停止写入$/, () => "~/.claude/settings.json is not a valid JSON object; stopped writing"],
  [/^~\/(.+) 不是合法的 JSON\/JSONC 对象，已停止写入$/, (m) => `~/${m[1]} is not a valid JSON/JSONC object; stopped writing`],
  [/^远端服务器缺少 base64 命令（通常属于 coreutils），无法安全传输配置文件$/, () => "The server lacks the base64 command (usually coreutils); config files cannot be transferred safely"],
  [/^~\/?(\S+) 的备份记录缺失，已保留本插件的恢复记录；请手动检查服务器配置$/, (m) => `Backup record for ~/${m[1]} is missing; kept the recovery record, check the server manually`],
  [/^~\/(.+) 的备份（(.+)）缺失，无法还原；已保留本插件的恢复记录，请手动检查服务器配置$/, (m) => `Backup for ~/${m[1]} (${m[2]}) is missing; kept the recovery record, check the server manually`],
  [/^~\/(.+) 缺少写入记录，无法安全移除插件写入的配置；已保留恢复记录，请手动处理$/, (m) => `~/${m[1]} has no write record; cannot remove plugin-written config safely; kept the recovery record`],
  [/^~\/(.+) 无法读取（文件过大或不可读），已保留本插件的恢复记录$/, (m) => `~/${m[1]} cannot be read (too large or unreadable); kept the recovery record`],
  [/^~\/(.+) 连接后被修改，无法安全移除插件写入的配置；已保留本插件的恢复记录，请手动检查$/, (m) => `~/${m[1]} was modified after connecting; cannot remove plugin-written config safely; kept the recovery record`],
  [/^服务器配置格式不正确$/, () => "Invalid server entry"],
  [/^请填写 SSH 主机$/, () => "Enter an SSH host"],
  [/^SSH 主机只能包含主机名、IP、user@host 或 ~\/\.ssh\/config 里的别名$/, () => "SSH host must be a hostname, IP, user@host or a ~/.ssh/config alias"],
  [/^SSH 用户名格式不正确$/, () => "Invalid SSH user"],
  [/^SSH 端口必须是 1–65535 的整数$/, () => "SSH port must be an integer from 1 to 65535"],
  [/^私钥路径格式不正确$/, () => "Invalid identity file path"],
  [/^网关地址必须是 http:\/\/ 或 https:\/\/ 开头的地址，例如 (.+)$/, (m) => `Gateway URL must start with http:// or https://, for example ${m[1]}`],
  [/^网关地址太长$/, () => "Gateway URL is too long"],
  [/^找不到该服务器$/, () => "Server not found"],
  [/^servers 必须是数组$/, () => "servers must be an array"],
  [/^最多保存 100 个服务器$/, () => "At most 100 servers can be saved"],
  [/^服务器 id 重复$/, () => "Duplicate server id"],
  [/^SSH Agents 服务无法监听 127\.0\.0\.1:(\d+)（端口被占用）；可在插件选项里换一个 port$/, (m) => `SSH Agents service cannot listen on 127.0.0.1:${m[1]} (port in use); change the port option`],
  [/^找不到 magpie 命令.*$/, () => "Cannot find the magpie command; set MAGPIE_SSH_AGENTS_MAGPIE_BIN"],
  [/^Magpie 没有返回有效的网关密钥$/, () => "Magpie did not return a valid gateway key"],
]

export function translateMessage(message, lang) {
  if (String(lang || "").toLowerCase() !== "en") return message
  const text = String(message ?? "")
  // Compound log lines such as "probe box: SSH 认证失败：…" / "codex-ssh: …".
  const probe = /^probe (.+): (.+)$/.exec(text)
  if (probe) {
    const inner = translateMessage(probe[2], lang)
    if (inner !== probe[2]) return `probe ${probe[1]}: ${inner}`
  }
  const prefixed = /^([a-z0-9-]+): (.+)$/.exec(text)
  if (prefixed) {
    const inner = translateMessage(prefixed[2], lang)
    if (inner !== prefixed[2]) return `${prefixed[1]}: ${inner}`
  }
  for (const [re, fn] of PATTERNS) {
    const m = re.exec(text)
    if (m) return fn(m)
  }
  return text
}

export function requestLang(req) {
  const explicit = String(req?.headers?.get?.("x-magpie-lang") || "").trim().toLowerCase()
  if (explicit) return explicit.startsWith("zh") ? "zh" : "en"
  const accept = String(req?.headers?.get?.("accept-language") || "").trim().toLowerCase()
  if (accept && !accept.startsWith("zh")) return "en"
  return "zh"
}
