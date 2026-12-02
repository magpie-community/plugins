# magpie-duckai

把 [Duck.ai](https://duck.ai)（DuckDuckGo AI Chat）接入 [magpie](https://usemagpie.ai) 的供应商插件：6 个免登录匿名模型 + 可选订阅付费模型。

> **供应商 id 是 `duckduckai`**（避让另一款已发布的 duckai 插件；两个都装时以 magpie 的加载顺序决定归属，建议只装一个）。

## 功能

- **免登录匿名通道**：GPT-6 Luna、GPT-5.4 mini、Claude Haiku 5.5、Mistral Small 4、gpt-oss 120B、Gemma 4 31B——不用注册、不用 API key。
- **订阅 token 登录**（可选）：粘贴 duck.ai 订阅 access token（可选附 refresh cookie 自动续期），解锁 GPT-5.6 Terra/Sol、Claude Sonnet/Opus 5.5 付费模型，并在账号卡片显示官方额度窗口（6 小时 / 日 / 周 / 月）。
- 流式 + 非流式；多轮对话（历史自动裁剪，单条 19k 字符硬限内）；联网搜索透传（`web_search` 工具或 `web_search:true`）。
- 账号卡片「打开 Duck.ai」按钮。

## 工作原理（2026-12 风控适配）

duck.ai 的 chat 端点校验 **TLS/H2 指纹 + x-vqd 挑战**，任何通用 HTTP 客户端（Node/Bun fetch 等）都会被 418 拒绝。本插件因此分两层工作：

1. **挑战求解**（插件进程内）：移植 duckai-cpa 的官方 ChallengeManager，模拟 duck.ai 页面 `#jsa` iframe 环境求解滚动挑战（`x-vqd-hash-1` 头），响应头下发的滚动挑战自动续链。
2. **传输**（python 子进程）：chat 请求通过 `curl_cffi`（`impersonate=chrome136`）发出，携带 Chrome 的 TLS/H2 指纹。插件与子进程用 stdin/stdout JSON 行协议通信，SSE 逐块透传。

### 前置依赖

- [python](https://www.python.org/) 3.9+ 且安装 `curl_cffi`：

```bash
pip install curl_cffi
```

插件会按 `python` → `py -3` → `python3` 顺序探测解释器。没有 python 或未装 curl_cffi 时，chat 请求会返回明确错误提示。

> 之前版本的「浏览器信任窗口」方案（先在浏览器解一次人机验证）已失效：2026-12 上游风控升级后不再发放信任窗口。

## 安装

```bash
magpie plugin add github:aqiu817/magpie-duckai
# 或本地目录
magpie plugin add ./magpie-duckai
```

在供应商列表选 Duck.ai，点「免登录匿名启用」即可用免费模型；需要付费模型时用「Duck 订阅 Token」方式登录。

## 获取订阅 token（可选）

1. 浏览器登录 duck.ai 后打开 DevTools → Network
2. 找任意 `/duckchat/v1/` 请求，复制 `Authorization: Bearer` 后面的 JWT（有效期 4 小时）
3. 可选：复制 `ddg_auth_refresh_token` cookie 值，粘贴后插件每 10 分钟自动续期

## 多账号配额分散

匿名配额按出口 IP 计算。重复执行「免登录匿名启用」可创建多个匿名账号，在 magpie 里给不同账号配置不同代理即可分散配额（同一 IP 下多账号共享风控窗口）。

## 自检

```bash
npm test          # 35 个单测（零网络）
npm run probe:connect   # 上游连通性
npm run probe:models    # 模型目录
```

## 错误速查

| 现象 | 原因 | 处理 |
|---|---|---|
| 「找不到可用的 python 解释器」 | 未装 python | 安装 python3 并 `pip install curl_cffi` |
| 「curl_cffi 传输进程意外退出」 | 未装 curl_cffi 或版本过旧 | `pip install -U curl_cffi` |
| `418 ERR_CHALLENGE` | 挑战求解失败/过期 | 重试一次；持续出现请提 issue |
| `418 ERR_BN_LIMIT` | 出口节点被风控 | 换代理节点 |
| `451 ERR_COUNTRY_NOT_SUPPORTED` | 地区不可用 | 配置代理 |
| `429` | 匿名配额用尽 | 等待重置 / 多账号+多代理分散 |
| 404（付费模型） | 未订阅或未登录订阅 | 用订阅 token 登录 |

## 免责声明

本项目是与 DuckDuckGo 无关的非官方互操作层，仅供学习、研究与个人自托管使用。请遵守 duck.ai 服务条款与当地法律，勿滥用上游服务。上游协议与风控随时可能变化。

## Credits

- [duckai-cpa](https://github.com/LandmineHQ/duckai-cpa)（MIT）— x-vqd 挑战求解器（`src/challenge.mjs` 移植，`LICENSES/` 附许可证）

## License

Apache-2.0
