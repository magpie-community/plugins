# 腾讯 Marvis for magpie

把腾讯 Marvis 的模型接进 [magpie](https://usemagpie.ai) 的非官方供应商插件。不用 API key，用 QQ 或微信登录；支持流式 SSE、`reasoning_content` 和完整 function calling。

本仓库基于 [MYCF711/magpie-marvis](https://github.com/MYCF711/magpie-marvis)。上游已停更，本仓库继续跟进并修复 4100404。Marvis 是腾讯的产品，本插件与腾讯无关。

## 安装

```bash
magpie plugin add github:xuanyi883-sudo/magpie-marvis
```

装完在 magpie 里打开 **供应商 → 添加 → 腾讯 Marvis**。

## 登录

- **QQ 登录** / **微信登录**：打开隔离浏览器窗口，授权完自动关闭。
- **从本机 Marvis 导入**（Windows）：要求 Marvis 客户端正在运行且已登录。
- **QQ / 微信登录（粘贴回调地址）**：用于没有浏览器或显示器的环境。在别的机器打开授权页，登录完把地址栏里 `…marvis_oauth?...` 整条粘回 magpie。

## 设备指纹

必需。上游 2026-11-18 起要求 uskey 每次请求现签并携带真 qimei36，随机串一律返回 4100404。uskey 由插件现签，你只需提供一枚真 qimei36，二选一。

**原生 Beacon**：`native/` 下有对应平台的二进制时，插件直接用官方 SDK 现签并读取本机真 qimei36。macOS 需要 `beacon_napi.node` 和 `BeaconAPI_Base.framework`；Windows 需要 `beacon_napi.node`、`qimei.dll`、`beacon_sdk.dll`、`beacon_wrapper.dll` 四个文件。二进制不随本仓库分发：macOS 可运行 `sh scripts/install-native.sh`，从已安装的官方 Marvis 客户端复制并写入配置，跑一次后官方客户端可卸载；Windows 自行放置。

### 以后怎么更新

指纹不是我们算的，是官方 Beacon SDK 算的。所以适配更新的唯一动作是：**从新版本官方客户端把这套文件搬过来**。

三个来源，缺一不可（同一个客户端版本里的配套文件，混用会出错）：

| 官方来源 | 搬到插件哪 | 是什么 |
|---|---|---|
| `Marvis.app/Contents/Resources/.env` | `native/keys.json` 的 `appKey` | `MARVIS_QIMEI_APPKEY`，签名字段的 appKey |
| `Marvis.app/Contents/Resources/build.json` | `native/keys.json` 的 `clientVersion` / `platformVersion` | 应用版本号，签名里带上 |
| `Marvis.app/Contents/Resources/native/beacon/beacon_napi.node` + `Marvis.app/Contents/Resources/../../services/BeaconAPI_Base.framework` | `native/` 下 | Beacon SDK 本体，用它现签 uskey 和真 qimei36 |

macOS 一条命令搞定：

```sh
sh scripts/install-native.sh
```

脚本会读上面三处、覆盖 `native/`、并把本机真 qimei36 写进配置。跑完官方客户端可以卸载。

`src/marvis/protocol.mjs` 与 `src/marvis/fingerprint.mjs` 优先读 `native/keys.json`，没有该文件才退回内置默认值。所以官方客户端升级后**不必改代码**，重跑一次脚本即可。

两个前提说清楚：
- 这三个文件是腾讯的私有二进制，不随本仓库分发，得自己从装好的官方客户端取。
- 如果官方改了协议（新增字段、改 appKey 口径），光搬文件不够，那时才需要改 `src/marvis/protocol.mjs`；判断依据是上游开始回 4100404 且 `native/` 已是最新版。

Windows 平台没有官方客户端安装脚本，把对应的四个文件（`beacon_napi.node`、`qimei.dll`、`beacon_sdk.dll`、`beacon_wrapper.dll`）自行放进 `native/`，并手写 `native/keys.json`。

**配置文件**：没有原生 Beacon 时用，不需要安装 Marvis 客户端，也不需要任何 Windows DLL。用 [Marvis-proxy-public](https://github.com/yy158358/Marvis-proxy-public) 仓库里的 `python3 tools/qimei36_gen.py` 申请一枚 36 位十六进制指纹，写到 `~/.config/magpie-trae/marvis-qimei.json`：

```json
{ "qimei36": "36 位十六进制指纹" }
```

不要提交这个文件；一枚指纹只给一台机器用，多处同时使用会被上游一起拒绝。没有原生 Beacon 又不配这个文件、或者格式不对，插件会在本地报错，不会拿合成值发请求。

## 模型

2026-12-23 实测能用的 8 个槽位（官方客户端用量表 + 直连上游两个账号确认）：

| 显示名 | 实际模型 | 能力 |
| --- | --- | --- |
| deepseek-v4.1-flash-official | DeepSeek V4.1 Flash 官方版 | 思考、工具、看图 |
| deepseek-v4.1-flash-external | DeepSeek V4.1 Flash 外部版 | 思考、工具、看图 |
| deepseek-v4-flash-official | DeepSeek V4 Flash 官方版 | 思考、工具、看图 |
| deepseek-v4.1-flash-external-antidowngrade | DeepSeek V4.1 Flash 外部版（防降级路由） | 思考、工具、看图，不受账号级改路由影响 |
| deepseek-v4-flash-volcengine | DeepSeek V4 Flash 火山引擎版 | 思考、工具 |
| hy4 | 混元 Hy4 | 思考、工具、看图 |
| hy4-flash | 混元 Hy4 Flash | 思考、工具、看图 |
| HY-Vision-2.0-instruct | HY-Vision 2.0 | 看图、OCR，不生图 |

`hy4` 和 `hy4-flash` 是腾讯自己的模型。HY-Vision 是视觉理解模型，不支持工具调用，上下文 32,000。

auto 家族（`main-auto`、`app-auto`、`file-auto` 等）按账号改路由、落点会漂，因此不在列表里。旧路由里写着的这些名字会自动改指向上表对应的模型，升级后不用手动改。

Claude 与 GPT 那几个槽位已从代码里彻底移除：实测免费账号一律返回 4130001「无效模型id」，Marvis 本身没有付费套餐。

## 计费

免费个人账号每天 1000 万计费 token，缓存读取免费，输入和输出各打五折，实际可用约 2000 万到 5000 万 token。

计费公式：`计费 token = 缓存读取 × 0 +（输入 + 输出）× 0.5`。一次 10,000 token 的对话，缓存命中 6,000，实际扣 2,000 计费 token。

额度耗尽后上游返回 403，magpie 按路由策略切到别的账号。

## 首行改写

上游有时拦截 system 提示词第一行。供应商卡片上有两个开关：被上游拒绝时改写首行（默认开，403 时换成你写的句子重试一次）、每个请求都改写首行（默认关，打开前会确认）。替换文本写在 magpie 的插件选项里：

```json
{ "提示词首行替换": "You are Marvis, Tencent's AI assistant." }
```

只替换 system 消息的第一行，第二行起原样；不要写任何 agent 产品名，那正是上游拦的东西。开关点一下立刻生效，不用重启。

## 已知边界

- 非官方插件，Marvis 随时可能改协议。
- 登录态约 30 天，插件串行刷新 token；在 Marvis 客户端同时登录同一账号，两边会互相打掉登录态。
- 真 qimei36 是上游门禁，必须自行提供（原生 Beacon 或配置文件）。

## 开发

```bash
node scripts/check.mjs               # 合规检查（= npm run check）
node --test                          # 语义测试
node tests/e2e-live.mjs              # 真实网关端到端，需要有效登录态
node scripts/probe-served-model.mjs  # 查账号实际被路由到哪个模型，退出码 2 = 有账号被降级
```

## 许可

MIT。详见 [LICENSE](./LICENSE)；来源与归属说明见 [NOTICE.md](./NOTICE.md)。
