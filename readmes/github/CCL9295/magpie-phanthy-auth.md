# magpie-phanthy-auth

> 仓库：<https://github.com/CCL9295/magpie-phanthy-auth>（GitHub topic `magpie-plugin`，Magpie 插件发现页的「非官方插件 · GitHub」会收录）
>
> ## ⚠️ 高风险警告：不建议使用
>
> - **封号风险极高**：Phanthy 对非官方客户端 / 异常调用有风控。**作者的账号已经全部被封完**（测试 OpenAI 兼容网关调用时收到 `403 disabled_account`：「当前账户已被封禁，请加微信群联系客服处理」）。
> - **伪装效果未经测试验证**：作者在测通之前账号就已被封，**无法验证客户端伪装是否有效**。本插件对桌面端 / `phanthy-code-launcher` 请求头的模拟只是按公开客户端实现推测，不保证能绕过风控。
> - **不建议使用**，尤其不要用你在意的主账号、付费账号或唯一账号来试。因使用本插件导致的封号、积分/套餐损失，作者不承担任何责任。

范式 PhanthyWork（Phanthy，`code.phanthy.com`）的 magpie / OpenCode 供应商插件：
把 PhanthyWork 的套餐额度与积分钱包变成 magpie 网关上的一组模型（`phanthy/<model>`）。
**仅供研究与非官方协议互通参考。**

## 登录方式

1. **浏览器 OAuth 登录**：PKCE + 本地回环回调，授权完成自动回到 Magpie。
2. **桌面端登录态（只读）**：直接读取本机 PhanthyWork 桌面端内核的
   `~/.phanthy-code/.credentials.json`，每次请求前重读拿最新 token，**不写入、不花它的
   refresh token**。桌面端登录态过期时需先打开一次 PhanthyWork 客户端续期。
3. **粘贴凭证 JSON**：适用于已有 `pcl` 登录（`~/.phanthy-code-launcher/credentials.json`）的机器。

## 已实现的钩子

- `config`：声明 `phanthy` provider 与 22 个静态兜底模型（2026-12-29 实测自 `/api/phanthy_code/models`）。
- `auth.methods`：上面三种登录方式。
- `auth.refresh`：浏览器登录账号按 `refresh_token` 续期（并发合并；桌面端只读账号不续期）。
- `auth.loader`：把 OpenAI 兼容请求转到 `https://code.phanthy.com/v1`，带官方 pcl 同款客户端头、
  `x-phanthy-cli-device` 设备头与 `Authorization: Bearer`；遇到 `403 disabled_account` 会记录封禁状态并
  在冷却期内直接返回带说明的错误，避免继续请求上游。
- `auth.usage`：`/api/oauth/usage` 的当月套餐额度 + `/api/work/rewards` 的积分钱包（总额、来源明细）。
- `auth.checkin`：**只读**。Phanthy 的每日 300 积分由桌面端打开时自动发放（需要桌面安装身份的签名，插件无法代签），插件只从奖励记录里读今天是否已领取。
- `provider.models`：按账号实时拉取 `/api/phanthy_code/models`，失败时回退静态表。
- `chat.headers`：补 `x-phanthy-client`。

## 安装 / 使用

```powershell
magpie plugin add --yes <本目录>
magpie plugin login phanthy        # 默认浏览器登录；或选「桌面端登录态」
magpie models | Select-String phanthy/
magpie quota | Select-String -Pattern phanthy
```

Windows 上想走第 2 种方式可以用方法序号：`magpie plugin login phanthy 2 --no-open`。

## 0.2.0 的改动

- `auth.loader` 的聊天请求补上 `x-phanthy-cli-device` 设备头，与其它接口的客户端头对齐（**未验证是否能降低风控**）。
- 识别 `403 disabled_account` / 「已被封禁」：缓存封禁状态，冷却期内不再重复打上游，并返回明确错误。
- `maxConcurrency` 从 4 降到 1，减少并发触发风控的概率。
- `package.json` 摘要、README、登录提示全部标明「实验性 / 高封号风险 / 不建议使用」。

## 风险提示（再次强调）

非官方插件。**作者账号已于 2026-12-29 全部被封**，伪装效果无法测试、无法验证；请不要使用，或自行承担全部风险。