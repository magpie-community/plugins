# agy-quota

开源的 **Antigravity (AGY) 家庭组 20x 拼车额度透明监控与按需校准工具**（MIT 协议）。

> **单一开源仓库，三种安装方式任选，全员统一只需 3 个参数**（服务域名、拼车码、自己邮箱）。默认纯只读本地日志，**0 次调用 `agy` CLI、0 次额外请求 Google 服务器**。

---

## 核心特性（v0.6.2）

- **三合一单仓库**：一个仓库同时提供 **独立 Go 单二进制**（服务端 + 无头采集器）、**Orca 右侧栏插件** 与 **Magpie 页面插件**，三端共用同一套协议、3 参数语义与严格隐私脱敏规则。
- **默认零 CLI 调用（零风控顾虑）**：三端客户端默认全部关闭自动调用 `agy usage --json`（`sync_official_quota` 默认 `false`），开箱即用时对 Google 服务器 **0 次额外请求**，100% 纯只读本地 JSONL 日志扫描。
- **两种零风险按需校准方式（任选，都不后台空转）**：
  - **方式 A（网页手填，0 CLI 调用）**：在网页看板点击 **「填入官方剩余 %」**，顺手填入 AGY 界面看到的剩余百分比（0~100）与可选重置时间，服务端立即保存并实时反推「实时计算额度」供全队对照。
  - **方式 B（手动单次上传官方余量 / `agy-quota sync-official`）**：随时在 Orca / Magpie 点击 **「上传官方余量」** 或在终端执行一次 `agy-quota sync-official`，以只读方式采集并上传当前官方剩余百分比与重置时间后**立刻退出**，绝不常驻轮询（也支持在配置文件或插件设置中手动开启 **「自动低频上传官方余量 (agy usage)」** / `sync_official_quota: true`：全车 4 人只需 1 人开启，默认关闭，≥30 分钟且有新用量时低频只读采集并上传官方剩余百分比与重置时间）。
- **双池独立展示「官方参考额度 + 实时计算额度」**：
  - **Gemini 池**：默认官方参考额度 `5h = $600` / `7d = $2,400`；
  - **Claude & GPT 池**：默认官方参考额度 `5h = $25` / `7d = $50`；
  - 两池各自独立展示 **官方剩余百分比与重置时间**、**官方参考额度**（站长可在「池子与费率」页双池统一保存）与 **实时计算额度**（`当前周期内全车已上报总和 ÷ 官方已用%`，当官方已用 ≥ 5% 时自动反推，`< 5%` 触发低样本保护回退参考额度；站长亦支持按池手动校准周期起算时间）。若实测计算额度明显低于官方参考额度，一眼就能排查是否有队友尚未接入客户端。
- **匿名同机去重与未登录副机隔离**：三端自动生成匿名 `device_id`（不上传主机名或硬件明文），同一物理机同时运行 Go / Orca / Magpie 客户端自动去重合并为 1 台设备；仅同步配置但未登录反重力账号且无用量的副机不会虚增设备数，也不会污染主设备账号匹配状态。
- **三端「剩余 / 已用」联动切换与 Orca 自动刷新**：Web、Orca 与 Magpie 三端统一支持带持久记忆的「剩余 / 已用」全局联动切换；Orca 面板在可见态下每 20 秒自动刷新全队看板，省去手动点刷。
- **极简网页交互与一级多 Tab 导航**：打开云端网页只需输入 **拼车码** 即可直看全队汇总与所有成员双比例卡片，在顶栏 **「我的身份」** 下拉框点选自己的邮箱即可高亮本人卡片、修改显示昵称备注或手动填入官方剩余 %（Cookie `HttpOnly + SameSite=Lax` 持久记忆，刷新不丢失）；站长通过 `AGY_QUOTA_OWNER_KEY` 登录后，顶部直接展开 **「配额看板 / 成员管理 / 池子与费率 / 车队与安全」** 四个一级导航 Tab，彻底告别嵌套弹窗。
- **零正文泄露 & 严格权限隔离**：仅提取脱敏 `session_hash`（`SHA-256(conversation_id)` 前 16 位小写十六进制）、`step_index`、模型名与 Token 计数，绝不读取对话正文、代码路径或任何 OAuth 凭据；建车、锁车、重设拼车码、管理成员/费率/参考额度严格受 `AGY_QUOTA_OWNER_KEY` 站长口令保护。

---

## 一、三种客户端安装方式（统一 3 参数）

所有客户端统一只需填写 **3 个参数**：

