# magpie-plugin-apikeycasa

magpie 的 provider 插件，对接 [APIKey.Casa（福利站，apikey.casa）](https://apikey.casa/keys)。这是一个 Sub2API 架构的 OpenAI 兼容网关。

## 功能

- **邮箱密码登录**：用站点账号密码直接换面板 JWT。该站未开启 Turnstile / 腾讯验证码 / 阿里云验证码 / TOTP，可纯 HTTP 登录。
- **复用 / 创建 key**：登录后扫描账号下**所有** key，逐个真探 `/v1/models`，第一个能用的就直接复用——**有可用的绝不新建、不重建**。
  - 一把都找不到时才新建一把固定名 `magpie-apikeycasa` 的 key，并自动挂到第一个可用分组。
  - 名字不带邮箱前缀，不会创建出 `magpie-zarent` 这类带个人信息的 key。
  - 状态 active 但分组已删除的 key（调用返回 `403 GROUP_DELETED`）会被真探排除，不会误用。
- **同步模型列表**：登录后用这把 key 拉网关 `/v1/models`，把模型清单交给 magpie。
- **余额显示**：从 `/auth/me` 读取余额和并发上限。
- **每日签到**：签到入口是 `/redeem` 页面，接口 `GET/POST /api/v1/redeem/checkin`，按北京时间每天一次，奖励计入余额。已接入 magpie 的 `auth.checkin` 钩子，开启自动签到后每个北京时间日自动签到一次。

## 安装

非官方 GitHub 插件，直接安装：

```bash
magpie plugin add github:KerwinZheung/magpie-plugin-apikeycasa
```

然后在 magpie 中登录该 provider：

```bash
magpie plugin login apikeycasa
```

按提示输入邮箱（明文）和密码即可。

也可以在 magpie 的「插件 → 发现 → 非官方插件 / GitHub」里搜索 `apikeycasa` 或 `APIKey.Casa` 找到后安装。

## 验证

```bash
magpie provider test apikeycasa
```

## 工作原理

- 面板 API：`https://apikey.casa/api/v1`
  - `POST /auth/login` → `{ access_token, refresh_token, user }`
  - `GET /auth/me` → 用户信息 / 余额
  - `GET /keys?page=1&page_size=200` → key 列表（分页接口）
  - `POST /keys` body `{ name, group_id }` → 新建 key
  - `GET /groups/available` → 可用分组
  - `GET /redeem/checkin` → `{ checked_in, reward }` 签到状态
  - `POST /redeem/checkin` → 执行签到，返回 `{ checked_in, reward }`
- 网关 API：`https://apikey.casa/v1`
  - `GET /v1/models`（Bearer key）→ 模型列表

## 已知限制

- 站点未启用 model-plaza，公开接口拿不到模型清单；兜底使用一组常见模型 ID，登录后会被 `/v1/models` 真实结果覆盖。
- 若面板里残留「分组已删除」的 key（status 仍为 active，但调用返回 `403 GROUP_DELETED`），插件会真探后跳过，不会误用。
- 若账号开启两步验证（2FA），本插件的账号密码登录暂不支持，请改用「API key」方式登录。

## License

MIT
