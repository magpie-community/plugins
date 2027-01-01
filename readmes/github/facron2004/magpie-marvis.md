# 腾讯 Marvis TENCENT · magpie 供应商插件

**把腾讯 Marvis（应用宝 AI 助手）背后的 DeepSeek V4.1 Flash、DeepSeek V4 Flash、混元 Hy4 和 Qwen3 接进 [magpie](https://usemagpie.ai) / OpenCode —— 不用 API key，用 QQ 或微信登录。**

```
9 个模型    auto 自动路由 + DeepSeek ×4 + 混元 Hy4 ×2 + 视觉 ×2
1M 上下文   七条主力（两条视觉是 32k）
1000 万/天  一个号的计费 token；缓存免费、输入输出五折 ≈ 实际 2000 万–5000 万
免 API key  QQ / 微信授权即用，登录态存在 ~/.config/magpie/plugin-auth.json
```

> 非官方插件。Marvis 是腾讯的产品，这里只是把它自己的模型网关接到 magpie 上，与腾讯无关。

## 功能

- **免 key 登录** —— QQ / 微信 扫码授权，也能直接从本机 Marvis 客户端导入
- **卡片写真实模型名** —— 显示的就是上游实际服务的模型，不用猜槽位名
- **思考三挡** —— `reasoning_effort` 支持 low / high / max，`reasoning_content` 原样透出
- **工具调用 + 识图** —— 2027-01-01 起上游拒收任何非空 `tools` 字段，插件自动改走文本桥接：工具定义和协议放进稳定的 system 前缀（随官方模板一起命中前缀缓存），把 `<tool_call>`、`<tool_call name=…>`、`<parameter>`、DSML 等各种变体还原成标准 `tool_calls`，残缺标记从正文剥离；流式请求逐片转发 `reasoning_content`，不再整条读完才重发（首字延迟与 TPS 准确）。除 HY-Vision 外都能调工具
- **system 提示词可用** —— 2027-01-01 起上游要求请求必须带官方 Marvis system 模板前缀；插件自动补前缀，你的 system 文本保留在后面
- **额度条准确** —— 读 `/v3/marvis_get_wallet` 的四个字段，空号就显示空
- **多账号** —— 每个账号独立额度与冷却，额度耗尽按路由策略切号
- **可换上游** —— `MARVIS_UPSTREAM_BASE_URL` 可指向本机网关或中转

## 模型

**DeepSeek / 混元 / 通义千问** —— Marvis 网关上就这几家；登录后跟随平台目录上下架。

| 发行商 | 代表模型 | 上下文 | 工具 | 识图 |
|---|---|---|---|---|
| 腾讯路由 | `auto` | 1M | ✓ | ✓ |
| DeepSeek | `DeepSeek V4.1 Flash 1214` | 1M | ✓ | ✓ |
| DeepSeek | `DeepSeek V4.1 Flash 1017` | 1M | ✓ | ✓ |
| DeepSeek | `DeepSeek V4.1 Flash H20` | 1M | ✓ | ✓ |
| DeepSeek | `DeepSeek V4 Flash` | 1M | ✓ | ✓ |
| 混元 | `hy4` | 1M | ✓ | ✓ |
| 混元 | `hy4-flash` | 1M | ✓ | ✓ |
| 混元 | `HY-Vision-2.0-instruct` | 32k | ✗ | ✓ |
| 通义千问 | `qwen3-vision` | 32k | ✓ | ✓ |

三条要知道的：

- **`auto` 不保证给 DeepSeek** —— 服务端按难度路由，实测目前全落到 L2 的 Qwen 微调路由；要 DeepSeek 就选下面那条
- **`DeepSeek V4.1 Flash 1017` / `DeepSeek V4 Flash` 只是显示名，不是上游 id** —— 发出去的 `model` 仍是槽位名 `deepseek-v4.1-flash-external` / `deepseek-v4-flash-volcengine`；路由里写哪个都能用。`DeepSeek V4.1 Flash 1214`（槽位 `deepseek-v4-flash-official`）与 `DeepSeek V4.1 Flash H20`（槽位 `deepseek-v4.1-flash-h20`，`deepseek-v4-pro-external` / `pro-official` 实测也落到它）是 2027-01-01 新增的可用槽位
- **261017 旧名字条目已停用** —— `deepseek-v4-1-flash-261017`（及 `-antidowngrade` 等变体）不再归一续命：旧配置里会被清掉，请求它们直接本地 404；还挂着的客户端（如 Codex 里那条）重选一次 `DeepSeek V4.1 Flash 1017` 即可

> 全量目录以 `magpie plugin list` 为准；模型随平台上下架，这里只列当前实测在的。

## 额度

一个号每天 **1000 万计费 token**。计费 = 缓存读取 ×0 + （未命中输入 + 输出）×0.5，所以实际能跑 2000 万～5000 万 token，缓存命中越多越省。耗尽后上游回 **403**，换个号或等刷新即可，不是封号。

## 安装

在 magpie 的 **插件 → 发现** 搜 **腾讯 Marvis**，点安装；然后在 **供应商 → 添加 → 腾讯 Marvis** 选一种登录方式：

| 方式 | 什么时候用 |
|---|---|
| QQ 登录 / 微信登录 | 常规。会开一个**独立**浏览器窗口（不碰你日常浏览器），授权完自己关掉 |
| 从本机 Marvis 导入 | 已装 Marvis 客户端并登录过（仅 Windows） |
| QQ / 微信登录（粘贴回调地址） | magpie 跑在没有浏览器、没有显示的机器上（NAS、容器、WSL） |

登录态存在 `~/.config/magpie/plugin-auth.json`，多账号就是同一个文件里的多个条目。

### 命令行

```bash
# 从仓库源码（拿最新代码）
magpie plugin add github:facron2004/magpie-marvis

# 从 npm
magpie plugin add magpie-marvis

# 确认装上了
magpie plugin list
# magpie-marvis  on
#   marvis (腾讯 {{PERSON_w09ndzcs}} TENCENT, 7 models)  signed in as <账号>
```

## 常见问题

**在 Marvis 客户端里也登录同一个号，会互相踢吗？** 会。`refresh` 会成对轮换 token，旧的立刻失效；同一账号只留一边。

**报 `403 4100404` 风控？** 设备指纹没过：放一个 36 位 hex 的 `qimei36` 到 `native/qimei36.txt` 或环境变量 `MARVIS_QIMEI36`；多账号建议 `MARVIS_QIMEI36_MODE=openid`，每个号一套独立虚拟设备。不想联网申请就设 `MARVIS_QIMEI36_ONLINE=0`。

**想走本机网关或中转？** 设 `MARVIS_UPSTREAM_BASE_URL`（要含版本路径，如 `http://127.0.0.1:18080/v1`），可选 `MARVIS_UPSTREAM_API_KEY` / `MARVIS_UPSTREAM_MODEL` / `MARVIS_UPSTREAM_ACCOUNT_HEADER` / `MARVIS_UPSTREAM_ACCOUNT_FIELD`。这条路径不发 Marvis 专用头，也不出 uskey。

**旧配置里的模型会不会断？** 不会。旧显示名与旧数字下标 `0`…`7` 都归一成当前槽位；实测 400 的旧槽位（`kimi-k2.5`、`claude-*`、`gpt-5.4` 等）在**本地**直接 404，不出网、不拖累账号。

**微信登录用的是谁的 appid？** 官方客户端自带的公开值，已内置。要换设 `MARVIS_WX_APP_ID`。

**改了提示词首行才不报 403？** 不需要了。上游 2027-01-01 起要求请求必须带官方 Marvis system 模板前缀（否则 4100406），且任何非空 `tools` 字段都会被拒；插件已自动补官方 system 前缀（你的 system 文本保留在后）、把工具定义与协议放进同一个稳定 system 前缀以便前缀缓存命中，并把工具调用改走文本桥接。旧的「首行替换」开关已移除。

## 参考源

完整版权声明见 [NOTICE.md](./NOTICE.md) 与 [THIRD-PARTY.md](./THIRD-PARTY.md)。

| 来源 | 用在哪 |
|---|---|
| [MYCF711/magpie-marvis](https://github.com/MYCF711/magpie-marvis)（MIT） | 0.2.57 的协议、登录与模型目录基础，本仓库在其之上继续 |
| [xiaofan6ya/MiraiHub](https://github.com/xiaofan6ya/MiraiHub)（MIT） | uskey 生成算法（`src/marvis/local-uskey.mjs`），JS 版取自 [try2223/magpie-marvis-2api](https://github.com/try2223/magpie-marvis-2api)（MIT） |
| [@zhuweiyou/magpie-marvis-fallback](https://www.npmjs.com/package/@zhuweiyou/magpie-marvis-fallback)（MIT） | 在线 qimei36 申请的协议实现 |
| [magpie-community/plugins](https://github.com/magpie-community/plugins)（MIT） | SSE 折叠、OAuth state 校验、refresh 单飞等工程模式 |

---

> 更新记录：[`CHANGELOG.md`](./CHANGELOG.md)

## 许可

MIT。详见 [LICENSE](./LICENSE)。
