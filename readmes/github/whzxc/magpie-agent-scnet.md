# SCNet for Magpie

在 [Magpie](https://usemagpie.ai/) 的 Agent 列表里选择 **SCNet**，给计算服务客户端指定默认模型或路由组。客户端的「自定义提供商」会出现 **Magpie**，可以在新任务里切换可见模型。模型供应商的密钥留在 Magpie。

这是社区维护的 Agent 插件。适用于同一台电脑上的 Magpie 和计算服务桌面客户端，已在 macOS 的 Magpie 0.1.7756 和 SCNet 4.5.0 上试用。

## 安装

先启动一次计算服务客户端，随后完全退出。在 Magpie 中配置好至少一个聊天模型，保持本机网关运行。在终端执行以下命令安装插件。

```sh
magpie plugin add github:whzxc/magpie-agent-scnet
magpie models scnet
```

也可以从 [Releases](https://github.com/whzxc/magpie-agent-scnet/releases/latest) 下载 `scnet.agent.mjs`，保存在固定目录，在该目录执行 `magpie plugin add ./scnet.agent.mjs`。两种安装方式任选一种。

## 选择模型

在 Magpie 的 Agent 列表中找到 SCNet，选择模型或路由组。也可以使用命令行。将下面的模型 ID 换成 `magpie models scnet` 列出的值。

```sh
magpie scnet group/daily
magpie scnet
```

重新打开客户端，新建任务并检查所选模型。发送一条消息后，可在 Magpie 的用量统计中按 SCNet 查看请求。消息和工具上下文会经过本机网关发送到所选上游，路由组的备选模型也可能收到请求。请按数据使用范围选择供应商。

- **多个供应商**　客户端统一显示为 Magpie，模型保留各自的 `供应商/模型` 或 `group/组名` 标识。Magpie 根据上游信息同步图片输入、上下文、输出上限和推理档位。
- **控制列表**　在 Magpie 里调整 SCNet 可见的模型。隐藏当前默认模型不会自动改选其他模型。若要停用它，请先改选可用模型。模型列表或默认模型变化后，请完全退出并重开客户端。已有任务可保留原来的模型。
- **配置归属**　插件管理 `magpie-gateway` 提供商和新任务默认模型。请勿在客户端手动编辑该提供商，同步时会覆盖这些编辑。其他提供商保持独立。
- **网关限制**　自动配置仅支持本机回环地址及无需本机密钥的网关。若启用了本机密钥校验或使用远程网关，请保留鉴权，在客户端手动添加 OpenAI 兼容的自定义提供商。请勿把密钥放进 URL。

## 断开并恢复

先退出客户端，再执行以下命令。请在删除插件文件前断开连接。

```sh
magpie scnet disconnect
```

再次打开客户端，新任务将使用恢复后的配置。若不再需要插件，在 Magpie 的插件列表中移除即可。

## 从源码安装

在仓库根目录执行 `magpie plugin add ./scnet.agent.mjs`。插件无需构建，也没有 npm 依赖。

[MIT License](LICENSE)
