# pixai-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

[PixAI.art](https://pixai.art/zh)（动漫风 AI 绘图平台）的 **Magpie / OpenCode Provider 插件**：把 PixAI 的生图能力反代成标准 OpenAI 兼容接口（`/v1/chat/completions` 与 `/v1/images/generations`），并提供积分余额卡片和**每日自动签到**。

> 非官方社区插件，走 PixAI 网页端接口（`api.pixai.art/v2` 与 GraphQL），使用自己的 PixAI 账号，**每张图都会消耗账号积分**，账号风险自负。

## 核心能力

- **两种登录方式**
  1. **浏览器登录**：拉起一个独立的临时 Chromium 窗口（全新配置目录，不读你日常浏览器的任何数据），你用邮箱 / Google / Discord 等方式登录，插件读取该窗口里 PixAI 自己的 `user_token` 登录 Cookie，登录成功后窗口自动关闭并清理。
  2. **粘贴 Token / API Key**：网页登录后 F12 → Application（应用）→ Cookies → `https://pixai.art` → 复制 `user_token` 的值；PixAI 会员在个人设置里创建的 API Key 也可以直接粘贴。适合无桌面的服务器。
- **实时模型目录**：读取 PixAI 官方预设（`GET /v2/generation-model/preset`，10 分钟缓存，失败回退内置快照），当前包括 `tsubaki-3.5`、`tsubaki-3.5-flash`、`tsubaki.3`、`tsubaki.3-flash`、`tsubaki.2`、`haruka-v2`、`hoshino-v2`、`nagi` 等 17 个生图模型。
  - **任意社区模型**：模型名直接填 **模型版本 ID**（模型页 URL `https://pixai.art/model/<id>/<versionId>` 的最后一段）即可调用。
- **聊天即出图**：在任何支持 OpenAI 的客户端里选 `pixai/<模型>`，最后一条用户消息就是提示词，回复是 Markdown 图片 + 一行参数说明（比例 · 尺寸 · seed · 消耗积分）。流式模式在任务完成前只发 SSE 心跳，完成后一次性输出图片。
- **`/v1/images/generations`**：支持 `n`、`size`（如 `1024x1536` 会自动映射到最接近的 PixAI 比例）、`response_format: "b64_json"`、`negative_prompt`、`seed`。
- **积分卡片**：总积分（付费 + 赠送）、付费积分、今日签到状态与下次可领时间。
- **每日签到**：Magpie 每天触发一次 `checkin`，插件先查 `GET /v2/claim/pixai-daily-credits`，未领取才 `POST` 领取（免费账号每天 10,000 积分，00:00 UTC = 北京时间 08:00 重置）。
  - ⚠️ PixAI 网页端领取时带有 Cloudflare Turnstile 人机验证（接口返回 `captchaMode: "managed"`）。**插件不会、也不会尝试绕过人机验证**：如果服务端要求验证，签到会失败并提示你打开 [pixai.art](https://pixai.art/zh) 手动点一下领取。

## 提示词参数

在聊天消息里可以直接写参数（不认识的 `--xxx` 会原样保留在提示词里）：

| 参数 | 说明 |
|---|---|
| `--ar 16:9` | 比例：`1:1` `2:3` `3:2` `3:4` `4:3` `3:5` `5:3` `9:16` `16:9` `1:3` `3:1` |
| `--size 1.5k` | 尺寸档位：`1k`（默认）/ `1.5k` |
| `--n 4` | 一次出 4 张（PixAI 只支持 1 或 4，积分 ×4） |
| `--seed 123` | 固定种子 |
| `--neg 文字` | 负面提示词（Tsubaki Flash 系列不支持，会自动忽略） |
| `--mode ultra` | 推理档位：Tsubaki 3.5 / Tsubaki.3 支持 `pro` `ultra`，Tsubaki.2 支持 `lite` `standard` `pro` `ultra` |
| `--style chibi` | Tsubaki 系列风格预设（如 `chibi`、`pencil-sketch`、`retro-tv-anime`…） |
| `--focus female` | Tsubaki 3.5 系列：`male` / `female` 角色优化 |
| `--helper off` | 关闭 PixAI 提示词助手（`on` / `off` / `low` / `medium`） |

例：`银发少女手捧一只喜鹊，水彩风 --ar 3:4 --n 4`

## 插件选项

| key | 默认 | 说明 |
|---|---|---|
| `prompt_helper` | 开 | PixAI 提示词助手，生成前自动润色提示词 |
| `hd_size` | 关 | 默认按 1.5K 档位出图（更清晰，更费积分） |
| `inline_images` | 关 | 把图片以 base64 data URL 写进回复（PixAI 图片链接不会永久保留） |

## 安装与使用

```bash
# 从 npm 安装
magpie plugin add pixai-bridge

# 登录（选“浏览器登录”或“粘贴 Token / API Key”）
magpie plugin login pixai
```

调用示例（Magpie 网关）：

```bash
curl http://127.0.0.1:3425/v1/chat/completions \
  -H 'Authorization: Bearer magpie' -H 'Content-Type: application/json' \
  -d '{"model":"pixai/tsubaki-3.5-flash","messages":[{"role":"user","content":"a magpie on a cherry branch --ar 3:4"}]}'

curl http://127.0.0.1:3425/v1/images/generations \
  -H 'Authorization: Bearer magpie' -H 'Content-Type: application/json' \
  -d '{"model":"pixai/tsubaki-3.5-flash","prompt":"a magpie on a cherry branch","size":"1024x1536"}'
```

### 独立 OpenAI 兼容代理（不装 Magpie 也能用）

```bash
PIXAI_TOKEN='<user_token 或 API Key>' npx -p pixai-bridge pixai-bridge-api
# 监听 http://127.0.0.1:3498，启动时打印一个本地 API Key，用它作为 Bearer 调 /v1/models、/v1/chat/completions、/v1/images/generations
```

环境变量：`HOST`、`PORT`、`PIXAI_BRIDGE_API_KEY`（自定义本地 Key）、`PIXAI_PROMPT_HELPER=0`、`PIXAI_HD_SIZE=1`、`PIXAI_INLINE_IMAGES=1`。

## 错误映射

| PixAI | 返回 |
|---|---|
| 未登录 / Token 过期 | `401 authentication_error`（Magpie 提示重新登录） |
| `INSUFFICIENT_BALANCE` 积分不足、`WAITING_NUM_EXCEEDED` 排队超限 | `429 rate_limit_error`（路由组可切换到其它渠道） |
| `NSFW_PROMPT_REJECTED` | `400 content_policy_violation` |
| 任务失败 | `502`，附 PixAI 给出的失败原因 |

流式请求会先创建任务、确认没有被拒，再返回 `200` SSE，所以上面这些错误都是真正的 HTTP 错误码。

## 隐私与凭据

- 只访问 `api.pixai.art`、`pixai.art` 与图片 CDN `images-ng.pixai.art`，无任何统计上报。
- 只读取插件自己拉起的登录窗口里 PixAI 的 `user_token` Cookie；不读取日常浏览器、其它应用、其它插件或 Magpie 的凭据文件。
- 余额、签到状态只缓存在内存里，按账号区分；不写磁盘。PixAI 若在响应头下发新 Token，插件通过 `client.auth.set` 写回 Magpie。

## 开发

```bash
npm test               # Node
bun test test/         # Bun（Magpie 宿主运行时）
```

## License

MIT
