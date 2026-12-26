# opencode-freecode-auth

把 **Freecode**（freecode.sh）的 AI 服务接入 magpie / OpenCode，作为一个供应商使用。两种登录方式：

1. **使用本机 Freecode 登录** —— 读取本机 Freecode 桌面端的本地 relay（需要装并运行 Freecode 桌面端）。
2. **浏览器登录（设备码，无需安装 Freecode）** —— 插件自己做 OAuth 设备码登录，拿到 DPoP 凭证后直接调用 Freecode 的 API。

## 原理

### 方式一：本机 relay

Freecode 桌面端（Electron）在主进程里跑了一个本地 relay，监听 `127.0.0.1:<随机端口>`，对外提供 **Anthropic Messages 兼容**的接口：

```
POST http://127.0.0.1:<port>/v1/messages
Authorization: Bearer <relayKey>
```

relay 再用 Freecode 自己的 OAuth DPoP 凭证转发到 `https://api.freecode.sh/api/workspace/inference/v1/messages`。

端口和 key 每次 Freecode 重启都会变，写在：

```
%FREECODE_HOME% 或 ~/.freecode
  └─ native/desktop/config/opencode/opencode.json
       plugins[].options.relayOrigin  → http://127.0.0.1:<port>
       plugins[].options.relayKey     → 本次的 key
```

插件在**每次请求时重新读取**这个文件，所以 Freecode 重启、换端口、换 key 后无需重新登录。

### 方式二：设备码直连（无需安装 Freecode）

1. 请求 `POST https://auth.freecode.sh/api/auth/device/code`（`client_id=freecode-cli`，scope `openid profile email offline_access freecode:inference`，`resource=https://api.freecode.sh`）
2. 浏览器打开 `https://freecode.sh/activate?user_code=XXXX`，确认设备码
3. 插件用 DPoP 密钥轮询 `POST https://auth.freecode.sh/api/auth/oauth2/token`（`grant_type=urn:ietf:params:oauth:grant-type:device_code`，头 `dpop: <proof>`），拿到 `access_token` / `refresh_token`
4. 之后直连 `POST https://api.freecode.sh/api/workspace/inference/v1/messages`：
   - `authorization: DPoP <access>` + `dpop: <proof>`（ES256，`ath=sha256(access)`）
   - Freecode 桌面端头：`x-freecode-surface: desktop`、`x-freecode-version`、`x-freecode-platform`、`x-freecode-device-label`、`x-freecode-installation`、`x-freecode-conversation`、`x-freecode-desktop-funded-catalog`
   - `x-freecode-machine-identity`：硬件指纹（MachineGuid + UUID + CPU + MAC，`base64url({v,f,q,c})`），**必须**，否则上游返回 403 `device_verification_required`
   - **不带** `x-freecode-inference-progress`（带了上游会回 Freecode 私有 NDJSON 包装，AI SDK 无法解析）
5. 过期前由 `auth.refresh` 自动用 `refresh_token` 续期（同一 DPoP 密钥）

两种方式都把 `User-Agent` 固定为 Freecode 自己的 `opencode/latest/2.5.1/cli`——上游 Cloudflare 会拦截陌生 UA（Error 1010 `browser_signature_banned`）。

## 模型

从 `opencode.json` 的 `providers.freecode.models` 动态读取（没有本机 Freecode 时用默认列表）：

| 模型 id | 名称 | 上游 `model` 字段（插件自动改写） |
|---|---|---|
| `deepseek-4.1-flash` | DeepSeek 4.1 Flash 12-14 | `free` |
| `muse-ember` | Muse Ember 1.1 | `muse-ember` |
| `gemini-neon` | Gemini Helium | `gemini-neon` |

在 agent 里用 `freecode/deepseek-4.1-flash`、`freecode/muse-ember`、`freecode/gemini-neon` 指代。
旧 id `freecode/free` 仍保留为隐藏别名，已有配置无需修改也能继续调用。

## 安装

```bash
magpie plugin add <本目录路径>     # 文件夹就地加载
```

