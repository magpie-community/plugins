# magpie-plugin-nyro

magpie provider 插件，对接 [NyroAPI（sapi.nyro.lol）](https://sapi.nyro.lol/keys)。Sub2API 架构的 OpenAI 兼容网关。

## 功能

- **邮箱密码登录**：站点验证码全部关闭，可纯 HTTP 换 JWT。
- **只用已有 key，绝不新建**：登录时拉取账号下所有 key，逐个真探 `/v1/models`，把能用的 key 全部复用。**不会创建任何 key**；账号下没有可用 key 时会提示你先去面板建一个。
- **key 名称作别名**：模型名显示成 `Nyro-<key名称>-<实际模型>`，例如 `Nyro-主力-gpt-4o`、`Nyro-公益-gpt-5.6`。同名模型在不同 key 下各自独立展示，靠别名区分。
- **按 key 路由**：模型 id 内部带 `-k<keyId>` 标记，请求时 `loader` 自动剥离标记成真实模型名，并切换到对应 key。
- **每日签到**：签到页 `/custom/sub2api-ext-checkin`，实际接口 `GET/POST /checkin/api/checkin`，用面板 JWT。已接入 magpie `auth.checkin`，开启自动签到后每个北京时间日自动签到。遇到 Cloudflare 验证时会报告为需要人工处理，并指向官网验证页；不会伪装真人或自动重放验证请求。
- **余额显示**：读 `/auth/me` 的余额与并发上限。

## 上下文窗口

默认 200K。优先级：Magpie 单模型 > Magpie 整站 > 插件 contexts[真实模型名] > contextWindow > 200000。

在模型设置里直接修改，或执行（将 MODEL_ID 换成列表中的完整显示 ID）：

```powershell
magpie model context "nyro/*" 300k
magpie model context "nyro/MODEL_ID" 1m
magpie model spec "nyro/MODEL_ID"
```

宿主未传窗口设置时，插件在构建模型列表时从 XDG_CONFIG_HOME（默认 ~/.config）下的 magpie/providers.json 只读提取本站 contexts。整站修改若仍显示旧值，请重新加载插件或重启 Magpie。设置不改变上游实际接受的最大长度。

## 安装

```bash
magpie plugin add github:KerwinZheung/magpie-plugin-nyro
magpie plugin login nyro
```

也可在 magpie「插件 → 发现 → 非官方插件 / GitHub」搜索 `nyro` / `NyroAPI`。

## 签到开关

在 magpie 设置里开启该 provider 的自动签到（`pluginCheckins.nyro`）。

## 已知限制

- 若账号开启两步验证（2FA），账号密码登录不支持，请改用「API key」方式。
- 账号下必须至少有一个可用 key，否则无法登录（插件不代建）。
