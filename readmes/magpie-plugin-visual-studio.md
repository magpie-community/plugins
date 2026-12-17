# magpie-plugin-visual-studio

把 [Magpie](https://github.com/yetone/magpie) 接入 Visual Studio 2026（18.x）GitHub Copilot 的 Magpie Agent 插件：
在 Magpie 的 Agents 页点一下，就把 Magpie 网关和当前模型列表写进 Visual Studio 的「自带模型（BYOK）」配置；
断开时把 Visual Studio 原来的配置原样还回去。

## 它做什么

- 在 Magpie 的 Agents 页把 `Visual Studio` 接入 Magpie 网关；
- 把 Magpie 当前可用的聊天模型（上下文窗口、最大输出、是否支持图片）写进
  `%LOCALAPPDATA%\Microsoft\VisualStudio\Copilot\BringYourOwnModel\ConfiguredBringYourOwnModel_v2.json`，
  在 Visual Studio 的 Copilot Chat 模型下拉里直接选 Magpie 的模型；
- 每次同步都保留你在 Visual Studio 里的改动：Manage Models 里取消勾选的模型保持取消，
  你自己添加的自定义模型原样追加；
- 断开连接后自动还原：文件没有被别的东西改过就按字节写回备份；你在 Visual Studio 里加过的模型
  会以独立（非 Magpie 管理）的 provider 留下，不会丢；
- 文件正在被 Visual Studio 写入（JSON 不完整）时跳过本轮，绝不覆盖坏文件。

## 架构

```mermaid
flowchart LR
  A["Magpie Agents 页<br/>选模型 / 断开"] -->|"connect() 返回 { byok }"| B["state.json<br/>Magpie 管理"]
  B -->|"fs.watch + 2s 轮询"| C["index.mjs<br/>Bun 运行时"]
  C --> D["lib/sync.mjs<br/>合并 / 还原"]
  D <--> F["bridge.json + backup.json<br/>ReferenceId 与原始备份"]
  D -->|"原子写入"| E["ConfiguredBringYourOwnModel_v2.json<br/>Visual Studio BYOK"]
  B -. "断开：byok 被移除" .-> C
  C -. "按备份还原 / 保留自建模型" .-> E
```

Magpie 的 agent 插件契约（`internal/agentplug`）只把 `connect()` 返回的键写进一个 JSON 文件，
而 Visual Studio 的 BYOK 文件是**顶层数组**，还要和已有 provider、模型勾选状态合并。
所以插件拆成两半：

| 文件 | 运行环境 | 职责 |
| --- | --- | --- |
| [vs-copilot.agent.js](./vs-copilot.agent.js) | Magpie 进程内的 moejs 沙盒（无 Node API） | 声明 agent；`connect()` 把网关地址、模型列表翻成一份 `byok` 期望状态 |
| [index.mjs](./index.mjs) | Magpie 共享的 Bun 宿主 | 监视 `state.json`，驱动同步；初始化空状态文件让 Agents 页能发现本 agent |
| [lib/sync.mjs](./lib/sync.mjs) | Bun / Node | 单次对账（同步 / 还原）、状态快照，纯文件逻辑、可单测 |
| [lib/vs.mjs](./lib/vs.mjs) | Bun / Node | Visual Studio BYOK 结构的纯函数：校验、合并、构建 provider |
| [lib/paths.mjs](./lib/paths.mjs) | Bun / Node | 默认路径与环境变量覆盖 |
| [bin/vs-copilot-byok.mjs](./bin/vs-copilot-byok.mjs) | Node CLI | `status` / `sync` / `restore`，排障与卸载用 |

### 数据流

1. 在 Magpie Agents 页选择模型，Magpie 调用 `connect({ gateway, model, models })`，
   把返回的 `byok` 对象和 `model` 键写进 `~/.config/magpie/vs-copilot-byok/state.json`；
2. `index.mjs` 通过 `fs.watch`（60ms 防抖）和每 2 秒一次的兜底轮询发现变化，调用 `syncOnce()`；
3. `syncOnce()` 读取 `state.json`，构造 provider 条目并用「临时文件 + rename」原子更新
   `ConfiguredBringYourOwnModel_v2.json`；首次写入前把原文件内容存进 `backup.json`，
   把稳定的 `ReferenceId` 和本次生成的模型 id 存进 `bridge.json`；
4. 断开时 Magpie 从 `state.json` 移除 `byok`，`syncOnce()` 还原 Visual Studio 文件并清理
   `bridge.json` / `backup.json`。

### 合并与还原规则

- **身份**：Magpie 的 provider 由 `Name: "openai-compatible"` + `UserConfigurationId: "magpie"` 标识，
  `ReferenceId` 首次生成后保持不变，Magpie 重启或同步多次也不会变；
- **同步**：`mergeModels()` 为 Magpie 模型保留已有条目上的 `IsSelected` 勾选状态；
  在 Visual Studio 里新增的模型原样追加到同一个 provider 的 `Models` 末尾；其他 provider 一字不动；
- **断开**：
  - 文件内容仍等于「备份 + 我们的 provider」时，直接写回 `backup.json` 里的原始字节；
  - 文件被 Visual Studio 改过时，只移除我们的 provider，再把你在 Visual Studio 里加的模型放进一个
    `UserConfigurationId: ""` 的 provider 保留下来；
  - 原文件本来不存在时，删除插件创建的文件；
- **容错**：`state.json` 写了一半（非法 JSON）或 `byok` 不完整（没有 URL / 没有合法模型）时标记为
  `waiting` 并保持现状；Visual Studio 文件解析失败同样跳过，不覆盖。

更细的字段说明、URL 语义和示例见 [docs/vs-byok-format.md](./docs/vs-byok-format.md)。

## 安装

需要 Magpie ≥ 0.1.6157（agent 插件契约）与 Windows 上的 Visual Studio 2026（18.x，安装 GitHub Copilot 组件）。

```powershell
# 在仓库目录里直接安装本地路径
magpie plugin add .

# 或从 GitHub 安装
magpie plugin add github:SalicylicAcid/magpie-plugin-visual-studio

# 市场收录后也可以直接按包名安装
magpie plugin add magpie-plugin-visual-studio
```

安装后在 Magpie 里重启插件宿主（或在 Plugins 页启用插件），打开 **Agents** 页，
找到 **Visual Studio**，在模型下拉里选一个 Magpie 模型即接入。
然后**重启 Visual Studio**，Copilot Chat 的模型下拉里就能看到 Magpie 的模型。

> Visual Studio 只在启动时读取 BYOK 列表，之后每次模型列表变动也需要重启 Visual Studio 才生效。

## 使用

- **切换模型列表**：Magpie 的模型目录变化时（模型增删、上下文变化），插件会自动重写 Visual Studio 的
  provider；重启 Visual Studio 生效。
- **在 Visual Studio 里管理模型**：`Manage Models` 里取消勾选某个模型后，下次同步不会把它重新勾上；
  自己添加的自定义模型会保留。
- **断开**：在 Magpie Agents 页把该 agent 的模型切回你自己的模型或关闭它，插件自动还原
  Visual Studio 的 BYOK 文件；重启 Visual Studio 生效。
- **卸载**：先断开，再 `magpie plugin remove ...`（或直接从 Magpie Plugins 页卸载）。

### 设置思考强度（reasoning effort）

Visual Studio 的 BYOK 模型条目里没有思考强度字段，VS 内部确实没有这个选项。这个插件把这个设置
接到了 Magpie 的 **Agents** 页：

1. `vs-copilot.agent.js` 里声明了 `effort: true`，并用 `ua: ["openai"]` 认领 Visual Studio
   Copilot 所用 OpenAI .NET SDK 的 User-Agent（`OpenAI/...`）；
2. 因此 Magpie Agents 页的 **Visual Studio** 行会显示一个 `effort` / 思考强度下拉框，
   第一项是默认（不干预），其余是当前模型支持的级别（如 `low`、`medium`、`high`、`xhigh`、`max`）；
3. 选择后写入 `~/.config/magpie/settings.json` 的 `agentEfforts.vs-copilot`，
   Magpie 网关在转发该 agent 的请求时，对会推理的模型用这个级别覆盖请求的
   `reasoning_effort`（Anthropic / Responses 等协议由网关翻译），非推理模型不生效；
4. 改完对下一个请求立即生效，Visual Studio 侧不需要任何设置或重启。

#### 不同模型支持的档位不一样怎么办

- Agents 页下拉框里的选项（`none` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`）是
  **所有可用模型档位的并集**，只是一个「目标档位」，不要求每个模型都原生支持；
- 转发时 Magpie 会按**具体模型**实际支持的档位做就近适配（`catalog.NearestEffort`）：
  顺序为 `none < minimal < low < medium < high < xhigh < max < ultra`，距离相同取更高档。
  例如选 `max` 时，只支持到 `high` 的模型按 `high` 发送，支持 `max` 的按 `max` 发送；
  只支持 `high`/`max` 的模型选 `xhigh` 时按 `max` 发送；模型档位未知时原样发送（`xhigh` 降为 `high`）。
  如果上游返回 400 并列出它真正接受的档位，网关会记住并用最近档位自动重试一次；
- 非推理模型（`reasoning: false`）不会注入任何 effort；
- 如果需要**精确固定某个模型的档位**，可以在 Magpie 的 Routing 组里使用带档位的成员
  （`provider/model:level`，例如 `auto/glm-5.4:max`），然后在 VS 里选这个组；
  组成员固定的档位优先于 agent 级 effort。

#### 默认推理强度是什么

- 保持第一项「默认」（`agentEfforts.vs-copilot` 未设置）时，Magpie **不添加也不覆盖**
  `reasoning_effort`；VS 的 OpenAI .NET SDK 自身也不发送这个字段，请求原样到达上游，
  使用**该模型/供应商自己的默认推理强度**（各不相同，Magpie 不定义统一默认值；
  很多推理模型默认就开启思考，从 usage 记录里没有 `effort` 字段却仍有 reasoning tokens 也能看到）；
- 选了具体档位（如 `high`）后，网关才会对推理模型按上一条规则写入适配后的档位（`none` 表示关闭思考）。

如果 Agents 页暂时没出现这个下拉框，确认插件已被 Magpie 重新加载，并已把 **Visual Studio**
接到 Magpie 模型上；也可以直接编辑 `~/.config/magpie/settings.json`：

```json
{
  "agentEfforts": {
    "vs-copilot": "high"
  }
}
```

注意：`ua: ["openai"]` 会把所有 User-Agent 以 `OpenAI/` 开头的官方 OpenAI SDK 调用都归到
`vs-copilot`（使用统计、路由规则、思考强度都按它算）。如果本机还有别的 OpenAI SDK 客户端，
且不希望它们共用这个思考强度，请不要在当前阶段设置它，或给那些客户端换一个独有的 User-Agent。
（不声明 `ua` 时 VS 的调用会被记成 `OpenAI`，此时只有 `agentEfforts.openai` 才会生效，而且会影响所有
OpenAI SDK 调用，所以插件默认采用 `ua` 认领的方式。）

### Visual Studio 18.11+ 的限制

Visual Studio 18.11 起对自定义端点加了 gate：自定义模型在 Ask / Edit 模式下不可选，
首次选择还会弹「为所有客户端启用」的确认框并因为向 GitHub 查询不存在的模型策略而卡住。
本插件只负责把模型正确接进 BYOK 列表，**不修改 Visual Studio 的二进制文件**。
需要解除 gate 时，可参考 [xiaoqishitou/vs-copilot-byok](https://github.com/xiaoqishitou/vs-copilot-byok)
的 IL 补丁方案（需要管理员权限，随 Visual Studio 更新失效）。

Magpie 网关对 loopback 上的本机请求不要求 API Key，Visual Studio 的 BYOK 文件本身也不保存 Key，
所以配置里没有密钥，只有网关地址。

## CLI 与排障

```powershell
node bin/vs-copilot-byok.mjs status    # 查看 state / bridge / backup / 目标文件概况
node bin/vs-copilot-byok.mjs sync      # 立刻做一次同步
node bin/vs-copilot-byok.mjs restore   # 强制从备份还原（卸载残留时用）
node bin/vs-copilot-byok.mjs status --json
```

所有路径都能用环境变量覆盖，方便在不碰真实 Visual Studio 文件的情况下验证：

| 环境变量 | 默认值 |
| --- | --- |
| `MAGPIE_VS_COPILOT_CONFIG_DIR` | `~/.config/magpie/vs-copilot-byok` |
| `MAGPIE_VS_COPILOT_STATE_FILE` | `<configDir>/state.json` |
| `MAGPIE_VS_COPILOT_BRIDGE_FILE` | `<configDir>/bridge.json` |
| `MAGPIE_VS_COPILOT_BACKUP_FILE` | `<configDir>/backup.json` |
| `MAGPIE_VS_COPILOT_BYOK_FILE` | `%LOCALAPPDATA%\Microsoft\VisualStudio\Copilot\BringYourOwnModel\ConfiguredBringYourOwnModel_v2.json` |

常见 `status` 结果：

- `state: connected, N models` + `target: 1 provider(s), N Magpie model(s)`：已接入；
- `state: not connected` + `target: ...`：已断开但目标文件里还有残留，下一次同步或
  `restore` 会清理；
- `skipped (visual-studio-not-found)`：本机没有 Visual Studio 的用户数据目录，不会凭空创建文件；
- `waiting (target-unreadable)`：Visual Studio 正在写文件或文件损坏，插件会继续重试，不覆盖。

## 开发

```powershell
npm test            # node --test，覆盖 agent 契约、BYOK 合并/还原与运行时监视
npm run status
npm run sync
```

测试全部在临时目录里跑（通过 `MAGPIE_VS_COPILOT_BYOK_FILE` 等环境变量重定向），不会读写真实的
Visual Studio 配置。

## 许可

MIT。Visual Studio 名称与图标归 Microsoft 所有，仅用于标识本插件的接入目标。
