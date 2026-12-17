# magpie-muse

在 [Magpie](https://usemagpie.ai/docs/plugins) 里连接**本机已运行的 [muse2api](https://github.com/czg86389-hub/muse2api)**，把 Muse 网页版能力变成 Magpie 的一个供应商：

| 模型 | 能力 |
|---|---|
| `muse2api/muse-spark` | 文本/代码对话，流式透传，支持带图提问 |
| `muse2api/muse-image` / `muse-image-2.0` | 文生图、参考图编辑（提示词里写 `16:9` 等比例；带图则作为参考图） |
| `muse2api/muse-video` / `muse-video-2.0` | 文生视频/图生视频（提示词里写 `10秒 16:9`；时长 4–30 秒） |

> **非官方插件，个人本地自用。** 本插件与 Meta、Muse、Magpie 均无关联。muse2api 通过网页登录态调用 Muse，可能违反 Muse 的服务条款，**账号有被限制或封禁的风险，后果自担**。请用小号试，不要用主号。

## v0.1 做什么、不做什么

- ✅ 连接已有本地 muse2api：登录时填地址 + API key，保存前先探活验证（地址不对、key 不对、服务没启动都会明确报错，不会存一个假登录）。
- ✅ 模型列表从 muse2api 的 `/v1/models` 实时读取；对话流式透传；生图/生视频把最后一条用户消息翻译成 muse2api 的任务接口，流式时有心跳保活，完成后回 markdown 媒体链接；Magpie 自己的 `/v1/images/*`、`/v1/videos*` 请求原样透传。
- ✅ 服务离线时明确报错（502 + 启动指引），不假装成功、不无限等待。
- ❌ **不自动下载/启动 muse2api（sidecar）**：muse2api 需要 Python + Chromium + 导号扩展，跨平台可靠自启做不到一晚交付，硬做就是半成品。列入后续计划（见下）。
- ❌ 不碰 Muse Cookie：Cookie 只留在 muse2api 自己的 `data/` 目录；本插件只保存 muse2api 的 API key，由 Magpie 存进本机 `plugin-auth.json`（0600）。
- ❌ 只允许连接 `127.0.0.1` / `localhost`：muse2api 的 API key 同时是管理密钥，本插件拒绝把 key 发给任何远程地址。

## 安装

前提：本机已装 Magpie，且 muse2api 已在本机跑起来并导入了账号（见下一节）。

```bash
magpie plugin add github:Muse-vpn/magpie-muse
magpie plugin login muse2api        # 填地址（留空默认 http://127.0.0.1:18610/v1）和 MUSE2API_KEY
magpie plugin                       # 应看到 muse2api 已登录、5 个模型
magpie provider test muse2api muse-spark
```

也可以在 Magpie 应用里：Plugins → Add a plugin → 填 `github:Muse-vpn/magpie-muse`，然后在供应商行登录。

干净克隆后本地安装：

```bash
git clone https://github.com/Muse-vpn/magpie-muse.git
magpie plugin add ./magpie-muse
```

## 前提：本机 muse2api（安全姿势）

按 muse2api 官方 README 部署，但**务必只绑本机**（上游默认 `0.0.0.0`，Docker Compose 默认把端口发布到所有网卡；它的 API key = 管理 key，暴露出去等于交出账号池）：

```bash
git clone https://github.com/czg86389-hub/muse2api.git
cd muse2api
cp .env.example .env
# 编辑 .env：设一个强随机 MUSE2API_KEY，并加一行 MUSE2API_HOST=127.0.0.1
# Docker 方式还要把 docker-compose.yml 的端口改成 "127.0.0.1:18610:18610"
docker compose up -d
```

然后打开 `http://127.0.0.1:18610/admin`（不要用带 `?key=` 的地址打开，会进日志和浏览器历史），用其 Chrome 扩展把**小号**的登录态导入。扩展权限很宽（能读 muse.ai 的 httpOnly Cookie），服务地址只填你自己的 `http://127.0.0.1:18610`。

审计时确认的其它注意点（基于 muse2api v1.6.17 / commit `3db24a1`）：

- 账号 Cookie 与代理密码明文存在 `data/accounts.json`（未见 0600 权限设置）：保护好 `data/` 目录和备份，不要同步到网盘/仓库。
- `/v1/media/*` 免鉴权：生成的图片/视频谁拿到链接谁能看，链接别外发；只绑本机时风险可控。
- 管理台有「一键在线升级」（拉 GitHub 代码并重启）和仓库推送功能（会把 GitHub token 存进 `.env`）：建议设 `MUSE2API_MANAGED_DEPLOYMENT=1` 禁用在线升级，手动看 diff 再更新；不要在管理台填 GitHub token。
- `usage` 恒为 0（网页不返回 token 数）；本插件的额度卡只显示账号池数量，不编造用量。

## 已知限制

- **不支持结构化工具调用**：muse2api 明确不支持 function calling，模型已声明 `tool_call: false`。适合对话、生图、生视频，不适合让 Coding Agent 在它上面跑工具闭环。
- 上下文/输出上限是占位值（网页未公布），`usage` 为 0，Magpie 的用量统计对它不准。
- 生图/生视频走聊天模型时，提示词只取最后一条用户消息；多轮上下文不参与生成。视频轮询上限 11 分钟。
- 并发默认 2（与 muse2api 账号池匹配）；单账号时实际串行。
- muse.ai 网页改版会让 muse2api 失效，需要跟随上游更新；本插件只做协议翻译，不修网页自动化。

## 后续计划

- sidecar 模式：插件自动下载固定版本 muse2api、校验哈希、本机自启并管理生命周期（参考 magpie-gemini-web 的做法）。需要先解决 Python/Chromium 依赖与导号流程的跨平台问题，再排期。
- 额度卡接入 muse2api 的周额度查询（该接口约 8 秒且占生成锁，需节流缓存）。

## 开发与测试（不用真实账号）

```bash
npm test                    # 单元测试：mock 上游，覆盖登录探活、模型列表、流式对话、生图/生视频翻译、离线报错
npm run mock                # 起 mock muse2api（127.0.0.1:18699，key: mock-key）
npm run check-secrets       # 推送前密钥扫描
```

用 mock 跑 Magpie 沙箱 provider test：

```bash
MOCK_PORT=18699 npm run mock &
sb=$(mktemp -d)
env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie plugin add .
env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie plugin login muse2api
# 地址填 http://127.0.0.1:18699/v1，key 填 mock-key
env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie provider test muse2api muse-spark
```

## 许可与致谢

本插件 MIT 许可（见 LICENSE）。它不包含 muse2api 的代码，只通过其公开的 OpenAI 兼容接口通信；muse2api 本身为 MIT 许可（Copyright (c) 2026 MUSE2API Authors），见 NOTICE。插件结构参考了 Magpie 官方插件文档与 magpie-gemini-web 的「连接已有后端」登录方式。

## 与 magpie-muse-web 共存

[magpie-muse-web](https://github.com/JohnWangggg/magpie-muse-web)（provider `muse-web`）自带浏览器引擎、浏览器登录、prompt 工具调用，但只有文本模型 `muse-spark`，不支持生图/生视频。本插件 provider 为 `muse2api`，两者可同时安装：对话与工具调用用 `muse-web/muse-spark`，生图/生视频用 `muse2api/muse-image`、`muse2api/muse-video`。
