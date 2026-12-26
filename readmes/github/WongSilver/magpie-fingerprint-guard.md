# Magpie Fingerprint Guard（指纹哨兵）

简体中文 · [English](README.en.md) · [Magpie](https://github.com/yetone/magpie) · [Magpie Fingerprint](https://github.com/KaranocaVe/magpie-fingerprint)

一个零第三方依赖的 [Magpie](https://github.com/yetone/magpie) 侧栏页面插件：直接调用已安装的社区「模型指纹」插件（`@magpie-community/page-fingerprint`），为多账号订阅池提供 **定时巡检、二次确认、异常推送、自动熔断** 全闭环防护。

## 界面预览

![总览与账号监控](https://raw.githubusercontent.com/WongSilver/magpie-fingerprint-guard/main/docs/preview-overview.png)

![异常推送与分组配置](https://raw.githubusercontent.com/WongSilver/magpie-fingerprint-guard/main/docs/preview-notify.png)

---

## 为什么做这个插件（解耦复用原则）

- **不内嵌、不复制模型指纹代码与参考库**：本插件仅在运行期通过本地 HTTP API（默认 `http://127.0.0.1:3488`）调用已安装的 `@magpie-community/page-fingerprint` 服务。
- **自动跟随最新模型**：当官方/社区模型指纹插件发布新版本、更新参考库或新增新模型时，照常更新原插件即可，本插件动态读取模型列表并自动适配，零维护成本。
- **未装指纹插件也有防呆保护**：如未安装或停用模型指纹插件，不会影响 Magpie 运行，也不会触发误熔断，界面会给出明确安装引导并温和跳过巡检。

---

## 核心功能

1. **定时自动巡检 + 零额度速度/模型突变预检**
   - 支持按周期（如每 1h / 2h / 4h / 6h）、仅工作日、指定工作时段自动巡检启用中的订阅账号；
   - **零额度旁路速度预检**：每 20 分钟免费扫描近期流式吐字速度（`tok/s`）与后端响应模型，一旦相对 24h 基线/同池账号飙升（如 `+25%`）或出现响应模型漂移，**立刻提前触发指纹精测**；
   - 自动滚动清理旧的正常指纹记录（默认上限 120 条），防止触碰模型指纹插件 200 条历史硬上限。
2. **二次确认防误杀 + 代理/IP 并发风控预警**
   - 预测模型与预期不符且置信度达到阈值（默认 `>= 70%`，可调）时，标记为疑似降智；
   - 默认间隔 **3 分钟** 自动针对该账号定向复测一次：复测正常则自动解除预警，连续两次确认降智才定性告警与熔断；
   - **代理/IP 并发风控预警**：当同一供应商下 ≥ 2 个账号在 60 分钟内并发降智时，自动标红提醒疑似共用代理出口/IP 触发风控。
3. **7 大极简推送渠道 + 每日巡检简报**
   - 原生零依赖支持 **钉钉（含加签与 @人）**、**企业微信**、**飞书（加签卡片）**、**Telegram**、**Discord**、**Bark（iOS）**、**通用 Webhook（HMAC 签名）**；
   - 支持一键 **「测试并保存」**，告警消息浓缩为 4 行直白卡片；
   - 可选 **每日巡检简报**（每天定时推 1 条近 24h 检测/熔断汇总与最低剩余额度），账号卡片同时展示 7 天剩余额度与近期实时吐字速度。
4. **自动熔断、保底保护与冷却自动复测**
   - 二次确认降智后自动调用本机 Magpie 原生接口（`POST /api/login/off`）暂停该账号（停用直到手动恢复，或 `1h / 24h / 72h / 168h` 自动恢复）；
   - 内置 **保底保护（默认至少保留 1 个可用账号）**：仅剩最后 1 个可用号时只发紧急告警不关停，防全员断流；
   - **熔断账号冷却自动复测**：对已熔断账号按低频（默认每 12 小时）自动复测指纹，恢复真模型后发群通知（或可选自动重新启用回池）。

---

## 安装

### 1. 前置条件
- 支持 `page.service` 的 Magpie 版本与 Bun 1.4.2+；
- 已安装并启用社区「模型指纹」插件：
  ```sh
  magpie plugin add @magpie-community/page-fingerprint
  ```

### 2. 安装「指纹哨兵」

直接从 GitHub 安装：

```sh
magpie plugin add github:WongSilver/magpie-fingerprint-guard
```

或克隆到本地目录安装：

```sh
git clone https://github.com/WongSilver/magpie-fingerprint-guard.git
magpie plugin add ./magpie-fingerprint-guard
```

安装完成后，在 Magpie 左侧插件栏点击 **「指纹哨兵」** 即可进入可视化界面配置监控模型、策略与群机器人通知。

---

## 运行机制与隐私安全

- **仅监听本机回环**：插件服务仅绑定 `127.0.0.1:3489`（可通过插件选项 `port` 自定义），在 `magpie web` 远程模式下通过 Magpie 内置反代安全访问，无需额外开放公网端口。
- **动态鉴权与密钥脱敏**：每次启动生成随机 Bearer Token 保护本地 API；配置文件与状态持久化在 `~/.config/magpie/fingerprint-guard/`（权限 `0600`），前端页面对已保存的 Webhook / Secret 自动脱敏显示。
- **环境变量支持**：
  - `MAGPIE_GUARD_PORT`：自定义服务端口（默认 `3489`）
  - `MAGPIE_FINGERPRINT_PORT` / `MAGPIE_FINGERPRINT_URL`：自定义模型指纹插件地址（默认自动读取配置或 `http://127.0.0.1:3488`）
  - `MAGPIE_GUARD_DATA_DIR`：自定义数据目录
  - `MAGPIE_GUARD_TZ`：通知消息显示时区（默认 `Asia/Shanghai`）

---

## 本地开发与测试

零外部 npm 依赖，使用 Bun 直接运行测试或启动调试服务：

```sh
bun test
bun src/cli.js
```

## 开源协议

基于 [MIT License](LICENSE) 开源。
