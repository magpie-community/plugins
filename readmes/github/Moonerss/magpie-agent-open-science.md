# Open Science Magpie Agent

将 [Open Science](https://github.com/ai4s-research/open-science) 的本地模型运行时接入 [Magpie](https://github.com/yetone/magpie) 网关。安装插件后，可在 Magpie 的 Agents 页面选择 Open Science，并使用 Magpie 中配置的模型。

## 使用前准备

- Windows
- [Magpie](https://github.com/yetone/magpie)，版本 `0.1.4637` 或更高的 `0.1.x` 版本
- [Open Science Desktop](https://github.com/ai4s-research/OpenScience)，版本 `0.7.x`
- 已在 Magpie 中配置可用的模型和网关

> [!IMPORTANT]
> 当前插件只支持 Windows 上 Open Science Desktop `0.7.x` 默认安装布局。暂不支持 macOS/Linux Desktop、`osd server`。连接或切换模型后，请重新打开 Open Science 以加载配置。

## 安装

在 Magpie 的插件管理界面中添加社区插件包：

```text
magpie plugin add magpie-agent-open-science
```

如果你的 Magpie 版本提供社区插件目录，也可以在目录中搜索 **Open Science** 并安装。安装完成后，Open Science 会出现在 Magpie 的 Agents 页面。

## 连接模型

1. 启动并完成初始化：打开 Open Science Desktop，确认应用可以正常使用。
2. 打开 Magpie 的 **Agents** 页面，选择 **Open Science**。
3. 在 Magpie 中选择要提供给 Open Science 使用的模型，并按 Magpie 的界面完成连接。
4. 重新打开 Open Science，使其加载 Magpie 网关和所选模型。

成功连接后，Open Science 的请求会通过 Magpie 网关发送到所选模型。更换模型后，重新连接并重新打开 Open Science。

## 断开连接

在 Magpie 的 **Agents** 页面断开 Open Science。Magpie 会移除连接时管理的网关配置，并恢复原有的默认模型设置。断开后重新打开 Open Science。

如果本地配置在连接期间被其他操作修改，Magpie 可能会拒绝覆盖，以避免丢失更改。请根据 Magpie 显示的提示检查配置并处理冲突，然后重试。

## 配置与隐私

插件将 Magpie 提供的网关地址、API 密钥和模型信息写入 Open Science Desktop 自带的 OpenCode 配置。配置由本机上的 Magpie 和 Open Science 使用；插件不会要求你把 Open Science 的认证文件提供给它。

插件只面向 Open Science Desktop 的默认配置位置，不会搜索其他 OpenCode 安装或猜测自定义目录。连接时，Magpie 会保存用于恢复配置的本地状态；断开连接时恢复由连接操作管理的字段，并保留用户对其他模型信息所作的更改。

## 开发

运行测试需要 Node.js 20 或更高版本
