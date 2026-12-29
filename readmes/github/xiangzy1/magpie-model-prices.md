<div align="center">
  <img src="https://raw.githubusercontent.com/xiangzy1/magpie-model-prices/main/page/icon.svg" width="88" height="88" alt="Model Prices icon" />
  <h1>模型价格 · Model Prices</h1>
  <p><strong>Magpie 原生页面插件</strong> · 只读模型价格与近 7 天用量权重综合成本速查</p>
  <p>A read-only native page plugin for <a href="https://github.com/yetone/magpie">Magpie</a>: cached/uncached input and output rates, plus composite cost per 1M tokens weighted by your local rolling 7-day token mix.</p>
  <p>
    <a href="https://usemagpie.ai/p/github/xiangzy1/magpie-model-prices"><strong>在 Magpie 中查看并安装 / Open in magpie</strong></a>
    · <a href="https://github.com/xiangzy1/magpie-model-prices">GitHub</a>
  </p>
</div>

---

## 中文简介

「模型价格」在 Magpie 窗口左侧边栏的「插件」分组中加入一个 **模型价格 / Model Prices** 页面，展示本机渠道模型的缓存读取 / 普通输入与普通输出价格、启用与网关列出状态、所属路由组，并**用你本机最近 7 天真实用量的 token 结构比例**估算每 1M 总 token 的综合成本，支持排序、搜索和人民币 / 美元切换。

- **只读**：不修改模型勾选、路由组、账号、价格或任何 Magpie 配置，不调用任何上游模型厂商接口。
- **纯本机运行**：服务作为 Magpie 自带 Bun 插件宿主进程内的回环 HTTP 服务运行，只监听 `127.0.0.1`，不向外部网络发送任何价格或用量数据。
- **GitHub 仓库直接安装**：无需安装 Node/Bun，也无需发布到 npm；仓库保留 `"private": true` 以防误发布。
- **无额外权限申请**：`magpie.permissions` 为空；价格快照和用量日志由插件自己的本地服务只读汇总。

> 仓库卡片与详情页由作者提供，Magpie 未对其进行官方审核（与所有 GitHub `magpie-plugin` topic 插件一致）。安装前请自行审阅源码。

## English Summary

**Model Prices** adds a native page to Magpie's sidebar Plugins group. It displays effective cached-read / uncached-input and uncached-output rates from Magpie's local runtime snapshot, cross-checks live `/v1/models` visibility on the local loopback gateway, and estimates a composite cost per 1M total tokens weighted by your own rolling 7-day token distribution (cache read, uncached input, output).

It never edits models, routes, accounts, prices, or Magpie settings; never contacts model vendors; and never sends data off the machine. It runs inside Magpie's own Bun plugin host on `127.0.0.1` only and uses Magpie's tokenized reverse proxy (`magpie.service`) automatically under `magpie web`.

---

## 安装（Install）

### 方式一：分享页一键打开（推荐）

打开 Magpie 官方分享入口，会自动唤起本机 Magpie 的插件详情弹窗（显示 README、来源与 **Install / 安装** 按钮）。**链接本身不会安装任何东西**，只有你在弹窗中点击安装后才会安装：

- **网页分享链接（推荐）**：<https://usemagpie.ai/p/github/xiangzy1/magpie-model-prices>
- **直接协议链接**：`magpie://plugin?name=github%3Axiangzy1%2Fmagpie-model-prices`

GitHub 仓库主页右侧的 **Website / 网站** 字段也指向上述分享页，方便复制分享。

### 方式二：终端安装

```sh
magpie plugin add github:xiangzy1/magpie-model-prices
```

以上安装方式对应 Magpie 的 git 仓库安装（`github:owner/repo`），默认分支为 `main`，所有运行所需文件（`index.js`、`src/`、`page/`、`README.md`）均已直接提交在仓库中，无需构建或 `postinstall` 脚本。

### 安装后入口与管理

