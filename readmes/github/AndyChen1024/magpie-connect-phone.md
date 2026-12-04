# 连接手机 · Magpie Connect Phone

这是 Magpie 手机版的 macOS 配套插件，用于让手机与 Mac 配对。安装后，在 Magpie 侧栏打开「连接手机」。

The macOS companion plugin for pairing Magpie Mobile with your Mac.

## 安装

在 macOS Magpie 的「插件 → 发现」中搜索「连接手机」或 `magpie-connect-phone`。也可从「添加插件」安装 `github:AndyChen1024/magpie-connect-phone`。

已从此仓库安装旧版的用户，可在 Magpie 的插件管理中更新。[Magpie Mobile 连接说明](https://github.com/AndyChen1024/magpie-mobile/blob/fcccc559dd07b91319c699d35cf283651a917c04/magpie-plugin/README.md)

## 0.1.1-alpha.3

- 默认继续通过 USB 回环中继连接。跨网使用时，可通过插件选项 `relayUrl` 指定手机和 Mac 均可访问、证书受信任的 Paseo WSS 中继。[中继配置步骤](https://github.com/AndyChen1024/magpie-mobile/blob/fcccc559dd07b91319c699d35cf283651a917c04/magpie-plugin/README.md#配置-paseo-中继)
- 更换中继后，重新开启后台连接，等页面显示「已连通」再生成二维码。若后台仍在使用旧中继，页面会提示重新启动后台连接。手机重新扫码时继续使用 protected 加密配对。
- 用量访问由 Mac 按设备授权。Codex 会话访问默认关闭，可在 Mac 的「连接手机」页面单独管理。

## 0.1.1-alpha.2

- 页面服务会在旧进程短暂占用端口时重试。等待超时后可以在「连接手机」页面点「重试加载」。
- 插件清单包含中英文简介、图标和许可证。GitHub 发现条目仍按 Magpie 的 GitHub Topic 规则标为「未审核」。[发现与分发说明](https://github.com/AndyChen1024/magpie-mobile/blob/5af6090d8a6584e64894a4ae03c4f29e3b66fcea/docs/research/magpie-plugin-discovery.md)

## 源码

此仓库分发 Mac 插件。本版来自 Magpie Mobile 提交 `fcccc55`。[插件源码](https://github.com/AndyChen1024/magpie-mobile/tree/fcccc559dd07b91319c699d35cf283651a917c04/magpie-plugin)
