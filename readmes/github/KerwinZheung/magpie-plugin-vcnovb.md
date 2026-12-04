# magpie-plugin-vcnovb

magpie provider 插件，对接 [VC（sub.vcnovb.cn）](https://sub.vcnovb.cn/dashboard)。Sub2API 架构的 OpenAI 兼容网关。

## 功能

- **邮箱密码登录**：站点未开 Turnstile / 腾讯 / 阿里云验证码，可纯 HTTP 换 JWT。部分账号开启 TOTP 时不支持，请改用 API key 方式。
- **自动识别 key**：登录时扫描账号下所有 key 并真探 `/v1/models`，每个分组认领一把能用的；有可用的绝不新建，一个分组内没有才新建带 `group_id` 的 key。不会碰无分组或失效的 key。
- **分组别名**：每个分组一把 key，模型 id 带 `-g<分组id>` 标记，显示名写成 `模型名 · 倍率x（分组名）`；请求时 `loader` 按标记切换到对应分组的 key 并去掉标记。同名模型在不同分组下有不同倍率时会显示分组名以便区分。
- **每日签到**：dashboard 上的每日签到，接口 `GET/POST /api/v1/user/checkin`，用面板 JWT。已接入 magpie `auth.checkin`，开启自动签到后每个北京时间日自动签到。
- **余额显示**：读 `/auth/me` 的余额与并发上限。

## 安装

```bash
magpie plugin add github:KerwinZheung/magpie-plugin-vcnovb
magpie plugin login vcnovb
```

也可在 magpie「插件 → 发现 → 非官方插件 / GitHub」搜索 `vcnovb` / `vcnovb`。

## 签到开关

在 magpie 设置里开启该 provider 的自动签到（`pluginCheckins.vcnovb`）。

## 已知限制

- 若账号开启两步验证（TOTP），账号密码登录不支持，请改用「API key」方式。
- 分组名/倍率来自 `/groups/available`；拿不到分组时退化为单 key 模式。
