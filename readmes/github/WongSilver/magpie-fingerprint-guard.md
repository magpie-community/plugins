# Magpie Fingerprint Guard（指纹哨兵）

简体中文 · [English](README.en.md) · [Magpie](https://github.com/yetone/magpie) · [lm-detector / Dubias](https://github.com/Ikaleio/dubias)

一个 **独立开箱即用、零外部插件依赖** 的 [Magpie](https://github.com/yetone/magpie) 侧栏页面插件：内置上游 MIT 开源的 [`lmfpd-sdk`](https://github.com/Ikaleio/dubias)（v0.4.0）指纹识别引擎与云端模型指纹库自动热更，为多账号订阅池提供 **定时巡检、速度突变预检、二次确认、7 渠道异常推送、自动熔断与冷却自动复测** 全闭环防护。

## 界面预览

![总览与账号监控](https://raw.githubusercontent.com/WongSilver/magpie-fingerprint-guard/main/docs/preview-overview.png)

![异常推送与分组配置](https://raw.githubusercontent.com/WongSilver/magpie-fingerprint-guard/main/docs/preview-notify.png)

---

## 独立架构 & 云端自动跟进新模型

- **单插件开箱即用**：无需再额外安装其他模型指纹插件，在 Magpie 插件市场只安装「指纹哨兵」一个插件即可直接使用；无 200 条历史上限与手动检测冲突。
- **新模型发布自动热更（免更新插件）**：内置 `lmfpd-sdk v0.4.0` 默认每 **24 小时**自动检查上游 [`Ikaleio/dubias`](https://github.com/Ikaleio/dubias) 公开云端指纹库（主源 `https://lm.ikale.io/data/`，自动回退国内镜像 `https://cdn.jsdmirror.com/npm/lmfpd-data@latest/`），发现新模型上线后原子下载并校验 SHA-256 立即生效，也可在界面一键手动检查更新。
- **精准单样本重试**：通过 Magpie 原生请求头（`X-Magpie-Account` / `X-Magpie-Session`）直连本机网关定向探测订阅账号；遇到代理瞬时 `502 EOF` 或上游过载时，仅外科手术式补采失败的那 1 条样本，省额度、成功率更高。

---

## 核心功能

1. **定时自动巡检 + 零额度速度/模型突变预检**
   - 支持按周期（如每 1h / 2h / 4h / 6h）、仅工作日、指定工作时段自动巡检启用中的订阅账号；
   - **零额度旁路速度预检**：每 20 分钟免费扫描近期流式吐字速度（`tok/s`）与后端响应模型，一旦相对 24h 基线/同池账号飙升（如 `+25%`）或出现响应模型漂移，**立刻提前触发指纹精测**。
2. **二次确认防误杀 + 代理/IP 并发风控预警**
   - 预测模型与预期不符且置信度达到阈值（默认 `>= 85%`，可调）时，标记为疑似降智；
   - 默认间隔 **3 分钟** 自动针对该账号定向复测一次（重启自动续跑不丢队）：复测正常则自动解除预警，连续两次确认降智才定性告警与熔断；
   - **代理/IP 并发风控预警**：当同一供应商下 ≥ 2 个账号在 60 分钟内并发降智时，自动标红提醒疑似共用代理出口/IP 触发风控。
3. **7 大极简推送渠道 + 每日巡检简报**
   - 原生零依赖支持 **钉钉（含加签与 @人）**、**企业微信**、**飞书（加签卡片）**、**Telegram**、**Discord**、**Bark（iOS）**、**通用 Webhook（HMAC 签名）**；
   - 支持一键 **「测试并保存」**，告警消息浓缩为 4 行直白卡片；
   - 可选 **每日巡检简报**（每天定时推 1 条近 24h 检测/熔断汇总与最低剩余额度），账号卡片同时展示 7 天剩余额度与近期实时吐字速度。
4. **自动熔断、保底保护与冷却自动复测**
   - 二次确认降智后自动调用本机 Magpie 原生接口（`POST /api/login/off`）暂停该账号（停用直到手动恢复，或 `1h / 24h / 72h / 168h` 自动恢复）；
   - 内置 **保底保护（默认至少保留 1 个可用账号）**：仅剩最后 1 个可用号时只发紧急告警不关停，防全员断流；
   - **熔断账号冷却自动复测**：对已熔断账号按低频（默认每 12 小时）自动复测指纹，恢复真模型后发群通知（或可选自动重新启用回池）。
5. **独立「单次校验」标签页（纯只读探针 + 历史对比）**
   - 独立标签页支持任选 Magpie 中任意模型（及可选指定订阅账号）即时执行 1 次指纹校验，展示 **Top-3 候选概率条** 与 **3 条样本耗时详情**，自动记住上次选择并持久化保留最近 **10 条**记录支持一键切换对比，全程**不改动账号启停、不排二次确认、不推送群消息**。
6. **兼容非订阅 API 通道、供应商快捷入口与中英双语界面**
   - 总览页同时展示多账号订阅池与外部 API / 转发站监控状态，巡检日志支持按账号与异常类型组合筛选；
   - 支持在 Magpie **供应商菜单**一键跳转到「单次校验」并预选该供应商模型；内置 **简体中文 / English** 自动跟随与右上角一键切换。

---

## 安装

环境要求：支持 `page.service` 的 Magpie 版本与 Bun 1.4.4+，**无需安装任何前置插件**。

在 Magpie 左侧 **扩展 → 插件 → 发现** 中直接搜索 **「指纹哨兵」** 一键安装，或命令行安装：

```sh
magpie plugin add github:WongSilver/magpie-fingerprint-guard
```

或克隆到本地目录安装：

```sh
git clone https://github.com/WongSilver/magpie-fingerprint-guard.git
magpie plugin add ./magpie-fingerprint-guard
```

安装完成后，在 Magpie 左侧插件栏点击 **「指纹哨兵」** 即可自动同步云端指纹库并配置监控模型、熔断策略与群机器人通知。

---

## 运行机制与隐私安全

- **仅监听本机回环**：插件服务仅绑定 `127.0.0.1:3489`（可通过插件选项 `port` 自定义），在 `magpie web` 远程模式下通过 Magpie 内置反代安全访问，无需额外开放公网端口。
- **本地鉴权与密钥脱敏**：使用持久化本地 256-bit Bearer Token（`~/.config/magpie/fingerprint-guard/.auth-token`，权限 `0600`）保护本地 API，插件宿主重启无需刷新重登；配置文件、状态与指纹库缓存均以 `0600` 权限落盘，前端页面对已保存的 Webhook / Secret 自动脱敏显示。
- **环境变量支持**：
  - `MAGPIE_GUARD_PORT`：自定义服务端口（默认 `3489`）
  - `MAGPIE_GUARD_GATEWAY`：自定义 Magpie 本地网关地址（默认自动读取 `MAGPIE_ADDR` 或 `~/.config/magpie/gateway.json`）
  - `MAGPIE_GUARD_API_KEY`：可选 Magpie 网关 Key（本机免密时留空）
  - `MAGPIE_GUARD_BANK_SOURCE`：自定义云端镜像 URL 或本地离线指纹库目录
  - `MAGPIE_GUARD_DATA_DIR`：自定义数据目录
  - `MAGPIE_GUARD_TZ`：通知消息显示时区（默认 `Asia/Shanghai`）

---

## 本地开发与测试

零外部 npm 运行时依赖，使用 Bun 直接运行测试或启动调试服务：

```sh
bun test
bun src/cli.js
bun run update:sdk --check   # 检查上游 lmfpd-sdk 是否有新版（去掉 --check 一键同步）
```

## 致谢与开源协议

- 指纹检测核心算法与云端参考库来自 [Ikaleio/dubias](https://github.com/Ikaleio/dubias)（`lmfpd-sdk`，MIT License），详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 本项目基于 [MIT License](LICENSE) 开源。
