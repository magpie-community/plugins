# Magpie Egress Guard（出口卫士）

> Per-account IP isolation, evidence-based OpenAI exit purity grading, same-IP multi-ingress failover, Fail-Closed protection, isolated login browser, and scheduled downgrade detection for [Magpie](https://github.com/yetone/magpie).

专为多账号 AI（ChatGPT Team / Plus / Codex / Claude / API Key）防风控设计的 Magpie 插件，避免多账号共用同一出口 IP、频繁跨区跳 IP 或代理故障回退撞车。

## 核心特性

- **基于 OpenAI 实测纯净度分级（零预设偏见）**：不主观假设机房或住宅谁更优，而是经临时探测端口实测 `chatgpt.com/cdn-cgi/trace`、`auth.openai.com/.well-known/openid-configuration`、`chatgpt.com/` 并可选查询 IP 归属 ASN，透明标注 **独享/共享**、**机房 ASN / 家宽 ISP**、**是否触发 CF 验证** 与 **受限地区（如 HK / CN 等）**。
- **同出口 IP 多入口折叠（L1 零 IP 漂移热切）**：把同一公网出口 IP 下的中转、专线、HY2 等多条线路折叠为同一个出口组；主线路波动时通过 Mihomo API 热切到同组另一条入口，**对外出口 IP 保持不变**。
- **地理锚定 + 三级容灾 + Fail-Closed 熔断**：L1 同 IP 换入口 → L2（可选）同国家换绑，绝不跨国漂移 → L3 熔断时保留失效独立端口，绝不清空 `accountProxies` 回退到系统或全局代理导致多号撞车。
- **受限地区双重拦截**：不仅按实测出口国家拦截受限地区，也会过滤指向香港等受限地区命名的中转/改写节点，防止上游分流漂移。
- **支持 `dialer-proxy` 链式代理**：可将低延迟前置节点作为中转，串联独享静态住宅 SOCKS5 落地出口。
- **大小写归一化与兼容保护**：写入 Magpie `providers.json` 时按 `user.trim().toLowerCase()` 归一化，修复含大写后缀账号（如 `· Team`）无法匹配独立代理的问题；保留原生外部代理（如 `@ssh`），解绑时自动恢复原配置。
- **一键同 IP 隔离浏览器登录**：为每个绑定账号用独立 `--user-data-dir` 与 `--proxy-server=socks5://127.0.0.1:<port>` 启动 Chrome / Edge / Brave / Chromium，确保网页登录与推理请求完全同 IP、零 Cookie 串号。
- **定时降智检测（Codex）**：直接经各账号专属本地 SOCKS5 端口发起极低消耗双阶段探针（`effort=none` 零 token 负向守卫 + `effort=disabled` 与 `servedModel` 校验，单号约 25 tokens），**不切换当前首选账号**，不打断正在运行的会话；默认每 360 分钟（6 小时）自动巡检一次，可在设置页将周期设为 `0` 关闭。
- **手动深度指纹复核（本地 Dubias / `lmfpd-sdk`）**：按需单号手动触发（**绝不自动定时运行**），通过账号独立端口采样 3 轮伪随机整数序列后在**本地离线**比对 Dubias 指纹参考库，不向任何第三方代理发送账号凭据，适合怀疑官方或上游暗中换模时做交叉二审。

## 环境要求

- Node.js `>= 22`
- [Magpie](https://github.com/yetone/magpie)（支持 Windows / macOS / Linux）
- 标准 [Mihomo](https://github.com/MetaCubeX/mihomo) 内核（插件可自动发现本机已有内核，或通过界面/CLI 一键下载并执行 SHA-256 校验）

## 安装方式

### 方式一：直接从 GitHub 安装到 Magpie（推荐）

```bash
magpie plugin add github:yzd05/magpie-egress-guard
```

安装完成后重启或在 Magpie 左侧栏打开 **出口卫士** 页面即可使用。

### 方式二：本地克隆安装

```bash
git clone https://github.com/yzd05/magpie-egress-guard.git
cd magpie-egress-guard
npm install
magpie plugin add .
```

### 独立 CLI 使用（可脱离 Magpie 页面）

```bash
node src/cli.mjs doctor
node src/cli.mjs serve
node src/cli.mjs probe
node src/cli.mjs degrade-check
node src/cli.mjs fingerprint <accountKey> [low|medium|high]
node src/cli.mjs install-mihomo
```

启动 `serve` 后访问 `http://127.0.0.1:35680/`。

## 快速上手

1. 打开 **设置** 页，确认已自动识别本机标准 Mihomo 可执行文件（自动扫描 `PATH`、插件目录 `bin/`、Clash Verge、Mihomo Party、Homebrew / Scoop 等常见路径），或点击 **一键下载标准 Mihomo 内核**（内置官方版本 SHA-256 校验；如已配置订阅代理会自动走代理下载）。
2. 进入 **出口组与来源**，导入 Clash / Mihomo YAML 文件、HTTPS 订阅链接，或手动粘贴 VPS / 独享静态代理（支持 `socks5://`、`http://`、`ssh://`、`vless://` 与可选 `dialer-proxy` 中转）。
3. 点击 **执行 OpenAI 纯净度探测**，查看每个真实出口 IP 的国家、ASN 类型、OpenAI 实测评级与折叠入口数量。
4. 回到 **账号出口矩阵**，点击 **一键分配未绑定账号** 或手动为每个账号选定互不重复的独立出口 IP。
5. 账号需要网页重新登录时，直接点击该行 **同 IP 隔离浏览器登录**；可随时点击 **一键降智检测** 或在设置页调整自动检测间隔与目标模型。

## Magpie 插件工具

加载插件后，Magpie 会自动注册以下工具供 Agent 调用：

- `magpie-egress-guard_status`：查看各账号绑定端口、真实出口 IP、纯净度评级、IP 碰撞与降智检测摘要（不含任何密钥）。
- `magpie-egress-guard_check`：执行出口健康巡检并按 L1 → L2 → L3 Fail-Closed 策略容灾。
- `magpie-egress-guard_degrade_check`：经各 Codex 账号独立出口直连检测是否降智（可选指定 `accountKey`）。
- `magpie-egress-guard_fingerprint_check`：手动触发单个 Codex 账号的本地 Dubias 深度数字指纹复核（仅手动调用，不定时自动运行）。
- `magpie-egress-guard_auto_assign`：为未绑定账号自动分配互不重复的已验证出口 IP。

## 安全与隐私设计

- 本地服务严格绑定 `127.0.0.1`，对所有 API 请求校验 `Host`（防 DNS Rebinding）、`Origin` 与 `X-Guard-Session` 会话令牌，并启用严格 CSP。
- Mihomo 监听与控制端口同样仅绑定 `127.0.0.1`，控制接口启用随机 Bearer 密钥。
- 所有账号认证凭据仅在内存中用于本机直连探针，**绝不写入**插件状态文件（`degrade.json`、`bindings.json`、`events.json`）、日志、UI 界面或插件工具返回值。
- 一键下载 Mihomo 内核强制校验官方发布包 SHA-256，自定义镜像前缀仅允许 `https://`。

## 开发与测试

```bash
npm install
npm test
```

## 免责声明与许可

- 本项目仅用于个人多账号网络隔离、连通性诊断与代理管理，请遵守相关服务商的使用条款及当地法律法规。
- 定时降智检测会按设定周期向已绑定 Codex 账号发送极小探针请求；如不需要可在设置页将检测周期设为 `0` 关闭。
- 基于 [MIT License](LICENSE) 开源。
