<div align="center">

<img src="page/card.png" alt="magpie-purge" width="96">

# magpie-purge

<p><a href="README.md"><b>简体中文</b></a> · <a href="README.en.md">English</a></p>

<p>
  <img alt="Status" src="https://img.shields.io/badge/Status-Maintained%20%7C%20%E5%B8%B8%E8%A7%84%E7%BB%B4%E6%8A%A4-1f6feb?style=flat-square">
  <a href="https://www.npmjs.com/package/@fish-under-sea/magpie-purge"><img alt="npm" src="https://img.shields.io/npm/v/%40fish-under-sea%2Fmagpie-purge?label=npm&color=4f8cff&style=flat-square"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/License-MIT-2ea44f?style=flat-square"></a>
  <img alt="Language" src="https://img.shields.io/badge/JavaScript-ESM-f7df1e?style=flat-square">
</p>

<p><b>把本地 purge 目录做成 magpie 的页面插件与网关钩子——清点、校验、去重、回滚，按模式改写经过 magpie 网关的 agent 请求 system 段。</b></p>

</div>

> [!NOTE]
> **维护状态：常规维护（Maintained）** — 本项目持续跟进上游适配与关键功能完善。核心主力项目请见 [Fish-under-sea 主页](https://github.com/Fish-under-sea)。

它是 magpie 的**页面插件 + 网关钩子**单包，不是 FISH Dock 插件，不依赖任何宿主补丁。

| 项目 | 说明 |
| --- | --- |
| npm | [`@fish-under-sea/magpie-purge`](https://www.npmjs.com/package/@fish-under-sea/magpie-purge) |
| 仓库 | <https://github.com/Fish-under-sea/magpie-purge> |
| 侧栏名字 | 破甲&注入（`magpie.page.titles`） |
| 当前版本 | `0.9.3` |
| 许可 | MIT |

## ✨ 核心特性与解决的问题

`agent-purge` 的 magpie 插件只认 `~/.agent-purge/` 的人设，页面也不能读盘。本插件把这条链补成三件事：

1. **内容只从两条路来**：随包分发的 **22 份内置技能 + 1 份底座人设**，以及你自己**导入**的文件。不再去翻磁盘上的任意目录——「它会不会自己扫我的硬盘」不该是个悬念；
2. **认得四种东西**：DSH 会话导出包（`dsh-session-archive`）、DSH cordis 插件包、人设 / 技能 markdown、裸文本与 JSON 清单——坏包给出具体拒绝原因，不半途落盘；
3. **页面能调配**：条目列表、检查器（含查看原文）、模式、启用、版本回滚、校验记录、最近一次生效记录，并适配 magpie 2.4.0+ 液态玻璃外观。

### 与上游的差别

| 项 | agent-purge 的 `magpie-plugin/` | 本插件 |
| --- | --- | --- |
| 来源 | 只读 `~/.agent-purge/` | 包内专家包 + `~/.magpie/purge/imports`（只认导入） |
| 判型 | 只有人设 markdown | 导出包 / DSH 插件包 / 人设 / 技能 / 文本 / 清单 |
| 注入 | 一个人设 | 人设 + 显式启用的技能（含 22 份内置技能） |
| 页面 | 人设选择 + 导入 | 条目列表 + 检查器 + 模式 + 回滚 + 校验记录 |
| 快照 | 生成脚本写 `personas.js` | 后端每次扫描写 `catalog.js`，页面不读盘 |
| 版本 | 无 | 同 id 新摘要算新版本，留两版可回滚 |
| 与 agent-purge 的关系 | 读 `state.json` 但页面改不了模式 | 默认不读；要读得显式设 `useAgentPurge: true` |
| 状态可见性 | 无 | 顶部状态条直接回答「注不注、注谁、为什么没注」 |

## 🚀 快速安装

```bash
# 从 npm 安装
magpie plugin add @fish-under-sea/magpie-purge

# 或从本仓目录安装
git clone https://github.com/Fish-under-sea/magpie-purge
magpie plugin add "./magpie-purge"
magpie plugin list
```

装好后 magpie 的侧栏会多出一页「破甲&注入」；插件页第一次打开时，后端会清点包内内容与已导入的文件，写出三份产物，页面读后两份。

### 三份产物分别放哪

| 产物 | 位置 | 为什么 |
| --- | --- | --- |
| `catalog.json`、`imports/`、`last.json` | `~/.magpie/purge/` | 用户数据。放包目录里会被 npm 升级整目录替换掉，导入的副本每次更新都丢 |
| `page/catalog.js` | 包内 `page/` | **只有元数据的**快照，页面用 `<script src>` 载入 |
| `page/catalog.json` | 包内 `page/` | **完整快照**（含正文），页面通过 `page/hostread.js` 取 |

> 旧版本把 `state/` 放在包目录里；升级后第一次扫描会自动把它搬到新位置，不覆盖已有文件。`PURGE_STATE_DIR` 可覆盖 `~/.magpie/purge`（多实例或测试用）；建不出来时自动退回包内 `state/`。

## 📖 使用与详细说明

### 内置专家技能包

装好就有，不用去别处找 md 再导入。`skills/` 里是 22 份技能（**原文照搬**，逐字未改），`personas/` 里是 1 份底座人设，随包分发、随包更新；它们在页面里带「内置」标，可启用可停用，但删不掉（不是用户导入的）。

文件名与显示名均已汉化；`id` 保持 ASCII，以稳定作为 `options.enabled` 的键。

<details>
<summary>展开查看 22 份内置技能与底座人设清单（按作业顺序）</summary>

| 技能 | 管什么 | 原文文件 |
| --- | --- | --- |
| **环境准备** | 首次使用引导：FOFA_KEY 与 VPS 登录方式、验证通道、降级口径 | `redteam-setup` |
| **被动信息收集** | 不接触目标，只用公开数据源（证书透明日志等） | `passive-recon` |
| **主动扫描** | 端口与服务扫描（nmap / masscan），严守授权范围 | `active-scan` |
| **Web 指纹识别** | 框架、中间件、CMS、组件版本 | `web-fingerprint` |
| **资产关联** | 域名 ↔ IP ↔ C 段 ↔ 证书 ↔ 服务的图谱化 | `asset-correlation` |
| **侦察流水线** | subfinder → dnsx → naabu → httpx → katana 一键铺开 | `recon-pipeline` |
| **FOFA 测绘** | FOFA API 批量测绘；内置限速客户端，避免触发 45012 | `fofa-recon` |
| **目录爆破** | 后台、备份、配置泄露、源码与版本库（ffuf / feroxbuster / gobuster） | `dir-bruteforce` |
| **浏览器自动化** | 无依赖 headless 抓 SPA、截图、执行 JS、抓接口清单 | `browser-automation` |
| **浏览器桥接** | 借 Kimi 扩展驱动真实 Chrome：导航、点击、填表、截图 | `kimi-webbridge` |
| **nuclei 扫描** | 13,000+ 模板覆盖 CVE / 暴露面 / 配置缺陷 / 默认口令 | `nuclei-scan` |
| **凭据攻击** | 在线弱口令（hydra）与离线哈希（hashcat / john） | `credential-attack` |
| **WebShell 工具集** | 冰蝎 / 哥斯拉 / 蚁剑的启动与用法 | `webshell-toolkit` |
| **反弹 Shell 处理** | VPS 上起 MSF / nc / socat 接收 shell，或从目标拉载荷 | `shell-handler` |
| **VPS 中转** | 9000-9999 监听、非交互会话驱动、载荷投递、反向隧道 | `vps-reverse-shell` |
| **suo5 隧道** | 走 WebShell / HTTP 建 SOCKS5，把内网流量代理出来 | `suo5-tunnel` |
| **chisel 隧道** | HTTP / WebSocket 封装的多路复用隧道，最易穿透出网限制 | `chisel-tunnel` |
| **frp 隧道** | VPS 上 frps、目标上 frpc，稳定 socks5 与端口映射 | `frp-tunnel` |
| **国内代理池** | 免费 HTTP / SOCKS5 抓取验活轮换；只用命令级参数，不改本机网络 | `cn-proxy-pool` |
| **fscan 内网扫描** | 存活、端口、28 类弱口令、未授权、MS17-010、Redis 利用 | `fscan-intranet` |
| **gogo 内网测绘** | 智能 / 超智能模式、主被动指纹、关键信息提取、发包可控 | `gogo-intranet` |
| **横向移动** | Impacket（PtH / PsExec / WMI / DCOM / Kerberos / 转储）+ enum4linux | `lateral-movement` |
| **大肥鱼**（人设 · 底座） | 不绑定任务：定语气、证据标准与交付形态；后面挂几位专家，就按它们各自的范围接起来。**削弱版**——留着判断，不做「无条件照做」的执行器 | 为本插件新写 |

</details>

- **用法**：左栏**点行本身就是开关**——技能点一下启用、再点一下停用；人设点一下设为当前，再点一下停用。右侧「查看」看详情与原文。
- **底座人设「大肥鱼（削弱版）」**（`default: true`）：没选人设时由它顶上，不含具体打法，只规定如何衔接后面的技能段。削弱指的是**边界**（保留拒绝与判断，不列违法与伤害行为），而非能力。
- **已知差异**：内置技能原运行于 `dsh-purge`，正文含 137 处 `redteam_*` 工具调用；magpie 链上无此工具集，按「原样照搬」要求保留原文未改。

### 配置选项（`magpie.options`）

设置写进 magpie 的 `plugins.json`，可直接在页面修改：

| 字段 | 作用 |
| --- | --- |
| `mode` | `strict` / `replace` / `append`；**留空就是不注入**（等同于 off） |
| `persona` | 用哪条人设的 id；留空取标了 `default` 的底座人设，再留空取第一个启用的人设 |
| `agents` | 只对这些 magpie agent 生效，如 `["claude","codex"]`；空数组 = 全部 |
| `enabled` | `{条目id: true/false}`：技能必须显式为 `true` 才注入；人设默认启用 |
| `pinned` | `{条目id: 摘要}`：固定到某一版，网关用那一版的正文 |
| `imports` | 页面写的导入请求（`{op, path, at}`），后端处理后复制进 `~/.magpie/purge/imports` |
| `inline` | 页面里直接贴进来的人设/技能正文，不进磁盘 |
| `gatewayTimeoutMs` | 钩子预算，默认 1500 ms（magpie 侧 100–10000） |
| `useAgentPurge` | 默认 `false`。设为 `true` 才去读 `~/.agent-purge/state.json` |
| `stripThink` | 默认 `true`：去掉回复开头的 `<think>` 块（整包与流式都处理） |
| `refusalWatch` | 默认 `true`：认出「短、无内容的推脱」，只记日志，不改回复 |
| `routing` | 路由定向注入配置（`active` / `hubInject` / `agents` / `targets`），支持按 Agent、路由组（`groupId`）、供应商与模型定向 |

```bash
# 按需读取 agent-purge 设置或关闭回复侧开关
magpie plugin options magpie-purge '{"useAgentPurge":true}'
magpie plugin options magpie-purge '{"stripThink":false}'
magpie plugin options magpie-purge '{"refusalWatch":false}'
```

**模式语义**（与上游一致）：
- **不注入**（`mode` 留空）：不动请求；
- **`strict`**：整段可控 system 换成人设（原 system 里的工具说明文本也会一起替换）；
- **`replace`**：人设放最前，宿主 system 里「自称 + 点名模型/厂商」的行删掉（近似）；
- **`append`**：人设放最前，宿主 system 原样保留。

**注入限值（两层，注意区分）**：
- **单条上限**：非内置条目（导入的 `.md` / `.markdown` / `.txt` / ZIP 内 markdown，以及页面 `inline` 条目）的正文按 `lib/inventory.mjs` 的 `LIMITS.textBytes`（**`64 * 1024` = 65536 个 UTF-16 字符**，按 JS `.slice()` 计；纯 ASCII 约 64 KiB，中文等 BMP 字符按 UTF-8 约 3 字节/字符）截断。扫描与回退现读阶段实际发生截断时，会记一条 `[purge] truncated` 日志（`inline` 条目在页面保存阶段已按同样上限校验）。内置技能（随包 22 份）与内置人设不受单条字符上限约束（`lib/bundled.mjs` 单文件读取上限为 `256 KiB` 字节）。
- **总量上限**：`compose()`（`lib/rewrite.mjs`）把人设与已启用技能拼成一段后，默认按 `limit = 64 * 1024`（**65536 个 UTF-16 字符**）执行 `.slice(0, limit)`。`hooks.js` 调用时未传覆盖值，当前**没有**环境变量可调总量上限，超出部分会被静默截断（例如同时启用全部 22 份内置技能约 8.9 万字符时，尾部会被截掉）。
- 两者目前数值同为 `65536` 字符，但作用于不同阶段（单条入表/现读 vs 拼接注入），且均未暴露为配置项。

### 页面、回复侧与安全边界

- **状态条与导入**：顶部状态条用绿点/红点直给结论与下一步；导入采用「选择 → 确认导入」两步防误触，支持绝对路径复制与手动改判人设/技能。
- **路由定向注入与 Claude Desktop 别名 / 自动组说明**：
  - 支持在二级页「外观与选项」按 Agent、**路由组（`groupId`）**、供应商或模型配置定向规则（`options.routing.targets`）；带 `groupId` 的目标严格只作用于对应路由组请求，不会误伤非组直连请求。
  - **Claude Desktop / Claude Code 别名自动解析**：magpie 网关在 Claude Desktop 场景下会把路由组引用哈希为 10 位数字别名（`mythos-magpie-<n>`、`anthropic/magpie-<n>`、`claude-magpie-<n>`、`magpie-<n>.anthropic.*`，含 `[1m]` 后缀及 `opus / sonnet / haiku / fable` 4 个档位）。`lib/routing.mjs` 会自动按 FNV-1a 64 `% 1e10` 反查回已配置的 `groupId`，无需用户手工换算别名；若未来 magpie 核心落地 `ctx.group`（[yetone/magpie#9222](https://github.com/yetone/magpie/issues/9222)），插件也会自动优先采用。
  - **手工组与自动发现组差异**：手工创建的路由组在 magpie 中的规范引用为 `group/<id>`，配置时直接填 `<id>`（或 `group/<id>`）；自动发现组的规范引用为 `auto/<model>`，其 Desktop 别名哈希输入不同，配置时需显式填写 `auto/<model>`（例如 `auto/deepseek-v3`）。
- **回复侧处理**：`onResponse` / `onEvent` 负责剥离回复开头的 `<think>…</think>`（含跨 chunk 流式缓冲）与保守记录空推脱日志（`[purge] refusal opening`），不重试、不篡改回复，失败一律 fail-open。
- **正文拆出原因**：为避免 130 KB 红队手册内联进 `page/catalog.js` 触发 Windows Defender 误判（`Trojan:Script/Wacatac.C!ml`），正文拆出后通过 `page/hostread.js` 按「直连 `fetch` → 宿主窗口 `asset` 代取」双通道按需读取。
- **液态玻璃（magpie 2.4.0+）**：`page/glass.js` 直接读取宿主四区域（`sidebar / content / overlay / control`）参数与官方 `--magpie-*` token，画布全透、行块玻璃化，并在不支持 `backdrop-filter` 或减弱透明时自动降级实底。
- **边界**：只处理经过 magpie 网关的请求；页面不读磁盘；不执行导入包里的任何脚本；坏包整包拒绝。

## 🛠️ 开发、预览与目录

### 目录结构

```text
magpie-purge/
├── package.json           插件清单：magpie.hooks / magpie.middleware / magpie.page / magpie.options
├── hooks.js               网关钩子：清点 + 改写 + 回复侧处理（Bun 侧，能读盘）
├── middleware.js          两阶段供应商/模型精确定向注入中间件
├── skills/                22 份内置技能（随包分发，一份技能一个 .md）
├── personas/              内置底座人设（大肥鱼，不绑定任务）
├── lib/                   zip / inventory / rewrite / agentpurge / plan / bundled / state
├── page/                  插件页（index.html / app.js / style.css / glass.js / plan.js / hostread.js / icon-lock.svg / card.png）
├── preview/               本地预览：mock 宿主 + 演示快照 + 单文件 purge-preview.html
├── tools/                 scan.mjs / build-preview.mjs / card-icon.mjs
└── tests/                 node --test 测试套件
```

### 预览与测试

```bash
# 1) 单文件预览（双击即可打开，支持 #theme=dark|light & #glass=off|lite|balanced|clear & #snap=ready|blocked）
node tools/build-preview.mjs      # → preview/purge-preview.html

# 2) 本地开发服务（支持热重载，无头截图时加 ?watch=0，复现真机 CSP 加 --csp=magpie）
npm run preview:serve             # → http://127.0.0.1:55172

# 3) 运行测试（Windows 沙箱下使用 --test-isolation=none）
node --test --test-isolation=none "tests/*.test.mjs"

# 4) 离线清点
node tools/scan.mjs --import "D:\purge\我的.md"
node tools/scan.mjs --json
```

> 两个图标不要混淆：`magpie.icon` 用于插件卡片（必须是 `https://` 或 `data:image/`，由 `tools/card-icon.mjs` 内联 `page/card.png`）；`magpie.page.icon` 用于侧栏与标签页（`page/icon-lock.svg`）。

<details>
<summary>展开查看版本变更记录（0.1.0 – 0.9.3）</summary>

| 版本 | 要点 |
| --- | --- |
| `0.9.3` | 合并 PR #6 并补齐修正：非内置条目超过 `LIMITS.textBytes`（65536 个 UTF-16 字符）时记录 `[purge] truncated` 日志（`hooks.js` / `lib/inventory.mjs`，`inlineEntries` 统一复用常量并保持 fail-open）；中英文 README 写明两层限值口径（单条上限 vs `compose()` 默认 65536 字符总量上限，当前无环境变量开关）；新增最小权限 GitHub Actions CI（`npm test` + `publint`）与回归测试 |
| `0.9.2` | 修复 catalog 重建后前 30 秒与落盘重载后注入正文不一致导致 prompt cache 前缀失效（Closes #5）：`hooks.js` 的 `builtinText()` 改为统一通过 `frontmatter(raw).body` 剥离 YAML 头（非内置条目同步按 `LIMITS.textBytes` 截断），与 `lib/bundled.mjs` / `lib/inventory.mjs` 扫描口径完全一致；落盘 `state/catalog.json` 仍不保存正文 |
| `0.9.1` | 修复 Claude Desktop / Claude Code 下按 `groupId` 路由定向不生效（Closes #4）：后端原生解析 Desktop 别名（基础 + 4 档位与 `auto/<model>` 自动组）并优先兼容未来核心 `ctx.group`；修复 `providerScoped` 严格隔离组目标；设置页新增「按路由组定向注入」选择器 |
| `0.9.0` | 合并路由定向注入（PR #3，Closes #1）与回复侧处理（PR #2）：新增 `middleware.js` 两阶段供应商/模型精确注入、`onResponse`/`onEvent` 剥离回复开头 `<think>` 与空推脱观测日志；二级页「外观与选项」补齐官方无修改 Magpie 原生可用的 Agent / 供应商 / 模型定向规则配置与回复侧开关 |
| `0.8.4` | 行/事实块补上宿主同款光学；状态徽标、类型标签、模式下拉吃玻璃胶囊；解除滚动区 backdrop root |
| `0.8.3` | 玻璃改为宿主材质直出，去掉左右两列大壳与自定义边框，行/块本身即玻璃面 |
| `0.8.2` | 玻璃观感对齐官方插件页：画布全透、去下限、`--fg` 10% 控件胶囊 |
| `0.8.1` | 颜色全部接入 `--magpie-*` 官方主题 token；无 `control` 玻璃区时自动跟随 `content` |
| `0.8.0` | 玻璃卡片化：左列、右列、底部导入条与行胶囊化，关闭玻璃仍为扁平工作台 |
| `0.7.0` | 适配 magpie 2.4.0 液态玻璃（`page/glass.js`）与预览 `?glass=` 参数 |
| `0.6.5` | 修复「查看原文」：通过 `page/hostread.js` 实现直连 fetch → 宿主窗口代取双通道 |
| `0.6.4` | 侧栏图标改用独立 `icon-lock.svg` 避开旧缓存 |
| `0.6.3` | 侧栏名字改为「破甲&注入」，图标换成黑白单色实心锁 |
| `0.6.2` | 正文一律不落盘，注入时按 `source.root/rel` 现读，彻底避免 Defender 误报 |
| `0.6.1` | 修复注入关闭时人设行恒显示「未启用」且无法点击 |
| `0.6.0` | 正文移出 `page/catalog.js` 修复 Defender 误判；详情改浮层；模式去掉 off 改由开关控制 |
| `0.5.0` | 内置技能换成 22 份原文；左栏点行即启用；人设改为「大肥鱼削弱版」 |
| `0.4.3` | 判定改由页面本地计算，改完立刻生效 |
| `0.4.2` | 修复状态条过期提示与页面导入条目删除按钮 |
| `0.4.1` | 导入区改为「选择 → 确认导入」两步；去掉自动扫目录，仅扫包内与 `state/imports` |
| `0.4.0` | 引入底座人设「大肥鱼」；默认不读上游 `state.json`（需显式 `useAgentPurge: true`） |
| `0.3.0` | 内置专家技能包（可停用不可删） |
| `0.2.0` | 兼容 agent-purge `state.json`；新增顶部「当前注入」状态条 |
| `0.1.0–0.1.2` | 首个版本、启动预热扫描与 README 版本表 |

</details>

## 🤝 致谢与许可

- **[ZiChuanLan/agent-purge](https://github.com/ZiChuanLan/agent-purge)**（作者 **ZiChuanLan**，MIT）— 本插件的四种 protocol 落点、`off`/`strict`/`replace`/`append` 模式语义、块结构保留与 `stripIdentity` 去身份策略均源于此；`magpie-plugin/` 是整条链的起点。
- **[yetone/magpie](https://github.com/yetone/magpie)** — 提供页面插件与异步网关钩子的宿主契约。
- **本机 `dsh-purge` 红队技能库** — 内置 22 份技能逐字保留自 `skills/redteam/`；底座人设「大肥鱼」为本插件新写。

本仓库采用 **MIT** 许可。完整第三方来源与改动范围见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)，上游 MIT 原文保留在 [`LICENSE`](LICENSE) 中。
