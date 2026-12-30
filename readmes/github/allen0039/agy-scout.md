# agy-scout

轻量级、多车队、纯 Go 零 CGO 的 **Antigravity (AGY) 家庭/拼车额度监控、风控护栏与 Telegram Bot 告警系统**。

> 致谢：本地只读日志扫描、脱敏规则、匿名设备去重、官方配额快照解析与三端插件基础架构参考并致谢上游开源项目 [`robinkit/agy-quota`](https://github.com/robinkit/agy-quota)（MIT License）。

---

## 核心特性

- **多车队隔离**：严格按 `carpool_id` 隔离成员、用量、定价、额度覆写、规则、官方快照、Telegram 配置与告警流水。
- **纯标准库 + 零 CGO SQLite**：仅依赖 `modernc.org/sqlite v1.64.0`，单二进制内嵌原生 HTML/CSS/JS 控制台。
- **风控与额度护栏 (`internal/guard`)**：
  - `5h` / `7d` / `30d` / `today`（`Asia/Shanghai`）四窗口核算；
  - 有效池容量自动反推校准（官方已用 ≥ 5% 时）与参考上限回退；
  - 成员 × 池 × `5h/7d/30d` 百分比覆写矩阵；
  - 自定义限制规则（`calendar_day` / `rolling`，基准支持 `pool` / `member_quota`），附 Top 3 模型明细；
  - 6 类告警：成员窗口配额、自定义规则、池子低水位、未上报差额、未知模型、新成员上车 & 离线掉量检测；
  - 冷却去重、静音时段与手动静音控制。
- **Telegram Bot (`internal/notify`)**：
  - 多车队共享 `bot_token` 自动去重长轮询（避免 409 Conflict），配置变更热重载；
  - 启动时按作用域自动注册原生 `/` 命令菜单（私聊全量 / 群聊隐藏隐私指令）；
  - 消息卡片内联快捷交互栏（告警/日报不覆盖原文、查询卡片原地刷新与切视图、管理员/个人一键静音、多车队选择器）；
  - 私聊底部常驻快捷键盘栏（`/menu` 唤出、`/menu hide` 收起，群聊绝不下发），支持 `/official` 与 `/mute` 无参点选向导；
  - 支持 `/help`、`/menu`、`/status`、`/me`、`/members`、`/official`、`/digest`、`/mute`、`/bind`、`/unbind`、`/notify` 指令；
  - 每日定时汇总报告（按 `daily_digest:<YYYY-MM-DD>` 去重）。
- **四端采集客户端**：Go Agent、Orca 插件、Magpie 插件、Cindy 插件统一支持极简 3 参数上车（`server_url` + `carpool_code` + `email`）。
- **安全与权限边界**：网页取消 `bind-self` 手动认领入口，仅保留 `owner` 与只读 `viewer` 会话；所有管理接口严格校验 `owner` 权限并防止跨车队越权；CSP / CSRF / no-store / IP 限流全覆盖。

---

## 快速部署（Docker Compose）

```bash
docker compose up -d
```

首次启动日志会打印一次高熵站长口令（`AGY_SCOUT_OWNER_KEY`）与默认车队拼车码（`AGYS-XXXX-XXXX-XXXX`），请妥善保存。

### 环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `AGY_SCOUT_ADDR` | `127.0.0.1:8096`（Docker 内 `0.0.0.0:8096`） | HTTP 监听地址 |
| `AGY_SCOUT_DB` | `./agy-scout.db`（Docker 内 `/data/agy-scout.db`） | SQLite 数据库路径 |
| `AGY_SCOUT_OWNER_KEY` | 自动生成 | 站长口令 |
| `AGY_SCOUT_CODE_SECRET` | 空 | 可选；拼车码静态加密密钥（AES-256-GCM），留空则自动生成并持久化在数据库 |
| `AGY_SCOUT_TRUST_PROXY` | `127.0.0.1,::1` | 可信反向代理 IP / CIDR |
| `AGY_SCOUT_TG_BOT_TOKEN` | 空 | 全局默认 Telegram Bot Token |

---

## 客户端极简 3 参数上车

```bash
# 1. 初始化配置文件（server_url / carpool_code / email）
agy-scout init --server https://gg.example.com --code AGYS-XXXX-XXXX-XXXX --email member@gmail.com

# 2. 启动纯后台只读采集器（默认 0 次调用 agy CLI，零本地端口占用）
agy-scout agent

# 3. 可选：单次手动同步官方剩余比例
agy-scout sync-official

# 4. 查看诊断状态
agy-scout status

# 5. 安装开机自启
agy-scout autostart install
```

也可直接安装本仓库提供的 Orca 插件（`orca-plugin.json`）、Magpie 插件（`package.json`）或 Cindy 插件（`plugins/cindy/plugin/`，Release 产物 `agy-scout-cindy-plugin-<version>.cindy`），填写相同的 3 个参数即可。

> **命名空间说明（v0.1.1）**：`agy-scout` 使用独立的本地存储与凭据命名空间（`~/.agy-scout/`、`agyScout.*` / `agy_scout_*`），不会读写旧版 `agy-quota` 的凭据或缓存；从旧版切换请使用新拼车码与邮箱重新上车。已有成员新增或重绑设备需提供现有设备 Bearer 凭据或管理员签发的一次性 `enroll_token`（`agys_enr_...`）。

---

## Telegram Bot 配置

1. 通过 `@BotFather` 创建 Bot 并获取 Token。
2. 可在服务端环境变量设置 `AGY_SCOUT_TG_BOT_TOKEN`，或在 Web 主控台「通知与告警」中为每个车队单独配置（支持热重载与脱敏显示）。
3. 将 Bot 加入车队群组并填入 `group_chat_id` / `admin_chat_id`，点击「发送测试消息」验证。

---

## 自动化 CI/CD 与发版

- **`.github/workflows/ci.yml`**：全分支 `push` / `pull_request` 执行 `go vet`、`go test -race`、5 平台交叉编译、Orca/Magpie/Cindy 插件单测与 Docker 构建验证。
- **`.github/workflows/release.yml`**：推送到 `main`（提交信息不含 `[skip release]`）或手动触发后自动计算版本（首次 `0.1.1`，后续 patch `+1`），发布 5 平台二进制、插件压缩包（含 `.cindy`）、`SHA256SUMS.txt`、annotated tag 与多架构 GHCR 镜像（`ghcr.io/allen0039/agy-scout`）。

---

## License

MIT License. See [LICENSE](LICENSE).
