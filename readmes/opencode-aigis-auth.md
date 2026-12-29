<img src="https://raw.githubusercontent.com/Oniokey/opencode-aigis-auth/main/icon.png" width="88" height="88" alt="神盾 Aigis" />

# 神盾 Aigis · Magpie & OpenCode

神盾 Aigis 的 Magpie 与 OpenCode 插件。插件用网关 API Key 发现当前账号可用的模型。Magpie 还可展示 CNY 余额、套餐周期、Pace 和划拨到期提醒，并按授权使用额度重置卡。

## 接入

使用提供 `GET /v1/agent-config/models` 和 `GET /v1/quota` 的 Aigis 2.38.0 或更高版本网关。地址可填根地址、带反代子路径的地址或以 `/v1`、`/v1beta` 结尾的地址。真实 Key 只交给宿主的密码输入框或环境变量。配置推理 Key 即允许查询同一计费主体的共享余额和当前 Key 覆盖的套餐用量。该权限独立于门户 Key 登录开关。

### Magpie

在插件发现页搜索 `opencode-aigis-auth`，核对仓库 `Oniokey/opencode-aigis-auth`。安装后用「神盾 Aigis」和墨黑底的橙色拱门图标识别插件。也可以[在 Magpie 安装](magpie://plugin?name=opencode-aigis-auth)或使用命令行。

```sh
magpie plugin add opencode-aigis-auth
magpie plugin login aigis
```

在提供商中选择「神盾 Aigis」，依次输入网关地址和 Key。用 `magpie quota aigis --json` 核对用量。Pace 需要有效的窗口起止时间。到期提醒需要在 Magpie 设置提前量，提示金额按先偿债后的净额估算。重叠套餐和多维限额供展示，实际准入由 Aigis 判断。

#### 并发与排队

运行 `magpie provider refresh aigis` 刷新模型目录。支持 `auth.maxConcurrency` 的 Magpie 会按账号分别排队，手动设置的账号或提供商并发优先。插件只在各已知账号都返回相同正整数时提供默认值（Magpie 最多 1000）；上限不同、旧网关未提供或无法确定时，请按账号手动设置。刷新用量不会更新并发。

这是跨模型的总上限，不是剩余槽位。多个 Key、其他设备可能共用额度；单模型限制、不同套餐和上游忙仍可能触发 429。

#### Gemini 原生协议

从插件 0.2.2 起，Magpie 和 OpenCode 只为 Gemini 模型使用原生协议。网关目录未确认原生路由可达时，插件会隐藏该模型。其他模型的协议保持不变。

更新后执行 `magpie provider refresh aigis`。Magpie 0.1.6755 的插件菜单不显示 Gemini 选项，请保留「自动」。此时 Chat、Responses（包括 Codex）和 Messages 请求都经 Magpie 的 CodeAssist 适配后发往 Aigis 的 `/v1beta/models/…:streamGenerateContent`。如果之前手动指定了兼容协议，插件会在本地拒绝该请求。将模型协议改回「自动」并保存即可。可在 Aigis 请求详情中核对入站协议。

#### Codex 和 T3 Code 的思考模式

GPT-6.3 Astra 以原生 Responses 为主协议、启用推理且支持 `xhigh` 和 `max` 时，插件为 Magpie 补充 Ultra 和 Persistent（持续）。刷新后运行 `magpie model spec aigis/gpt-6.3-astra` 查看档位，再刷新 T3 Code 的 Codex 模型目录。

Ultra 由 Codex 选择多智能体工作方式。在 Codex 0.179.0 中，官方目录的 `multi_agent_reasoning_effort` 为 `xhigh`，Magpie 生成目录时从运行 Magpie 的电脑上读取 Codex 模型缓存。缓存缺少该模型时，Codex 会以 `max` 发送 Ultra 请求。可用 `codex debug models --bundled` 对照官方目录。Persistent 由 Codex 发送 `disabled` 并附加持续模式指令和时间预算。

#### Codex 远程压缩

插件供应商已声明 `compaction: true`。使用支持该字段的 Magpie 版本，刷新「神盾 Aigis」提供商后，在 Codex 配置中启用 `remote_compaction = "v2"`，原生 Responses 模型的 `/compact` 会把压缩请求交给 Aigis。Responses 转 Chat 的模型继续使用 Codex 本地压缩。`seals` 暂未声明，等待 Aigis OAuth 号池会话亲和性验证完成。

#### Magpie 额度重置卡

插件 0.2.0 配合 Aigis 2.39.0 起支持手动用卡。旧版网关可继续查询普通额度。

1. 用账号登录 Aigis 门户，在「我的 Key → 编辑 → 额度重置卡」选择「仅查看」或「允许使用」。服务主体由管理员设置。新建、导入和重置 Key 后权限为「关闭」。
2. 在 Magpie 的「用量」中刷新「神盾 Aigis」。卡片会显示张数及最近到期时间。Key 仅覆盖套餐在分组内的部分模型时，只能查看该套餐的卡。
3. 按卡号、套餐和周期选择操作，确认后立即重置。完全重置会清零全部有效周期，窗口卡只影响确认框列出的周期。5 小时窗口从使用时刻重新计时。结果由该订阅的所有 Key 共享，操作无法撤回。

命令行用 `magpie quota action aigis` 列出操作，再执行 `magpie quota action aigis <操作ID>`。多账号时把 `aigis` 换成 `aigis/<账号或别名>`。持有授权 Key 的程序可直接核销，CLI 的 `--yes` 也会跳过确认。Magpie 的 `--card` 选项仅供 Codex 使用。

超过 4 张卡时，卡片提供最多 3 个快捷操作和「更多重置卡」指引。其余卡可在「钱包 → 额度重置卡」按编号使用。卡片变更后请刷新再选，遇到结果待确认时先核对用量和卡片状态。

### OpenCode 2.2.5

合并到 `opencode.json`，本地开发时把包名换为插件目录绝对路径。

```json
{ "plugins": ["opencode-aigis-auth"] }
```

运行 `opencode auth login aigis`，输入网关地址和 Key，再用 `opencode models` 查看 `aigis/` 开头的模型。切换连接后刷新模型清单。

### OpenCode 1.19.6

动态模式使用用户级配置。设置 `AIG_BASE_URL` 和 `AIG_API_KEY` 两个客户端环境变量，再合并以下内容。本地开发可使用插件的 `dist/index.js` 文件 URL。

```json
{
  "plugin": ["opencode-aigis-auth"],
  "provider": {
    "aigis": {
      "name": "神盾 Aigis",
      "options": { "baseURL": "{env:AIG_BASE_URL}", "apiKey": "{env:AIG_API_KEY}" }
    }
  }
}
```

重启后执行 `opencode models aigis`。交互登录 `opencode auth login --provider aigis` 的凭据在模型注册之后才可用，适合已手工配置 `aigis` 模型的用户。两种方式选择一种。旧网关可使用门户里 OpenCode 页签的静态片段。

### 故障排查

- **模型列表为空**。检查网关地址、Key 的模型白名单和分组允许的路由。目录接口返回 404 时，升级网关或使用门户提供的 OpenCode 静态配置。OpenCode 1.19.6 动态模式修改环境变量后需要重启。
- **额度不可用**。确认反向代理转发了上述两个 GET 接口。403 时检查来源 IP，429 时等限速窗口结束再刷新。Magpie 仅在网关只读接口明确报告 Key 失效时提示重登。
- **在 Windows 试用本地包**。将 npm 压缩包解压到固定目录，再执行 `magpie plugin add "C:\path\to\package"`。路径须指向同时包含 `package.json` 和 `dist` 的文件夹。

## English

This package discovers the models available to your Aigis API key. Use a gateway with `/v1/agent-config/models` and `/v1/quota`. Each key can read the shared account balance and the usage of plans covering its visible models. Enter secrets through the host password prompt or the client environment.

- **Magpie**. Install with `magpie plugin add opencode-aigis-auth` or point the command at a local build directory. Run `magpie plugin login aigis` and enter the gateway URL and key. Check `magpie quota aigis --json`. Enable reminders in Magpie to receive expiry notifications. The expiring amount accounts for outstanding debt. Aigis makes the final admission decision.
- **OpenCode 2.2.5**. Use the `plugins` example above. Run `opencode auth login aigis` and `opencode models`. For a local build, specify the absolute plugin directory.
- **OpenCode 1.19.6**. Use the `plugin` and `provider` example above. Set `AIG_BASE_URL` and `AIG_API_KEY` for discovery at startup, then run `opencode models aigis`. Interactive login alone requires preconfigured models. On older gateways, use the static OpenCode configuration from the Aigis portal.

### Magpie concurrency

Run `magpie provider refresh aigis` to refresh the catalog. When all known accounts report the same positive limit, the plugin supplies it as Magpie's per-account default (up to 1000). Manual settings take precedence. With different or missing limits, set each account manually. Usage refresh does not update the limit. Shared capacity, individual models, plans and upstream load can still cause 429 responses.

### Gemini routing

Starting with plugin 0.2.2, Magpie and OpenCode use only the native Gemini protocol for Gemini models. The plugin hides Gemini models without a confirmed native route. Run `magpie provider refresh aigis` after updating. Leave the model on Auto even if Magpie omits Gemini from the menu. Magpie 0.1.6755 then converts Chat, Responses (including Codex) and Messages requests through CodeAssist. If a manual protocol override triggers a local error, switch the model back to Auto and save.

### Codex remote compaction

The plugin provider declares `compaction: true`. With a Magpie version that supports this capability, refresh the Aigis provider and enable `remote_compaction = "v2"` in Codex. Native Responses models send `/compact` through Aigis. Responses-to-Chat models continue to use Codex local compaction. `seals` remains undeclared until Aigis OAuth session affinity has been verified.

### Reset cards in Magpie

Plugin 0.2.0 and Aigis 2.39.0 support manual resets. Sign in to the Aigis portal and edit the key to grant read or use access. Newly created, imported and rotated keys start with this permission off. A key needs access to all of the plan's models in its group to spend a card. A reset affects every key sharing the subscription.

Refresh Usage, choose a card by number, and check its plan and periods before confirming. The CLI lists actions with `magpie quota action aigis`. Run `magpie quota action aigis <action-id>` to select one. A client with use access can spend a card directly. If the result is uncertain, check Usage and the portal wallet before taking further action.

### Troubleshooting

Use Aigis 2.38.0 or later and forward both GET endpoints through your reverse proxy. If no models appear, check your key's model allowlist and group routes. A 403 calls for checking the source IP, and a 429 calls for waiting until the rate limit resets. Magpie asks you to sign in again when a gateway read confirms the key is invalid. On Windows, extract a local npm archive and pass the directory containing both `package.json` and `dist` to `magpie plugin add`.

## 开发 / Development

Use Node.js 26. The package ships precompiled ESM and declarations and supports installation with lifecycle scripts disabled.

```bash
npm ci
npm run lint
npm run typecheck
npm run build
npm test
npm pack --dry-run
```
