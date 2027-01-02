# magpie-agent-musepi

[English](#english) | [中文](#中文)

MusePi as an agent on magpie's Agents page: pick one of magpie's models for it, wire decision/image/video models and library paths, and switch it off to put MusePi's own config back.

把 MusePi 接入 magpie 的 Agent 页：在 magpie 里直接为它选择对话模型、同步审批/图像/视频模型与库路径，关掉即恢复原有配置。

---

## English

### Install

```sh
magpie plugin add github:MuseLinn/magpie-agent-musepi
```

Or install from npm:

```sh
magpie plugin add npm:@musepi/magpie-agent-musepi
```

Then connect **MusePi** on the Agents page and pick a model. In the desktop app, go to **Settings → Plugins** and add the same address.

### What it writes

- **`~/.musepi/agent/models.yml`** — writes provider `magpie` with the gateway URL, `auth: apiKey`, the key magpie keeps for MusePi, `headers: { "User-Agent": "musepi" }`, and `compat.promptCacheSessionHeader: x-session-affinity` (pins a session to the upstream holding its cached prefix; in tests the same session read 8–13% from cache without it vs. ~80% with it). Explicit `auth: apiKey` keeps custom `anthropic-messages` models out of MusePi's implicit OAuth request shaping, preserving `User-Agent: musepi` and standard API-key headers. Models written under `magpie`:
  - **Chat models** — window, output budget, per-million pricing, image input, thinking ladder, and the native wire API magpie relays each model on:
    - `/v1beta/models*` → `google-generative-ai` at `<gateway>/v1beta` (preserves Gemini thought signatures; Gemini 1.x/2.x use `budget`, Gemini 3+ use `google-level`).
    - `/v1/messages` → `anthropic-messages` (keeps Claude thinking signatures across tool turns).
    - `/v1/responses` → `openai-responses` at `<gateway>/v1`.
    - Fallback → `openai-completions`.
  - **Decision models** (`decisionModels`) — written with `kind: decision` and `api: openai-decisions` (`/v1/decisions`) or `system-one` (`/v1/systemone`) at `<gateway>/v1`.
  - **Image & video models** (`imageModels`, `videoModels`, forward-compatible) — written with `kind: image` (`api: openai-images`, plus `input: ["text", "image"]` when image editing/input is supported) and `kind: video` (`api: openai-videos`) at `<gateway>/v1` when a magpie build passes them (upstream `yetone/magpie` does not currently send `imageModels` or `videoModels` to JS agent plugins).
- **`~/.musepi/agent/config.yml`** — sets `modelRoles.default` (the default model for new sessions) to `magpie/<provider>/<model>`.
- **Agent setting (`default-thinking-level`, Advanced)** — optional choice in magpie's Agent Settings panel that writes `defaultThinkingLevel` (`auto` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`) in `~/.musepi/agent/config.yml` for new MusePi sessions, separate from the row's gateway-side `effort` override.
- **Library paths** — declares MusePi's instructions (`~/.musepi/agent/AGENTS.md`), MCP config (`~/.musepi/agent/mcp.json`, format `omp`), and skills directory (`~/.musepi/agent/skills`) for magpie's library management.

Disconnecting restores the previous values in those files; an empty table created by magpie stays.

### Notes

- **Default folder only.** A named profile (`MUSEPI_HOME`, `MUSEPI_PROFILE`), `PI_CONFIG_DIR`, or a custom Linux XDG data root moves MusePi's files outside the default path.
- **MusePi 0.7.7 and earlier reject `promptCacheSessionHeader`.** Because `models.yml` is strictly validated, an older MusePi rejects the whole file. Upgrade MusePi, or remove that line (only session pinning is lost).
- **Snapshot behavior.** The model list is a snapshot of magpie's catalog at the time the agent last connected. MusePi re-reads `models.yml` when its model picker opens.
- **Direct models (`own`).** MusePi's own chat models from other providers in `models.yml` remain one click away in the row's picker; non-chat models (`image`, `video`, `decision`) are filtered out from chat picks.
- **Thinking level.** The thinking level chosen on magpie's Agents row is applied at the gateway and writes nothing to MusePi's files, preserving MusePi's own per-session level (including `auto`).
- **Older magpie (0.1.4295)** removed `modelRoles.default` on disconnect; current builds restore it.

### Develop & Publish

```sh
node --test "test/*.test.mjs"
magpie plugin add .       # connect directly from the local folder
```

The repository needs the `magpie-plugin` topic for magpie to list it under **Plugins → Discover → Unofficial**. Design notes live in `docs/design.md` and verified runs in `VERIFICATION.md`.

---

## 中文

### 安装

```sh
magpie plugin add github:MuseLinn/magpie-agent-musepi
```

或通过 npm 安装：

```sh
magpie plugin add npm:@musepi/magpie-agent-musepi
```

安装后在 magpie 的 **Agents** 页连接 **MusePi** 并选择模型即可；在客户端里也可以通过 **设置 → 插件（Settings → Plugins）** 填入上述地址添加。

### 写入与同步内容

- **`~/.musepi/agent/models.yml`** — 写入 `magpie` 供应商配置，包含网关地址、`auth: apiKey`、magpie 为 MusePi 分配的密钥、`headers: { "User-Agent": "musepi" }`，以及 `compat.promptCacheSessionHeader: x-session-affinity`（将同一会话固定到已缓存前缀的上游；实测不带该头时缓存命中率约 8–13%，带上后可达约 80%）。显式 `auth: apiKey` 可避免自定义 `anthropic-messages` 模型被 MusePi 隐式当作 OAuth 形态处理，从而保留 `User-Agent: musepi` 与标准 API key 请求头。同步写入的模型包括：
  - **对话模型** — 上下文窗口、最大输出、每百万 token 价格、图像输入能力、思考等级阶梯，以及 magpie 中继所对应的原生协议：
    - `/v1beta/models*` → `google-generative-ai`（指向 `<gateway>/v1beta`，保留 Gemini 思考签名；Gemini 1.x/2.x 使用 `budget`，Gemini 3+ 使用 `google-level`）。
    - `/v1/messages` → `anthropic-messages`（保留 Claude 工具轮次间的思考签名）。
    - `/v1/responses` → `openai-responses`（指向 `<gateway>/v1`）。
    - 其余回退到 `openai-completions`。
  - **决策/审批模型（`decisionModels`）** — 写入 `kind: decision`，按网关暴露的端点选择 `openai-decisions`（`/v1/decisions`）或 `system-one`（`/v1/systemone`），指向 `<gateway>/v1`。
  - **图像与视频模型（`imageModels`、`videoModels`，前向兼容）** — 当 magpie 传入这两个字段时，分别写入 `kind: image`（`api: openai-images`，支持图生图/图像输入时附加 `input: ["text", "image"]`）和 `kind: video`（`api: openai-videos`），均指向 `<gateway>/v1`（注意：上游 `yetone/magpie` 目前尚未向 JS agent 插件透传 `imageModels` / `videoModels`）。
- **`~/.musepi/agent/config.yml`** — 将新会话默认模型 `modelRoles.default` 设为 `magpie/<provider>/<model>`。
- **Agent 设置项（`default-thinking-level`，高级）** — 在 magpie 的 Agent 设置面板中可选设置 MusePi 新会话默认思考等级（写入 `~/.musepi/agent/config.yml` 的 `defaultThinkingLevel`，支持 `auto` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`），与行上的 magpie 网关侧 `effort` 覆盖相互独立。
- **库路径声明（`library`）** — 向 magpie 声明 MusePi 的指令文件（`~/.musepi/agent/AGENTS.md`）、MCP 配置（`~/.musepi/agent/mcp.json`，格式 `omp`）与技能目录（`~/.musepi/agent/skills`）。

断开连接后会自动恢复上述文件原有的配置；由 magpie 新建的空表会保留。

### 注意事项

- **仅支持默认配置目录。** 如果设置了 `MUSEPI_HOME`、`MUSEPI_PROFILE`、`PI_CONFIG_DIR` 或自定义 Linux XDG 目录，MusePi 会读取移动后的路径，magpie 写入默认路径将不会生效。
- **MusePi 0.7.7 及更早版本会拒绝 `promptCacheSessionHeader`。** 旧版对 `models.yml` 做严格校验，遇到未知字段会导致整份文件失效；请升级 MusePi，或手动删掉该行（仅损失会话亲和缓存固定）。
- **模型列表为连接时快照。** 列表反映最近一次连接时 magpie 的模型目录；MusePi 会在打开模型选择器时重新读取 `models.yml`。
- **自有直连模型（`own`）。** `models.yml` 中其他供应商声明的对话模型仍可在 Agent 行的选择器里一键切回，非对话模型（`image`、`video`、`decision`）会自动从对话选项中过滤。
- **思考等级。** 在 magpie 行上选择的思考等级只在网关侧生效，不会改写 MusePi 本地文件，会话自身的思考等级（含 `auto`）保持不变。
- **旧版 magpie（0.1.4295）** 断开时会直接删除 `modelRoles.default`，当前版本会正常恢复原值。

### 开发与发布

```sh
node --test "test/*.test.mjs"
magpie plugin add .       # 直接从本地目录加载调试
```

GitHub 仓库需添加 `magpie-plugin` 主题标签，才能出现在 magpie 的 **Plugins → Discover → Unofficial** 列表中。设计说明见 `docs/design.md`，实测记录见 `VERIFICATION.md`。
