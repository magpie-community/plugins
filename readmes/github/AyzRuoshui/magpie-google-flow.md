<p align="center">
  <img src="./plugin/icon.png" width="80" height="80" alt="Google Flow icon" />
</p>

# Google Flow（非官方）Magpie 插件

[简体中文](./README.md) | [English](./README.en.md)

面向 [Magpie](https://usemagpie.ai/) 的 **Google Flow** 非官方社区插件，支持 Nano Banana 图片与 Omni / Veo 视频生成。内置独立的自包含 Docker 协议核心（`core/`），**无需安装或运行 `flow2api`**，导入账号只需导出 Cookie JSON 粘贴进去。

> 免责声明：本项目为非官方社区开源工具，与 Google 无关，亦不提供账号、代理或绕过服务。仅供个人学习研究与自备账号使用，请自行遵守 Google 服务条款及当地法规。

## 支持的模型

| 类型 | 模型 ID | 说明 |
| --- | --- | --- |
| 图片 | `nano-banana-3` | 文生图 / 图生图；1K 原生、2K 原生优先（回退超分）、4K 超分 |
| 图片 | `nano-banana-2.1` | 文生图 / 图生图；1K 原生、2K/4K 超分 |
| 图片 | `nano-banana-2-lite` | 轻量文生图 / 图生图 |
| 视频 | `omni-1.2-flash` | 3–15 秒，16:9 / 9:16，可选最多 3 张参考图 |
| 视频 | `veo-3.1-lite` | 8 秒，16:9 / 9:16；文生视频 / 首帧 / 首尾帧插值 / 参考图 |

插件启动时会从 core 的 `/pool/catalog` 零消耗拉取线上可用模型目录，拉不到时自动回退内置静态目录。

## 为什么需要带一个轻量 Docker Core？

Google Flow 网页端请求需要真实浏览器（Xvfb + 有头 Chromium）求解 reCAPTCHA v3、浏览器级 TLS 指纹（`curl_cffi`）、后台 Cookie 轮换和本地 MP4 缓存。把这些封装在独立容器里可以保持 Magpie 环境干净，避免在宿主进程内现装 Python 依赖导致环境损坏。

## 3 步快速开始

### 第 1 步：启动 core 容器

```bash
git clone https://github.com/AyzRuoshui/magpie-google-flow.git
cd magpie-google-flow
cp .env.example .env
# 编辑 .env，把 FLOW_CORE_TOKEN 改成一个随机密钥（例如运行 openssl rand -hex 32）
docker compose up -d --build
curl http://127.0.0.1:18788/health
```

### 第 2 步：在 Magpie 安装并配置插件

```bash
magpie plugin add ./plugin
# 或推送到 GitHub 后直接安装：
# magpie plugin add github:AyzRuoshui/magpie-google-flow
```

在 Magpie 的插件配置 `options` 中填入（也可通过环境变量 `GOOGLE_FLOW_CORE_BASE` / `GOOGLE_FLOW_CORE_TOKEN` 提供）：

```json
{
  "coreBase": "http://127.0.0.1:18788",
  "coreToken": "<与 .env 中 FLOW_CORE_TOKEN 相同>",
  "maxConcurrency": 2
}
```

> 如果你的 Magpie 也跑在 Docker 容器里，请将 `coreBase` 改为两个容器共享的 Docker 网络地址（例如 `http://magpie-google-flow-core:18788`）或宿主机网桥地址。

### 第 3 步：导出 Google Flow Cookie 并粘贴进去

1. 在浏览器打开 Google Flow（`labs.google/fx/tools/flow` 或 `flow.google.com`）并登录你的 Google 账号。
2. 使用浏览器 Cookie 导出扩展（例如 **Cookie-Editor** → *Export → JSON*），导出包含 `domain`、`httpOnly`、`sameSite`、`expirationDate` / `expires` 的**完整 JSON 数组（`[...]`）**。
   - **不要**复制扁平的 `Cookie: ...` 请求头字符串。
3. 在 Magpie 里进入 **供应商 → Google Flow → 添加账号 → 粘贴 Google Flow Cookie 导入（JSON 数组）**。
4. 粘贴进去即可；**项目 ID** 留空会自动匹配账号已有项目（插件不会新建项目）。
5. core 会自动核验真实邮箱、查询额度并定时轮换保活 Cookie。

> **Chrome DBSC 提示**：新版 Chrome 导出的 Cookie 若包含设备绑定令牌（`__Secure-1PSIDRTS`、`__Secure-3PSIDRTS`、`__Host-GAPSTS`），core 会自动检测并提示告警，因为这类 Cookie 无法在其他设备上长期独立轮换。

## 关于邮箱白名单（默认关闭）

默认不启用邮箱白名单（`FLOW_CORE_ALLOWED_EMAILS` 留空即可），只要请求携带正确的 `FLOW_CORE_TOKEN`，任何核验通过的 Google 账号都能导入。如确有需要限制特定邮箱，可在 `.env` 中填入逗号分隔的邮箱列表。

## 环境变量说明

完整变量及默认值见 [`.env.example`](./.env.example)。其中 `FLOW_PUBLIC_API_KEY` 与 `FLOW_RECAPTCHA_SITEKEY` 是 Google Flow 公开前端参数，默认已内置，若后续 Google 轮换可通过环境变量热覆盖。

## 本地离线测试

```bash
node tests/test_plugin_offline.mjs
python -m unittest tests/test_core_offline.py -v
```

## 致谢与许可证

- 本插件与独立 core 采用 [MIT License](./LICENSE)。
- 部分 Google Flow 协议与浏览器打码模块改编自 [TheSmallHanCat/flow2api](https://github.com/TheSmallHanCat/flow2api)（MIT License），详见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。
