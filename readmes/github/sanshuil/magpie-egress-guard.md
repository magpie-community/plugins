# magpie-egress-guard

项目主页：<https://sanshuil.github.io/magpie-egress-guard/>

[magpie](https://github.com/yetone/magpie) 插件：给每个 AI 配一条出口规则（地区、节点、出口 IP、机房），线路不符合就拒绝该 AI 的请求，并在 magpie 窗口里提供「出口拦截」页面做线路检测。

**English:** A magpie plugin that checks the network line each AI vendor's traffic leaves on (country, proxy node, egress IP, Cloudflare colo) and skips subscription accounts whose line does not match the vendor's rule. Judgement is by the actual magpie provider, not by the agent that sent the request. Includes an in-app page for rules, provider mapping and line checks. A background probe (macOS LaunchAgent) does the measuring.

仅支持 macOS（后台检测依赖 LaunchAgent；其他系统可前台运行 probe）。

## 工作方式

| 部分 | 作用 |
|---|---|
| `bin/probe.mjs` 后台检测 | 每隔一段时间请求各厂商 API 域名的 `/cdn-cgi/trace`，得到出口 IP、国家、Cloudflare 机房；如有 mihomo / clash 内核的控制器（Unix socket 或 HTTP，自动探测，不限客户端），再查这条连接实际走的代理链。结果写进插件 options |
| `egress-guard.middleware.js` 网关中间件 | 在 magpie 网关里，按实际 provider 找到厂商规则；`onAccount` 对线路不符的订阅账号返回 `{skip:true}`，让它跳过这次请求 |
| `page/` 出口拦截页面 | 在 magpie 侧边栏「插件」里。编辑规则、超时，查看每条线路，点「检测」立即重测 |

页面在 magpie 的沙箱里运行，不能联网，所以「检测」按钮由后台检测进程执行。

## 规则

每个 AI 一条规则，在页面上编辑：

| 设置 | 说明 |
|---|---|
| 开关 | 开启后才管这家 AI 对应的 provider |
| 地区 | 「只允许」或「禁止」一组国家代码；留空不限 |
| 节点 | 线路须经过的代理名（代理链里任意一个），可用 `*` 通配；需要内核的外部控制器（自动探测，Unix socket 或 HTTP 均可） |
| 出口 IP | IP 或 CIDR，IPv4/IPv6 都行 |
| 机房 | Cloudflare 机房代码，如 `FRA` |
| 无法确认时 | 「拦截」或「放行」 |

设了的条件全部满足才放行；任一条件不符合就跳过这次尝试（即使「无法确认时」选了放行）。

### Provider → 厂商

页面顶部的「Provider → 厂商」表决定每个实际 provider 归哪家规则管：

- 内置映射把 `anthropic`、`openai`、`google`、`xai`、`mistral` 等 provider 归到对应厂商。
- `kiro`、`trae-cn`、`opencode-zen-free`、`workbuddy` 等插件 provider 默认是「不拦截」。Claude Code 即使被 magpie 转到 Kiro，也不会再按 Anthropic 的规则处理。
- 可以在页面把任意 provider 改成某家厂商，或改成「不拦截」。
- 未映射的 provider 不拦截。

默认值：

| AI | 默认 |
|---|---|
| Anthropic（Claude Code、Claude Desktop）、OpenAI（Codex） | 开启；只允许 `DE`；无法确认时拦截 |
| Google Gemini、xAI Grok、Mistral | 关闭；禁止 `CN,HK,MO`；无法确认时拦截 |

### 慢不等于错

- 检测超时默认 8 秒，失败重试 1 次（间隔 1 秒），都可在页面调整；只测已开启保护的厂商。
- 某家一直正常的线路突然测到一次不符合规则，会立刻复测一次；两次都不符合才写 BLOCK，避免公司代理偶发从别的出口回包时误拦。
- 某次检测连不上时，沿用上一次测到的线路，直到超过有效期；有效期 = 2 × 检测间隔 + 超时 × (重试 + 1) + 30 秒（至少 180 秒）。
- 测到了但线路不对（节点、IP、地区不符），立即拦截，不沿用。

### TLS 探测

探针默认优先用 **Go 的 `crypto/tls`**（`bin/trace.go`，首次使用时编译到 `~/.cache/magpie-egress-guard/trace-go`）发起 TLS 探测，和 magpie 自身使用同一套 TLS 栈；没有 Go 时自动回退到 Node。部分公司代理会按 TLS 指纹把 Node 的连接分到不同出口，导致探针测到的线路和 magpie 实际走的线路不一致。页面的 `probe.tls` 可选 `auto`（默认）/ `go` / `node`。

### 怎么测 Gemini

Google 的 API 不在 Cloudflare 后面，没有 trace。probe 先连 `generativelanguage.googleapis.com`，在内核控制器里查这条连接的代理链，再找一个代理链完全相同的 Cloudflare 域名，用它的 trace 作为出口。没有控制器或找不到同链路的域名时为「无法确认」。

## 安装

```sh
git clone https://github.com/sanshuil/magpie-egress-guard.git
cd magpie-egress-guard
npm test

magpie plugin add "$PWD"            # 或 magpie plugin add github:sanshuil/magpie-egress-guard
node bin/probe.mjs --once --dry     # 看一次检测结果，不写配置
node bin/install-agent.mjs          # 安装后台检测（LaunchAgent），立即开始
```

然后在 magpie 侧边栏「插件 › 出口拦截」里检查结果、调整规则。

`install-agent.mjs` 参数：`--label`（默认 `io.github.magpie-egress-guard`）、`--log`（默认系统临时目录下 `magpie-egress-guard.log`）、`--node`（默认 PATH 里的 node）、`--` 之后的参数原样传给 probe。

### probe 参数

- `--proxy host:port | none`：默认读 macOS 系统 HTTPS 代理；`none` 直连（由 TUN 接管）
- `--controller <unix 路径 | http://host:port>`：mihomo / clash 内核的外部控制器。默认**自动探测**：从正在运行的内核进程参数（`-ext-ctl-unix`、`-ext-ctl`、`-f`）及其配置里的 `external-controller` / `external-controller-unix` / `secret` 读取，找不到再试 Clash Verge 的常见 socket 路径。也可用环境变量 `EGRESS_GUARD_CONTROLLER`。所以换客户端（Clash Verge、Mlash 等）不需要改配置。
- `--controller-secret <s>`：HTTP 控制器需要密钥时使用，也可用 `EGRESS_GUARD_CONTROLLER_SECRET`；不设时自动取内核配置里的 `secret`。密钥只在检测时使用，不会写进插件 options 或检测结果。
- `--mihomo <unix socket>`：`--controller` 的旧名字，仍然可用
- `--magpie <path>`：magpie 可执行文件，默认 `/Applications/magpie.app/...`，也可用 `MAGPIE_BIN`
- `--interval`、`--timeout`：仅首次作为默认值，之后以页面设置为准
- `--once`、`--dry`

## 覆盖范围

- 判断依据是**实际 provider**，不是发起请求的 agent。订阅账号（包括 Kiro 等插件账号）在 `onAccount` 里被跳过；key 账号没有 `onAccount`，目前无法被跳过，只会在 `onProvider` 里记录诊断。
- 只管经过 magpie 网关的请求；agent 绕过 magpie 直连时管不到。
- 判断的是最近一次检测的线路，两次检测之间切了节点要等下一次检测。
- probe 和 magpie 是不同进程；如果代理按进程分流，二者规则需一致。probe 能看到 magpie 自己的连接时会比较代理链，不一致记为「无法确认」。

## 应急 / 卸载

```sh
magpie plugin off magpie-egress-guard                 # 立即停止拦截（或在页面关掉总开关）
node bin/install-agent.mjs --uninstall                # 停止并删除后台检测
magpie plugin rm magpie-egress-guard
```

## 开发

改了 `egress-guard.middleware.js` 后运行 `node scripts/build-page.mjs`（页面用它生成的 `page/rules.js`，与中间件同一套判断）；`npm test` 会检查是否同步。

## License

MIT
