# magpie-accio-auth

把 **Accio（阿里 Accio Work）** 接入 [magpie](https://usemagpie.ai) / OpenCode。

一个插件装完出现两条独立供应商，各自开关、各自额度：

| 供应商 | 站点 | 对话模型 |
| --- | --- | --- |
| `accio` · Accio (阿里) | `www.accio-ai.com`（国内版） | GLM、DeepSeek、Kimi、Qwen 等 13 个 |
| `accio-global` · Accio 国际版 | `www.accio.com`（国际版） | Claude、GPT、Gemini、Grok 等 31 个 |

两条供应商共用同一个网关和同一套 token，**同一个 Accio 账号只登录一次**即可，
另一条会自动复用。

## 能做什么

- 浏览器登录（Accio 官方 PKCE 流程，回调落在本机 `127.0.0.1`）。
- 真实额度：每日 / 每月 / 推荐积分三个桶。
- 商户空间切换：个人空间与商户空间（team）之间切换，额度和模型目录跟着走。
- 对话、流式、思维链（映射为 `reasoning_content`）、图片输入、工具调用。
- 画图 / 画视频：实时同步 Accio 官方媒体目录（当前 7 个生图 + 6 个生视频模型），见下文。

## 安装与更新

```bash
magpie plugin add github:haijiaoye/magpie-accio-auth
```

装好后 magpie 会比对 `main` 的最新提交（最多每 10 分钟一次），有新提交时
「插件」页出现小红点，点 **更新** 或运行：

```bash
magpie plugin update
```

安装地址不要带 `#提交号`，固定提交的安装收不到更新提示。

## 登录与切换空间

1. 供应商页选 **Accio (阿里)** 或 **Accio 国际版** → 登录，浏览器里完成后即已登录。
2. 切换到商户空间：
   - 界面：供应商 → 对应 Accio → **添加另一个账号** →
     **切换 Accio 空间（个人 / 商户）**；
   - 命令行：`magpie plugin login accio 2`（国际版 `accio-global`）。
     第二个参数是登录方式序号，`1` 是浏览器登录，`2` 是切换空间。

切换是**原地更新**同一个账号槽，不会多出一个账号。

## 画图与画视频

生图、生视频模型来自 Accio 官方媒体目录（`/api/media/catalog`），登录后随模型
列表一起刷新，官方新增的模型会自动出现；拉取失败时使用内置兜底表。它们只出现在
magpie 的图像 / 视频模型区块，不进对话模型列表（默认不勾选）。当前目录：

| 模型 id | 名称 | 倍率 |
| --- | --- | --- |
| `image-auto` | 自动（失败回落 `gemini-3.1-flash-image`） | x0.35 |
| `image-standard` / `image-pro` / `image-ultra` | 全能图片 2.5 Fast / Pro / Ultra | x0.7 / x1 / x2.4 |
| `image-26-fast` / `image-26-pro` / `image-26-ultra` | 全能图片 2.6 Fast / Pro / Ultra | x7 / x9 / x9 |
| `video-auto` | 自动（按实际命中模型计费） | — |
| `video-standard` / `video-happywan` | Minimax H3 / HappyWan | x0.63 / x0.75 |
| `video-pro` / `video-ultra` / `video-sd26` | 全能视频 2.0 Fast / 2.5 / 2.6 | x1 / x1.89 / x1.89 |

倍率以 Accio 实时目录为准。明确选了某个生图模型时，失败会直接报错，不会偷偷换成别的模型。

用法：

1. 供应商页勾选要用的档位；
2. magpie 设置 → 模型 → 图片生成，选 `Accio 国际版/image-standard` 之类，或用 `Automatic`；
3. 也可以直接调网关：

```bash
curl -s http://127.0.0.1:3425/v1/images/generations \
  -H 'content-type: application/json' \
  -d '{"model":"accio-global/image-standard","prompt":"a red apple","size":"1024x1024"}'
```

视频是异步任务：插件最多等 10 分钟，没生成完就把 `taskId` 返回，之后在 Accio
客户端里看结果。出图、出片都按账号积分计费。

## 从 Providers Hub 迁移

之前用 `magpie-providers-hub` 的 `hub-accio` 登录过的，本插件首次加载且还没有
accio 账号时会自动导入，无需重新登录。导入后旧槽不动，可自行移除旧插件。

## 实现要点

只记几个改代码时必须知道的坑：

- **区域决定目录**：国际版每个请求带 `x-package-region: GLOBAL`，拿到的是另一套
  目录，同名模型两边的 `modelCode` 也不同。所以模型映射表按区域分开存。
- **token 在 body**：对话请求的 `token` 放 `Authorization` 头会流内 402；
  续期、视频接口同理（`accessToken` 也放 body）。
- **`properties` 只放 `normalized_response`**：多放 `utdid` / `version` / `appKey`
  会让国际版的 GPT / Claude 拒收。`utdid` 只走请求头。
- **客户端版本跟随官方应用**：macOS 自动读取 `/Applications/Accio.app` 的版本，
  请求头不再固定上报旧版 `0.34.4`；没有安装客户端时默认使用已核对的 `0.42.1`。
  可用 `MAGPIE_ACCIO_CLIENT_VERSION` 显式覆盖。
- **商户空间就是 team**：所有请求带 `x-team-id`，额度类端点还要 `?teamId=`
  （只带头会 406）。空间选择存进账号槽，续期时原样保留。
- **媒体选模靠 `media_model_code`**：生图上行 `model` 固定 `gpt-image-2`，真正
  的模型由 `properties.media_model_code`（+ `media_catalog_version`、
  `media_operation`）决定，与官方客户端一致；视频把目录 code 交给
  `/api/video/model/route`。
- **`refresh_token` 一次性轮换**：进程内去重 + 按 token 指纹加跨进程锁 +
  国内 / 国际两个槽之间同步新凭据，避免并发续期把账号标死。
- **风控拦截页**：网关回 `200/401/403 + text/html` 时直接报 `PERMISSION_DENIED`
  （HTTP 403），不续期、不重试，避免拦截页被当成 `502` 后连续重发。
- **内容安全拒答**：上游错误帧 `error_code=5022` 返回
  `CONTENT_RISK_REJECTED`（HTTP 400），提示换模型或精简内容；这与账号风控不同，
  同一请求稍后重试也可能通过。
- **Bun 走 HTTP/2**：magpie 的 Bun 运行时原生 `fetch` 只走 HTTP/1.1，Accio
  网关会返回风控拦截页；插件在 Bun 下改用 HTTP/2 访问网关（不改请求头或签名）。

## 隐私

- 插件不写 magpie 的配置文件，账号只存在 magpie 的账号槽里。
- 切换空间和续期同步需要读当前 token，因此以**只读**方式读 `plugin-auth.json`
  里本插件自己的槽，不碰其它供应商。
- 状态都放在 `~/.cache/magpie-accio/`：设备指纹 `utdid`、续期锁（均 `0600`）。

| 环境变量 | 作用 |
| --- | --- |
| `MAGPIE_ACCIO_STATE_DIR` | 状态目录整体搬家 |
| `MAGPIE_ACCIO_UTDID` | 直接指定设备指纹 |
| `MAGPIE_ACCIO_CLIENT_VERSION` | 覆盖上报的官方客户端版本（默认自动读取，兜底 `0.42.1`） |
| `MAGPIE_ACCIO_VIDEO_WAIT_MS` | 视频任务最长等待时间（默认 600000，即 10 分钟） |
| `MAGPIE_ACCIO_DEBUG` | 设为 `1` 输出诊断日志 |

## 测试

```bash
npm test
```

## 许可

MIT