然后选一种方式登录：

```bash
# 方式一：本机装了 Freecode 桌面端（自动读取，无需输入）
magpie plugin login freecode "使用本机 Freecode 登录"

# 方式二：没装 Freecode —— 浏览器设备码登录
magpie plugin login freecode "浏览器登录（设备码，无需安装 Freecode）"
# 按提示在浏览器打开 https://freecode.sh/activate?user_code=XXXX 并确认

magpie provider test freecode     # 应输出 ✓ anthropic … · free
```

或在 magpie 应用里：插件 → 添加插件 → 填入本目录路径 → 在 Freecode 那一行点登录并选择方式。

## 前提

- 方式一：Freecode 桌面端正在运行并已登录。
- 方式二：不需要 Freecode 桌面端；需要一个 Freecode 账号（在浏览器里完成一次设备码确认）。插件会把 DPoP 私钥和 refresh token 保存在 magpie 的 `plugin-auth.json` 里。

## 多账号与调度

同一个供应商可以登录多个 Freecode 账号：

```bash
magpie plugin login freecode "浏览器登录（设备码，无需安装 Freecode）"   # 账号 A
magpie plugin login freecode "浏览器登录（设备码，无需安装 Freecode）"   # 账号 B（换一个 Freecode 账号在浏览器里确认）
magpie accounts            # 会列出 freecode、freecode#xxxxxx 两个账号
```

- 账号按 `accountId`（`access_token` JWT 的 `sub`）区分；不同账号保存为 `freecode`、`freecode#xxxxxx`。
- 每个账号独立保存 `access` / `refresh` / `dpopJwk` / `installationId`，`auth.refresh` 各自续期，互不影响。
- `auth.usage` 读取 `GET /api/workspace/usage?view=today` 与 `GET /api/workspace/funded-models`（以及 `/api/workspace/bootstrap` 的 tier/email），返回今日额度窗口和 Gemini Helium 活动额度窗口；`magpie quota` 和供应商页面的账号卡片可看每个账号的用量。
  - 设备码（oauth）账号：直接用账号自己的 access token 查询。
  - 本机 relay（api）账号：从 Freecode 桌面端的加密 `session.json` 借出 refresh token（DPAPI 解 Local State 的 AES key → 解 `v10` 密文），刷新一次后**把轮换后的 refresh token 写回 `session.json`**（桌面端继续可用），再用得到的 access token 查询；access 在内存缓存，避免频繁轮换。
- 调度由 magpie 完成：
  - 默认按账号顺序，遇到 429 / 5xx 自动切到下一个账号；
  - 路由组 `routing=usage` 会按 `auth.usage` 的剩余额度优先选账号（需要本插件提供的用量）；
  - 还支持 `rotate`（轮换）、`weight`（权重）、`pace`、`order` 等策略。

示例（把三个免费模型组成一个按额度调度的路由组，agent 选 `group/freecode-all`）：

```bash
magpie group add freecode-all models=freecode/deepseek-4.1-flash,freecode/muse-ember,freecode/gemini-neon routing=usage
```

注意：relay 账号的额度依赖本机 Freecode 桌面端在运行（`~/.freecode` 与 `%APPDATA%\freecode-desktop\Local State` 存在）；桌面端未运行/未登录时该项显示为空，不影响正常调用（调用走 relay）。

## 测试

```bash
sb=$(mktemp -d)
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./opencode-freecode-auth </dev/null
m plugin login freecode
m provider test freecode
```

## 文件

- `index.mjs` — 插件实现（`config` / `auth`（两种 method + refresh）/ `provider.models`，relay 与直连两种 fetch）
- `package.json` — 包描述与 `magpie` 字段（`magpie.icon` 内嵌 Freecode 桌面端图标）
- `icon.png` — 从 `resources/freecode.ico` 转出的 256×256 PNG（即 `magpie.icon` 的 data URI 来源）

---

## 致谢

感谢 [LinuxDO 论坛](https://linux.do/) 提供交流与分享平台。

