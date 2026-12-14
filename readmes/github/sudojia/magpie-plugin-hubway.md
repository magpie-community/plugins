# magpie-plugin-hubway

[HUBWAY](https://hubway.cc)（`hubway.cc` / `z.hubway.cc`）的独立 **Magpie / Agent2API** 提供商插件，集成浏览器登录、网页令牌登录、账号内 API Key 选择、多账号管理、余额/额度查询、每日签到与网关对话能力。

## 功能特性

- **三种登录方式**
  1. **HUBWAY 浏览器登录（支持自动签到）**：一键拉起独立临时配置目录的 Chrome / Edge 浏览器窗口打开 `https://hubway.cc/login`。登录成功后读取账号现有 API Key；只有一把时自动使用，多把时在浏览器窗口内显示选择列表，不解析 HUBWAY 页面结构。
  2. **HUBWAY 网页令牌（支持自动签到）**：手动粘贴 `auth_token`（或含 `auth_token` / `refresh_token` 的 JSON）。输入有效令牌后，登录表单会列出账号内可用的 API Key，供你选择用于模型列表与对话的 Key。
  3. **HUBWAY API key（仅接口调用，无法签到）**：仅配置已有的 `sk-...` 密钥用于模型推理（无网页会话时签到会提示 `ineligible`）。
- **API Key 选择与持久化**
  - 同时展示 Key 名称、所属分组与脱敏 Key（如 `codex · GPT-0.16 [全模型满智] · sk-cb5...2a8f`）。
  - 选择结果会保存到账号，后续请求固定使用该 Key；已选 Key 被删除或禁用时会明确提示重新登录。
  - 不会在多把 Key 中静默挑一把，避免误选生图、专用分组等无法获取模型的 Key。
- **每日签到（`/daily-benefits`）**
  - 自动对接 `GET /api/v1/checkins/access`、`GET /api/v1/checkins/overview`、`POST /api/v1/checkins/claim`。
  - 支持读取当日签到状态（`claimed` / `done` / `inactive` / `ineligible` / `captcha` / `failed`）、本月累计签到天数、连续签到天数、奖励金额（如 `$0.50`）与北京时间次日 `00:00` 重置时间。
  - 会话 `401` 过期时自动使用 `refresh_token` 调用 `/api/v1/auth/refresh` 续期并写回账号凭据。
- **余额与额度查询**
  - 读取账户钱包余额（USD）、活跃订阅额度、今日消费统计以及每日签到状态卡片。
- **网关对话与模型列表**
  - 拉取 `https://z.hubway.cc/v1/models` 实时模型列表，并统一通过 **OpenAI 原生 Responses**（`@ai-sdk/openai` → `/v1/responses`）发起对话。
  - 按模型来源切换协议族：Claude → `@ai-sdk/anthropic`（`/v1/messages`），Gemini → `@ai-sdk/google`（`/v1beta`），其余（`gpt-*`、`codex`、`o*`、`deepseek` 等）→ `@ai-sdk/openai`。
  - 模型列表与 API Key 解析结果在进程内缓存（模型 10 分钟、Key 5 分钟），网关抖动时回落到上一次成功结果；账号余额/额度缓存 60 秒。

## 在 Agent2API 中安装

- **插件市场搜索**：打开 Agent2API → **「插件 → 提供商插件」**，搜索 **`hubway`** 一键安装。
- **GitHub 仓库安装**：在 Agent2API **「插件」** 的远程安装中输入：
  - `sudojia/magpie-plugin-hubway`
  - 或 `https://github.com/sudojia/magpie-plugin-hubway`

## 在 `magpie` 中安装

```sh
magpie plugin add sudojia/magpie-plugin-hubway
magpie plugin login hubway
magpie accounts checkin
```

## 登录与使用

1. 安装并启用 **HUBWAY** 插件后，前往 **「账号」** → 添加 **HUBWAY** 账号。
2. 选择 **「HUBWAY 浏览器登录（支持自动签到）」**，完成登录；该方式由插件直接打开独立浏览器，不需要再选择「打开方式」或「不自动打开浏览器」。若账号有多把 API Key，在浏览器窗口中选择用于模型的 Key。
3. 也可以选择 **「HUBWAY 网页令牌」**，输入令牌后从动态出现的下拉框中选择 API Key。
4. 前往 **「签到中心」** 即可手动或定时自动执行每日签到。

## 可选配置

- `panelUrl`：默认 `https://hubway.cc`
- `baseUrl`：默认 `https://z.hubway.cc/v1`
- 插件开关 `autoCreateKey`（默认开启）：账号完全没有可用 API Key 时，自动在可用分组创建一个 Key。账号已有多把 Key 时不会替你选择。
- 环境变量 `HUBWAY_BROWSER`：当系统未自动检测到 Chrome / Edge 时，可指定浏览器可执行文件路径。

## 选择正确的 API Key

HUBWAY 可能同时提供生图、视频、全模型等不同分组的 Key。用于 Agent2API 的模型列表和对话时，请选择带有“全模型”或通用对话分组标签的 Key。

- **浏览器登录**：登录完成且检测到多把可用 Key 后，插件会显示 Key 选择窗口。选择后点击「使用选中的 API Key」。
- **网页令牌登录**：粘贴令牌后，在「选择用于模型列表与对话的 API Key」下拉框中选择。只有一把 Key 时会自动选中。
- 如果 Key 列表尚未出现，请先确认网页令牌有效；也可以直接在「手动填写 API Key」字段粘贴 `sk-...`。
- 如果账号是在旧版本中登录的，已保存的 Key 不会自动更换。请重新登录该账号并重新选择 Key。

### 获取模型失败或对话提示 Key 无权限

通常是当前 Key 属于生图或专用分组。请重新登录 HUBWAY 账号，选择“全模型”分组的 Key；也可以先在 HUBWAY 的「API 密钥」页面确认该 Key 可用，再用「HUBWAY API key」方式添加。

## 运行测试

```sh
node --test test/hubway.test.mjs
```