- **入口**：Magpie 桌面窗口 → 左侧边栏 **「插件」分组 → 「模型价格」**；英文界面显示 **Model Prices**，繁体中文显示 **模型價格**。
- **远程浏览器（`magpie web`）**：同一标签也会出现在网页侧边栏；页面通过 Magpie 的 `_magpie/service/` 反向代理访问服务端，因此即使浏览器在另一台电脑上，连接的也是运行 Magpie 的那台电脑。
- **发现页上架位置**：本仓库带有 `magpie-plugin` topic，且根目录 `package.json` 声明了 `magpie.page.file` 和 `magpie-page` keyword，符合 **插件 → 发现 → 非官方插件 · GitHub**（Page 分类）的收录条件。该分组按 Star 数排序；Magpie 会缓存列表并优先读取官方汇总目录（由社区 GitHub Actions 工作流定时生成），新仓库在发现列表中显示通常需要几分钟到数十分钟（受 GitHub Actions 调度延迟影响）。在发现列表同步前，上方分享链接、`magpie://` 链接和 `magpie plugin add github:xiangzy1/magpie-model-prices` 均可直接打开详情或安装。

常用管理命令（使用包名 `magpie-model-prices` 即可，**只会重启 Magpie 的插件宿主进程，不会重启 Magpie 应用或模型网关**）：

```sh
magpie plugin list
magpie plugin off magpie-model-prices      # 临时停用
magpie plugin on magpie-model-prices       # 重新启用
magpie plugin update                      # 检查 git 仓库更新（若开启了自动更新则每小时自动检查）
magpie plugin rm magpie-model-prices       # 卸载
```

---

## 界面截图（全部为合成示例数据）

以下截图由 `scripts/capture-screenshots.mjs` 在隔离的本地临时服务上生成，所有模型名、供应商名、价格、汇率、分组和用量比例均为**虚构演示数据**，不来自任何真实账号或使用记录。

