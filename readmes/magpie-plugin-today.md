# magpie-plugin-today · Today AI（国内站 + 国际站）

将 **Today AI 国内站**（[todayai.cn](https://todayai.cn)）与 **Today AI 国际站**（[today.ai](https://today.ai)）同时接入 [magpie](https://usemagpie.ai) 与 [OpenCode](https://opencode.ai)（兼容 OpenCode 1.x 与 2.x）。

一包双端，两个站点拥有完全独立的 provider ID、鉴权域名、会话隔离与档位状态：

| Provider ID | 站点 | API / Auth 域名 | 登录方式 |
| --- | --- | --- | --- |
| `today` | Today AI 国内站（`todayai.cn`） | `api.todayai.cn` / `auth.todayai.cn` | **浏览器一键登录**、手机号短信验证码、粘贴 Cookie / Bearer |
| `today-global` | Today AI 国际站（`today.ai`） | `api.today.ai` / `auth.today.ai` | **浏览器一键登录**（支持 Google / Apple / 邮箱）、邮箱验证码（Email OTP）、粘贴 Cookie / Bearer |

## 与现有方案的区别

相比社区汇总包 `magpie-providers-hub` 里的 `hub-today` / `hub-today-intl`（仅支持粘贴 Cookie、共享主会话、国际站未实现邮箱验证码、不支持图片附件），本独立插件提供：

- **双端浏览器一键登录**：调用本机 Chrome / Edge 独立临时窗口完成官方登录，通过 CDP `Storage.getCookies` 自动提取 HttpOnly 会话 Cookie（国际站可直接点 Google / Apple 登录，无需手抠 Cookie），完成后自动关闭窗口并清理临时目录（可用 `TODAY_BROWSER` 指定浏览器路径）；
- **双端原生验证码登录**：国内站支持手机号短信验证码（`code` 字段）；国际站支持邮箱验证码（`email-otp`，`otp` 字段），同时两端均支持 Cookie 自动续期与 Bearer；
- **按会话任务隔离（默认开启）**：每个 magpie session 映射独立的 Today task conversation，避免污染主会话（可用 `isolation: "main"` 关闭）；
- **图片附件上传**：自动上传 `image_url`（data URL / http(s)）至 `/v1/files` 并写入 canonical `uploadedFile`；
- **实时模型目录与可靠切档（v2 + v1 双协议兼容）**：优先从 `/v1/model-services/catalog` 与 `/v1/model-services/selection` 拉取账号全部官方及自定义模型（自动兼容国际站 `today.ai` v2 目录，不可用时无缝回退 `/v1/pricing/status`）；按账号持锁串行完成「切档 `PUT` → 发消息 `POST`」，消除同账号并发请求不同模型时的串模竞态，且服务端拒绝切档时直接报错，不静默回退到错误模型；
- **双端合规导出**：按 `magpie-community/plugins` 规范拆分 `opencode.mjs`（OpenCode 1.x / magpie）与 `opencode2.mjs`（OpenCode 2.x）。

> 注意：本插件为非官方适配。若同时启用了 `magpie-providers-hub` 的 `hub-today` / `hub-today-intl`，两端共用同一 Today 账号套餐额度池。

## 安全与隐私说明

- **不碰系统钥匙串，不读已有浏览器配置**：浏览器一键登录始终通过全新临时目录（`--user-data-dir`）启动独立的 Chrome / Edge 窗口，绝不读取你日常浏览器的 Cookie 数据库或 OS Keychain；登录完成或取消后立即关闭窗口并删除临时目录。
- **严格域白名单与本机回环**：CDP 调试端口仅绑定 `127.0.0.1` 随机端口，Cookie 提取严格校验目标站点域白名单（拒绝 `nottoday.ai` 等伪造后缀），仅提取官方会话 Cookie。
- **不隐藏对话历史**：绝不调用 `message-deletions` 抹除用户的消息记录；默认通过独立的 Today 任务会话实现隔离，所有记录在账号内清晰可查。
- **零第三方请求**：除 Today 官方域名（`todayai.cn` / `api.todayai.cn` / `auth.todayai.cn` 与 `today.ai` / `api.today.ai` / `auth.today.ai`）外，不向任何第三方发送数据。

## 安装

从 npm 安装（推荐）：

```sh
magpie plugin add magpie-plugin-today
```

从 GitHub 或本地目录安装：

```sh
magpie plugin add github:HQ-YYK/magpie-plugin-today
# 或本地路径
magpie plugin add /path/to/magpie-plugin-today
```

## 登录

```sh
# 国内站（todayai.cn）
magpie plugin login today

# 国际站（today.ai）
magpie plugin login today-global
```

## 插件选项

```sh
magpie plugin options today '{"isolation":"task","attachments":true,"contextWindow":200000}'
magpie plugin options today-global '{"isolation":"task","attachments":true,"contextWindow":200000}'
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `isolation` | `"task"` | `"task"` 为每 session 独立任务会话；`"main"` 共用账号主会话 |
| `attachments` | `true` | 是否上传 `image_url` 附件并声明图片输入能力 |
| `contextWindow` | `200000` | 声明给 agent 的上下文窗口（Today 单条消息硬限 1 MiB） |

## 开发与测试

```sh
npm test       # 离线单元 + 契约 + 双端端到端测试
npm run probe  # 对 todayai.cn 与 today.ai 真 API 探测端点与验证码字段语义（无需账号）
```

环境变量覆盖（调试/代理）：
- 国内站：`TODAY_CN_API_BASE`、`TODAY_CN_WEB_BASE`、`TODAY_CN_AUTH_BASE`（兼容旧名 `TODAY_*`）
- 国际站：`TODAY_GLOBAL_API_BASE`、`TODAY_GLOBAL_WEB_BASE`、`TODAY_GLOBAL_AUTH_BASE`

## 致谢

本项目的协议梳理、双端组织与社区规范参考并致敬以下开源项目：

- [Souitou-iop/magpie-plugin-today-auth](https://github.com/Souitou-iop/magpie-plugin-today-auth)：Today AI（`todayai.cn`）canonical 消息协议、设备注册、任务会话隔离、图片附件上传、额度窗口映射与手机号验证码登录实现。
- [magpie-community/plugins · workbuddy](https://github.com/magpie-community/plugins/tree/main/packages/workbuddy)：Magpie 社区一包双端（国内站 + 国际站）插件架构、OpenCode 1.x / 2.x 兼容入口及社区合规实践。

## 许可

MIT
