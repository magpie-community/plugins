# magpie-zcode-limited

magpie 网关中间件：**高峰期禁用 ZCode**。勾选开关后，每周一至周五 14:00–18:00（UTC+8，ZCode GLM Coding Plan 的双倍计费高峰时段）内，magpie 不把请求发给 zcode 供应商，其余时间照常可用。

## 为什么需要它

ZCode（Z.ai / BigModel 的 GLM Coding Plan）在工作日高峰时段按双倍费率消耗套餐额度。magpie 的多供应商故障转移本来可以在高峰期把请求交给别的供应商，但它不知道 zcode 此刻"不该用"——这个中间件就是把时段信息告诉它。

## 安装

```sh
magpie plugin add magpie-zcode-limited
```

或在 magpie 应用的 插件 → 添加插件 里填入包名。安装后到 设置 › 插件 › 插件面板（或插件详情页的面板卡片）找到 **ZCode 高峰期禁用**，勾选 **高峰期禁用** 即可。没有勾选时中间件完全不参与路由。

也可以用命令行打开开关：

```sh
magpie plugin options zcode-limited '{"peakEnabled": true}'
```

## 它怎么拦

两个钩子，都只在「开关开启 ∧ 处于高峰时段」时生效：

| 钩子 | 作用 |
| --- | --- |
| `onAccount` | 路由即将尝试的每个订阅账号先经过这里：zcode 账号返回 `{skip: true}`，路由改试下一个账号或网关密钥，不向 zcode 发任何请求，也不会让账号进入故障休息。全部候选都被跳过时，agent 收到 magpie 平常的"没有可用的"提示，而不是高峰期的 429。 |
| `onRequest` | 显式指定 zcode 模型的请求（`zcode/glm-5.2`，含 pi 的裸 `zcode`）不会经过按账号路由，这里直接拒绝：403，错误信息里说明原因、时段和关闭开关的位置。 |

时段判断按 UTC+8 计算（该时区无夏令时，固定偏移永远准确），区间含头不含尾：14:00 进入禁用，18:00 整恢复。

## 提示

- 如果高峰期没有其他供应商能接住某类请求，被跳过就意味着该请求失败——这正是"避免高峰计费"的本意；请确保至少有一个平价供应商可供路由。
- 开关只影响 magpie 网关的路由；在 magpie 之外直接使用 ZCode 不受影响。
- OpenCode 也能加载本包（`mw.middleware.js` 不被 OpenCode 读取），无副作用。

## 开发

```sh
npm test        # node --test，10 个用例：时段边界、星期过滤、开关、两个钩子
```

## 发布（维护者）

首次发布需要一个传统凭据（npm 可信发布要求包已存在才能绑定）：

```sh
npm login
npm publish --otp=<验证码>
```

随后在该包的 **Settings → Trusted publishing** 绑定 GitHub 仓库 `junerver/zcode-limited`
与 workflow `publish.yml`（Environment 留空）。绑定后，打 tag 即由 CI 发布：

```sh
git tag v0.1.1 && git push origin v0.1.1
```

CI 用 OIDC 换取短期凭据，`npm publish --provenance` 自动附带 provenance 与构建来源。

## License

MIT
