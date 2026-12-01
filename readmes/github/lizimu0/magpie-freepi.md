# FreePI Magpie 插件

Agent 的请求由 Magpie 网关交给这个插件，插件直接转发到 `https://api.freepi.ai/v1`。不需要安装或运行 `free-pi-cli`。

登录态保存在 Magpie 自己的 `plugin-auth.json` 里。在供应商 **FreePI** 上点 **浏览器登录**：Magpie 会打开 FreePI 的网页，用 GitHub、Google 或邮箱登录并点 Connect。完成后就可以删掉本机的 `free-pi-cli` 和 `%USERPROFILE%\.free-pi`。

浏览器登录会向 FreePI 提交与官方客户端相同的使用条款（`consent_version` 4）：免费额度由广告支付，对话可能用于训练。

## 安装

直接从 GitHub 安装到 Magpie：

```sh
magpie plugin add github:lizimu0/magpie-freepi
```

或从本地克隆目录安装：

```sh
magpie plugin add ./magpie-freepi
```

如需指定自定义上游地址，可在插件选项传入 `baseUrl`，或设置环境变量 `FREEPI_BASE_URL`（默认 `https://api.freepi.ai`）。

## 在 Agent 里用

Magpie 里的 Agent 选择模型 `freepi/particle`，或其他 `freepi/` 开头的模型。网关地址是 `http://127.0.0.1:3425/v1`，Agent 不用自己填 FreePI 的地址。

同一个账号同时只能有一个请求。

## 行为

- 模型目录来自 `GET /client-version`，拉不到时用三个免费模型兜底，并按字段深度合并保留已有的自定义模型与覆写配置。
- 用户消息会先上报一条 banner 曝光；每 5 轮再上报一条 inline。只上报曝光，不点击广告；Gravity 像素仅在 `trygravity.ai` / `trygravity.com` 域名内跟随 HTTPS 跳转。
- 自动容错与故障转移：
  - `ads_required` 会补一次曝光并在曝光成功后再重试。
  - `concurrent_session`（`409`）会 `POST /session/reset` 后重试。
  - `upgrade_required`（`426`）会强制刷新 `/client-version` 并在版本更新后重试。
  - 短暂的 `429`（`Retry-After <= 2s`）会自动退避重试一次；长退避或额度不足（`402` / `model_requires_credits` 等）会透传 `429` 与 `Retry-After` 交给 Magpie 切换账号。
- 额度卡片读 `GET /me` 的今日积分（或美元额度），在登录失效或额度变化时自动失效缓存。
- 客户端版本默认 `0.6.28`，并会改用 `/client-version` 返回的 `latest`（登录与对话请求同步生效）。
- 仅向已配置的同源与同路径前缀上游发送鉴权令牌，且所有鉴权请求均禁止重定向以防令牌泄露。

## 测试

```sh
npm test
```

## License

[MIT](./LICENSE)
