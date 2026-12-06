# Magpie · Antigravity CLI 额度

在 Magpie 原生额度卡、额度走势和菜单栏显示 Antigravity CLI 当前会话的额度。需要本机的 `agy usage` 能正常返回额度。

```sh
magpie plugin add github:kagtua/agy-usage
```

在「用量 → 概览」查看 **Antigravity CLI (agy)**。Magpie 每次采样时读取各额度池的剩余百分比和重置时间，并从首次读取起保存历史。在 Magpie 菜单栏设置的额度选择器中勾选该卡片，可将读数显示在图标旁。

插件只执行本机 `agy usage`。它向 Magpie 注册一个名为 `Local CLI` 的本地额度账户，密钥为空。读取时间由 Magpie 控制。插件没有登录流程、模型、请求转发或本地 HTTP 服务。历史归在这张本机卡片下，切换 agy 账号后，后续读数来自新的 CLI 会话。

图标取自 [Magpie 自带的 Antigravity 图标](https://github.com/yetone/magpie/blob/423341cc2d30290c32a1d0dcf4af9bb70e5208a4/internal/gui/assets/icons/antigravity-color.svg)，随插件离线提供。