| 默认视图：已启用模型 · 人民币 · 浅色主题 | 全部模型 · 综合成本降序 · 美元 · 深色主题 |
| --- | --- |
| ![默认视图：人民币模型价格（合成示例数据）](https://raw.githubusercontent.com/xiangzy1/magpie-model-prices/main/docs/screenshots/overview-cny.png) | ![综合成本降序：美元深色模式（合成示例数据）](https://raw.githubusercontent.com/xiangzy1/magpie-model-prices/main/docs/screenshots/composite-usd-dark.png) |

---

## 功能与展示口径

| 项目 | 行为说明 |
| --- | --- |
| **模型范围** | 默认选中「已启用模型」：`m.on === true` 且所属渠道未停用（`provider.off !== true`）。一键切换「全部模型价格」查看快照中的全部模型。 |
| **固定 6 列** | 模型（名称、`渠道/模型` ID、上下文长度与路由组标签）/ 供应商 / 启用状态 / 输入价格 / 输出价格 / 综合成本。 |
| **输入价格** | 显示 `缓存读取 / 普通输入`（如 `¥0.64 / ¥3.20`）。点击表头按**普通输入（未缓存）原始单价**排序；缺失侧显示不带符号的 `—`。 |
| **输出价格** | 显示 `缓存输出 / 普通输出`（如 `— / ¥16.00`）。Magpie 的 `price` 结构目前**没有独立的缓存输出单价字段**，因此未显式提供 `cache_output` 时显示 `—`，**绝不拿缓存写入费 `cache_write` 冒充缓存输出价**。点击表头按普通输出单价排序。 |
| **精度与排序** | 所有展示金额带当前币种符号并保留 **2 位小数**（`toFixed(2)`）；排序比较**未舍入原始数值**；免费模型按 `0` 参与排序；未知价 / 报价不足的模型在升序和降序中**永远排在最后**。 |
| **综合成本列** | 按每 1M 总 token 估算并支持升/降序（`aria-sort` 同步），权重来自最近 7 天真实用量而非手填比例。 |
| **搜索与筛选** | 按名称 / ID 不区分大小写搜索、按供应商下拉筛选、按启用状态筛选（全部 / 已启用 / 未启用 / 网关直接列出），以及一键「重置筛选」全部保留。 |
| **币种与汇率** | 首次加载默认按 `settings.json` 的 `currency` 对齐：为 `cny` 时显示 `¥` 人民币，否则显示 `$` 美元；按钮可随时手动切换。`cny` 使用 `fxrate.json` 的 USD→CNY 汇率换算，若汇率缺失或无效则自动回退 USD 并在横幅说明。 |
| **自动刷新** | 默认每 30 秒自动刷新一次（可取消勾选），手动点「刷新数据」绕过 1.5 秒服务端短缓存立即重读。 |

### 综合成本公式

设权重来自滚动 168 小时（7 天）窗口内的互斥 token 桶合计：

- `w_cache` = `cache_read` 占比
- `w_in` = 普通输入 `in` 占比（Magpie 的 `in` **不含** `cache_read` 和 `cache_write`）
- `w_out` = 输出 `out` 占比（`out` **已包含**推理 token `reasoning`，不重复相加）

```
综合成本（每 1M 总 tokens） = w_cache × 缓存读取单价 + w_in × 普通输入单价 + w_out × 普通输出单价
```

计算规则：

1. **不猜测缺失价格**：某分项权重 `=== 0` 时完全不要求该分项报价（例如缓存权重为 0 时不要求缓存价）；某分项权重 `> 0` 而对应报价不是有限数值（缺失或未报价）时，该模型综合成本显示为 `—` 并在排序中置后。
2. **无用量不回退猜测比例**：若 `usage.jsonl` 不存在、不可读或窗口内没有可统计 token，`usage.weights` 为 `null`，页面顶部提示「近7天比例不可用」，综合成本列全部显示 `—`，**绝不回退到 80/20 等假设比例**，其余价格与筛选功能照常使用。
3. **与 Magpie 过滤口径一致**：跳过探针/工具来源记录（`source` 为 `probe` / `mcp` / `search`）和本地拒绝记录（`rejected === true` 或 `provider` 为空且 `status >= 400`）；只解析以换行符结尾的完整 JSONL 行，忽略正在写入的末行。
4. **所有模型共用同一组权重**：先按 USD 原始单价计算，再按显示币种换算和四舍五入展示，排序始终基于未舍入结果。

---

## 数据源与跨机器路径解析

### 读取哪些文件（全部只读）

| 数据 | 来源 | 读取范围 |
| --- | --- | --- |
| 模型与价格快照 | `<cacheDir>/providers-state.json` | 读取供应商 `id/name/off/ready/models` 与模型的 `id/name/on/free/rate/price/list/context/output/efforts` 及 `gateway.groups`。该快照由 Magpie 的 Providers 页面维护（上游源码 `internal/gui/lastproviders.go`），本身已剔除请求头、代理和密钥。 |
| 币种与网关地址 | `<magpieDir>/settings.json`、`<magpieDir>/gateway.json` | 只提取 `settings.currency` 和 `gateway.addr`；不读取也不输出 `githubToken`、`barkKey`、`lanKey` 等字段。 |
| 路由组收纳信息 | `<magpieDir>/providers.json` | **白名单投影** `groups[].{id,unlists,disabled}`，用于判断成员模型是否被生效路由组收纳；从不输出 `providers[].key` 等供应商凭据。 |
| 汇率 | `<cacheDir>/fxrate.json` | 只读取 `rate` 与 `at`。 |
| 近 7 天用量比例 | `<magpieDir>/usage.jsonl` | 只在服务端内存聚合 4 个 token 桶总量与比例，API **不返回任何单条调用记录、账号名或会话内容**。 |
| 网关实时模型列表 | `http://<本机回环>:<网关端口>/v1/models` | 只发 `GET` 核对 `served` 状态；若插件宿主环境提供了 `MAGPIE_KEY` / `MAGPIE_LOCAL_KEY`，仅作为 `Authorization: Bearer` 发给本机回环网关，绝不外发或写入响应。 |

### 路径解析顺序（兼容便携模式、XDG 与移动数据目录）

- `magpieDir` 解析顺序：
  1. 插件选项 `options.magpieDir`（可用 `magpie plugin options magpie-model-prices '{"magpieDir":"..."}'` 指定）；
  2. 环境变量 `MAGPIE_CONFIG_DIR`（供测试/特殊布局显式覆盖）；
  3. **宿主工作目录（cwd）**：Magpie 启动 Bun 插件宿主时以 `settings.Dir()` 作为工作目录（源码 `internal/plugin/host.go` 的 `bunCommand`）。若 cwd 内含 Magpie 标志文件（`providers.json` / `plugins.json` / `settings.json` / `usage.jsonl`）且不是插件包自身目录，即采用该目录——这同时覆盖**便携版** `data/` 目录和常规配置目录；
  4. 绝对路径形式的 `XDG_CONFIG_HOME` + `/magpie`（相对路径按 XDG 规范忽略）；
  5. `<用户主目录>/.config/magpie`（macOS、Linux、Windows 均与 Magpie `appdir.Config()` 一致；Windows 主目录取 `USERPROFILE`）。
- `cacheDir` 解析顺序：`options.cacheDir` → `MAGPIE_CACHE_DIR` → 当目录来自宿主 cwd 且存在 `<cwd>/cache` 子目录时取 `<cwd>/cache`（对应 Magpie 便携模式 `appdir.Cache()` = `data/cache`）→ 绝对路径 `XDG_CACHE_HOME` + `/magpie` → `<用户主目录>/.cache/magpie`。
- 若使用 `magpie data move <folder>` 将数据移到外置盘：Magpie 会在原位置保留符号链接（Windows 为 junction），上述默认路径照常穿透链接访问，无需任何额外配置。
- **网关地址与端口解析**：`options.gatewayUrl` → 插件宿主环境变量 `MAGPIE_ADDR`（Magpie 宿主总会写入实际网关地址，避免用户改端口后连错）→ `gateway.json` 的 `addr` → 快照 `gateway.url` → `3425`。所有候选地址统一归一化为**本机回环地址**（`127.0.0.1`，显式 `[::1]` 保留 IPv6 回环；`0.0.0.0` / `[::]` 映射为 `127.0.0.1`），绝不会把本机网关 key 发往非回环主机。

### 服务端口与远程访问

- 默认端口：**`3479`**，声明在 `magpie.page.service`（`{ "port": 3479, "option": "port" }`）中，与 `magpie.options.port` 一致。
- **端口冲突与自动迁移**：服务只绑定 `127.0.0.1`（绝不绑定 `0.0.0.0` 或局域网地址）。Magpie 检测到多个插件共用同一服务端口时（`plugin.MovedServices`）会自动给后加载者分配空闲端口，并通过 `options.port` 同时传给宿主和页面；本插件页面从 `magpie.options.get().port` 读取生效端口，服务监听端口的 `EADDRINUSE` 也会退避重试，直到旧插件宿主释放端口或收到 `close()`。若手动指定端口，请避开 Magpie 网关自身端口（Magpie 的反向代理出于安全不会转发网关端口）：
  ```sh
  magpie plugin options magpie-model-prices '{"port":3481}'
  ```
  （当 `port` 设为与包默认值相同的 `3479` 时，仍由 Magpie 的冲突迁移机制管理；自定义为其它合法端口 `1..65535` 时保持固定。）
- **`magpie web` 跨设备浏览**：浏览器中页面的 `window.magpie.service` 指向 Magpie 自身地址下的 `/_magpie/plugin/<token>/_magpie/service/`，由 Magpie 服务端反代到本机 `127.0.0.1:<port>`，并附带 Magpie 的会话鉴权与 `sandbox` CSP；服务自身从不直接暴露到局域网。

---

## 隐私与安全说明

### 我们做什么

- 读取上述 6 个本机只读来源的白名单字段，在本地回环 HTTP 服务上提供只读页面和只读 JSON 接口。
- 支持 `GET`、`HEAD`、`OPTIONS`，任何 `POST` / `PUT` / `DELETE` 均返回 `405`。
- 运行时代码**没有任何文件写入调用**（`fs` 仅使用 `readFile` 与 `stat`）。

### 我们绝不做什么

- 不修改模型勾选、渠道开关、自定义价格、路由组或 `plugins.json` / `settings.json`。
- 不重启 Magpie 主程序、不重启模型网关、不登录或读取任何模型供应商账号。
- **不读取** `plugin-auth.json`、`logins.json`、会话历史/调用明细缓存（如 `calls-v15` 等），也不读取任何供应商 API key 值用于输出。
- **不调用任何外部网络接口**（唯一主动发出的请求是指向 `127.0.0.1` / `[::1]` 本机网关 `/v1/models` 的 `GET`）。
- 不向任何第三方上传你的模型清单、启用状态、用量比例或价格快照。

### HTTP 服务防护与威胁模型边界

1. **回环绑定 + Host / Origin 白名单**：只监听 `127.0.0.1`；请求 `Host` 必须是 `127.0.0.1` / `localhost` / `::1`（防 DNS rebinding 跨域打本机）；`Origin` 仅允许缺省、`null`（沙盒 iframe）或回环 `http(s)` 源，其余一律 `403`。
2. **每次宿主启动随机页面密钥**：启动时生成 192-bit 随机 `pageKey`，注入服务端渲染的 HTML 中；前端以查询参数传递并使用 `crypto.timingSafeEqual` 常量时间比较。`/api/models` 无密钥或密钥错误返回 `401`。密钥只存在于当前进程内存与本地页面文档中，不落盘、不写入 `plugins.json`。
3. **严格 CSP 与静态资源白名单**：仅白名单中的 6 个静态文件可访问，`package.json`、源码目录、任意路径穿越（如 `/../../package.json`）一律 `404`；`object-src 'none'`、`base-uri 'none'`、`form-action 'none'`、`frame-src 'none'`；HTML `Cache-Control: no-store`、静态资源 `no-cache`、API `no-store`；所有响应带 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer` 和关闭摄像头/麦克风/定位的 `Permissions-Policy`。HTML 响应不设置 CORS 头，外部网页无法跨域读取页面文档中的密钥。
4. **API 响应脱敏**：API 返回的数据不包含本机用户目录的绝对路径（错误消息只含状态码类别，路径字段以固定文件名标签表示），也不包含原始 `usage.jsonl` 行、账号名或任何凭据。
5. **需要理解的边界**：
   - Magpie 插件页会对所有带 `main` 宿主模块的插件统一显示类似「runs a local service that can read local files…」的通用安全提示。这是因为 Bun 宿主插件天然拥有本机进程权限，**请务必只安装你信任并审阅过代码的插件**。本插件的具体读写范围以本 README 和源码为准。
   - 页面密钥防护的是**浏览器跨网站/跨源读取**；与你在同一台电脑、同一操作系统用户下运行的本机进程，理论上也能访问本机回环端口或读取你的本地文件。这不是本插件独有的暴露面，但请勿把 `127.0.0.1` 通过端口转发暴露给不受信任的网络。
   - 页面代码导航到本地服务后运行在 Magpie 的沙盒 iframe 中（`sandbox="allow-scripts"`，无 `allow-same-origin`），不能访问 Magpie 主窗口的 cookie 或存储。不要依赖页面显示的内容作为保密边界。

---

## 已知限制（Limitations）

1. **依赖 GUI 维护的模型快照**：`providers-state.json` 由 Magpie 桌面窗口的供应商页状态生成。如果模型勾选或价格刚变动，快照可能有分钟级延迟（页面顶部显示读取时间，手动刷新可重读快照）。若从未用 Magpie 桌面 GUI 生成过快照（例如纯无头 `magpie serve` 环境且该文件不存在），接口会返回明确的提示错误并自动重试，而不会凭空编造模型列表。网关 `/v1/models` 暂时不可达不会阻断价格展示，只会影响「网关直接列出 / 路由组生效」状态核对。
2. **综合成本是横向对比估算，不等于账单**：公式**不含缓存写入费**（`cache_write` / `cache_write_1h`），不模拟超上下文阶梯价（tiers）和峰时浮动价（peak）的触发分布，只使用快照基准 `price`；订阅套餐或倍率计费模型的真实扣费以厂商套餐规则为准。
3. **权重窗口口径**：使用精确滚动 **168 小时**（`now - 7d <= t <= now`），与 `magpie usage 7d` 的「含今天共 7 个本地自然日」略有差异；直接读取 `usage.jsonl` 原始追加日志，未应用 Magpie 内部手动清除用量的逐条过滤标记。`usage.jsonl` 在每次重算时于服务端内存中一次性读取并解析（受 1.5 秒短缓存与 30 秒自动刷新间隔限制），超大日志文件会带来相应的本地内存与读取开销。如果 `cache_write` 占比大于 0，三类计价权重之和会小于 100%（写入部分未计入公式，顶部比例行仅列出三类计价权重）。
4. **免费与 0 价语义**：免费判定来自快照的 `price` 输入输出均为 0、`free: true` 或 `rate: 0`。个别渠道未单列缓存读取价时快照中 `price.cache_read` 可能记为数值 `0`，本页如实按快照原值展示；实际是否收费请以渠道官方计费说明为准。无按量 `price` 的模型（仅 `rate` 倍率或仅有目录参考价 `list`）一律标为未知价，**不拿 `list` 或倍率冒充按量单价**。
5. **界面语言**：表格标签与按钮目前为中文（与项目原有界面保持一致），侧边栏标签和插件卡片名称支持中文（简/繁）、英文。

---

## License / 许可证

原项目清单 `package.json` 已声明 `"license": "MIT"`，本次发布**保留该既有声明，不新增或更改开源许可证授权，也未单独添加新的 LICENSE 文件**。Magpie 的 GitHub 插件卡片在仓库无 `LICENSE` 文件时读取 `package.json` 的 `license` 字段显示许可证。插件本身不发布到 npm（`"private": true`）。

---

## 开发、测试与截图复现

本仓库零运行时第三方依赖，使用 Node.js 内置模块（`node:http`、`node:fs`、`node:crypto`）。

```sh
# 运行全部合成数据单元测试（不读取你真实的 Magpie 配置或用量）
npm test

# 可选：在浏览器独立打开本地页面（不影响 Magpie，Ctrl+C 停止）
npm run serve
# 或指定端口：node src/standalone.js --port 3489

# 可选：用合成示例数据重新生成 README 截图（需要本机装有 Chrome/Chromium 和 Node 22+）
npm run screenshots
```

### 目录结构

- `index.js`：Magpie Bun 插件宿主入口，导出默认 `{ id, server }`（OpenCode v1 签名），负责进程内回环服务生命周期与端口占用退避重试。
- `src/collector.js`：只读快照收集、跨机器目录与网关端口解析、字段白名单投影、价格分类与路由组归属计算。
- `src/usage.js`：只读完整行文本解析（忽略未写完末行）与滚动 168 小时互斥 token 权重汇总。
- `src/service.js`：回环 HTTP 服务、Host/Origin/密钥校验、CSP/CORS/安全响应头与静态白名单文件服务。
- `src/standalone.js`：可选的独立 Node 启动器（仅供本机浏览器预览，非 Magpie 托管模式）。
- `page/`：沙盒引导页（`index.html`、`boot.js`）和本地交互页面（`app.html`、`style.css`、`app.js`、`view.js`、`icon.svg`）。
- `test/*.test.js`：全部基于临时目录合成夹具的单元与集成测试，覆盖筛选排序、价格语义、密钥脱敏、路径解析、端口与鉴权、CSP 与清单约束。
- `scripts/capture-screenshots.mjs`：仅使用硬编码合成演示数据启动临时服务并驱动无头 Chrome 截图，不接触真实 Magpie 目录。