| 参数 | 说明 | 示例 |
| :--- | :--- | :--- |
| **服务域名** (`server_url` / `serverUrl`) | 拼车服务端地址（填裸域名自动补全 `https://`） | `quota.example.com` |
| **拼车码** (`carpool_code` / `carpoolCode`) | 站长发放的车队拼车码（自动去空格转大写） | `AGY-XXXX-XXXX-XXXX` |
| **自己邮箱** (`email`) | 你在 Google 家庭组里的邮箱（自动转小写，用于身份合并与本地严格过滤） | `alice@gmail.com` |

> 同一个邮箱在多台电脑（如公司机 + 家用机 + 笔记本）安装客户端，服务端会自动合并到同一名成员卡片下，互不踢号。

### 方式 1：独立 Go 单二进制（无头后台，零本地端口）

从 [GitHub Releases](https://github.com/robinkit/agy-quota/releases) 下载对应平台单文件可执行程序（Windows / macOS arm64 & amd64 / Linux amd64 & arm64），在同目录新建 `agy-quota.json`：

```json
{
  "server_url": "https://quota.example.com",
  "carpool_code": "AGY-XXXX-XXXX-XXXX",
  "email": "alice@gmail.com"
}
```

或使用命令一键生成并启动：

```bash
./agy-quota init --server https://quota.example.com --code AGY-XXXX-XXXX-XXXX --email alice@gmail.com
./agy-quota agent
```

常用运维命令：

```bash
./agy-quota status              # 只读查看绑定状态、本机识别邮箱与本地同步计数
./agy-quota sync-official       # 按需手动单次同步官方 agy usage --json 剩余比例并立刻退出（不常驻轮询）
./agy-quota autostart install   # 安装跨平台开机自启（Windows / macOS / Linux）
./agy-quota autostart status    # 查看开机自启状态
./agy-quota --version           # 查看版本号
```

### 方式 2：Orca 插件（右侧栏实时看板 + 后台常驻采集）

已接入 **Orca 官方插件市场**（`orca-plugin`）：可在 Orca 插件市场搜索 **AGY Quota** 直接安装，或通过命令行一条命令安装：

```bash
orca plugin install robinkit/agy-quota
```

在 Orca 右侧栏打开 **AGY Quota** 面板（或在 Orca 插件设置中）填入 3 个参数即可自动上车、首屏自动加载全队看板并持续静默上报。

### 方式 3：Magpie 插件（托盘常驻采集 + 内嵌全队看板）

已接入 **Magpie 官方插件市场**（`magpie-plugin`）：可在 Magpie 插件市场搜索 **AGY Quota** 直接安装，或通过命令行一条命令安装：

```bash
magpie plugin add github:robinkit/agy-quota
```

在 Magpie 打开 **AGY 拼车额度** 页面（或通过 `magpie plugin options agy-quota`）填入 3 个参数即可无感上车，全队看板与已保存配置自动同步渲染。

---

## 二、云端看板使用流程

1. 浏览器打开你的拼车看板网址（例如 `https://quota.example.com`）。
2. 首屏输入 **拼车码**，直接进入车队总览页查看全队消耗、双池官方剩余水位与全部成员卡片。
3. 在页面顶栏 **「我的身份」** 下拉框中点选自己的邮箱：
   - 浏览器通过 `HttpOnly + SameSite=Lax` Cookie 持久记住你的身份，刷新不丢失；
   - 本人成员卡片将高亮显示「我」徽标，支持随时修改显示昵称备注或手动填入官方剩余 %；
   - 切回「仅查看全队（未选身份）」即可清除选中身份。
4. **站长管理**：点击首屏底部的「站长入口」（或顶栏「站长入口」），使用服务端 `AGY_QUOTA_OWNER_KEY` 登录后可在最外层四个一级导航 Tab（**配额看板 / 成员管理 / 池子与费率 / 车队与安全**）中直达管理全部成员、设备凭据、双池官方参考额度、模型单价与多车队切换/锁车/轮换拼车码。

---

## 三、零风险共享池按需校准原理

Google One Ultra 20x 家庭组所有成员共享同一个池子。为彻底规避后台高频查询官方接口的顾虑，v0.5.1 起三端客户端**默认完全关闭自动调用 `agy` CLI**（对 Google 服务器 0 次额外请求），仅纯只读扫描本地 JSONL 日志，并提供两种按需校准方式：

1. **方式 A（推荐，网页手填，0 次 CLI 调用）**：
   - 在云端看板点击 **「填入官方剩余 %」**（或任意池子卡片右上角「填入官方 %」），选择配额池（Gemini / Claude & GPT）与周期窗口（7 天周池 / 5 小时池），输入在 AGY 界面看到的剩余百分比（0~100）与可选重置时间。
   - 服务端将快照标记为 `source=manual` 并立即反推「实时计算额度 = 全车已上报等效美元 ÷ 官方已用比例」，全队刷新即见。
2. **方式 B（手动单次命令 `agy-quota sync-official`）**：
   - 需要精确同步官方重置时间与四桶比例时，在终端手动执行一次 `./agy-quota sync-official`：
     - 跨平台自动查找 `agy`（PATH + Windows `%LOCALAPPDATA%\agy\bin\agy.exe` / macOS & Linux 常见目录兜底）；
     - 严格防串号保护：仅当本机 AGY CLI 明文日志中的当前活跃账号邮箱与配置 `email` 一致时才上报白名单数值（`gemini-weekly` / `gemini-5h` / `3p-weekly` / `3p-5h`），采完**立刻退出**、绝不常驻轮询。
   - 若你希望后台自动低频上传，可在 `agy-quota.json` 中手动显式添加 `"sync_official_quota": true`（或在 Orca / Magpie 插件设置中手动开启 **「自动低频上传官方余量 (agy usage)」** / `syncOfficialQuota`）：全车 4 人只需 1 人开启，默认关闭，≥30 分钟且有新用量时低频只读采集并上传官方剩余百分比与重置时间，无新用量绝不空转轮询。
3. **周期精确对齐 & 自动反推**：
   - 服务端按 `(carpool_id, bucket_id)` 持久化最新官方快照，自动丢弃 `observed_at` 早于库内记录的离线旧包。
   - 当官方快照新鲜（24 小时内）且包含未过期的 `reset_time` 时，周池窗口自动对齐 `[reset_time - 7d, reset_time]`，5 小时池自动对齐 `[reset_time - 5h, reset_time]`；支持站长按池手动校准周期起算时间，手填未指定重置时间时窗口回退常规 7d/5h 但照常反推实时计算额度。
   - 当官方已消耗 `≥ 5%` 且本周期全车已上报等效美元 `> 0` 时，实时反推 `实时计算额度 = 全车已上报 ÷ 官方已用比例`，与「官方参考额度」并列呈现；`< 5%` 时触发低样本保护并自动回退官方参考额度，避免早期小样本放大失真。

---

## 四、服务端部署（Docker Compose）

```yaml
services:
  agy-quota:
    build: .
    container_name: agy-quota
    restart: unless-stopped
    ports:
      - "127.0.0.1:8096:8096"
    environment:
      - AGY_QUOTA_ADDR=0.0.0.0:8096
      - AGY_QUOTA_DB=/data/agy-quota.db
      - AGY_QUOTA_OWNER_KEY=请替换为高熵随机站长口令
      - AGY_QUOTA_TRUST_PROXY=127.0.0.1,::1,172.16.0.0/12
    volumes:
      - ./data:/data
```

启动并查看首次自动生成的默认车队拼车码：

```bash
docker compose up -d --build
docker compose logs -f agy-quota
```

> 建议通过 Nginx / Caddy / Cloudflare Tunnel 等反向代理提供 HTTPS 访问。服务端默认对 HTML 与静态资源返回 `Cache-Control: no-store, no-cache, must-revalidate` 与严格 CSP（`script-src 'self'`）、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`。

---

## 五、仓库结构与本地开发

```text
agy-quota/
├── cmd/agy-quota/         # Go 单二进制入口（serve / agent / init / sync-official / status / autostart）
├── internal/              # Go 服务端、采集器、日志扫描、官方配额解析、SQLite 存储与单价表
├── web/static/            # 服务端内嵌 Web 看板（零外部 CDN）
├── orca-plugin.json       # Orca 插件清单（指向 plugins/orca/）
├── plugins/orca/          # Orca 右侧栏插件源码与测试（TypeScript）
├── package.json           # Magpie 插件清单（指向 plugins/magpie/）
├── plugins/magpie/        # Magpie 页面插件源码、静态页与测试（Node ESM）
└── scripts/               # 五平台无 CGO 发布构建脚本
```

### 运行全套测试与校验

```bash
# Go 服务端与采集器
go vet ./...
go test -count=1 ./...

# Magpie 插件
node --test plugins/magpie/test/*.test.mjs

# Orca 插件
orca plugin test .
orca plugin validate .
orca plugin check .
orca plugin release-entry . --json
```

### 构建五平台发布二进制

```powershell
# Windows PowerShell
.\scripts\build-release.ps1 -Version 0.6.2
```

---

## License

[MIT](./LICENSE)
