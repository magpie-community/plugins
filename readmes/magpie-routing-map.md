# Magpie 路由连线图

Magpie 用久了，接入的应用越来越多，路由也改过不少次。**现在这套配置到底是什么样？**

- **哪些 Key 还在用？** 选 **近 7 天** 或 **近 30 天**，按调用量排序，就能看到哪些 Key 最近有过请求。
- **哪些路由组真的在用？** 点选有调用记录的 Key，看看它关联了哪些组。当前采集的快照没有按组统计调用量，单凭连线还不能确定请求走了哪个组。
- **这些配置是怎么连起来的？** 从左到右，顺着一把 Key 的连线看它经过哪些路由组、能用哪些模型，以及模型由谁提供。虚线表示直连。

![示例配置全图。12 把 Key、10 个路由组和 3 家供应商，实线表示经过路由组，虚线表示直连。](examples/overview.png)

## 安装

复制给能操作 Magpie 主机的编程助手。

```text
请按 INSTALL.md 安装 Magpie 路由连线图，让我看到自己的配置。
https://github.com/ren2019/magpie-routing-map
magpie plugin add github:ren2019/magpie-routing-map
```

装好后，从 Magpie Web 侧栏打开 **路由连线图**。

<details>
<summary>本地安装与卸载</summary>

在运行 Magpie Web 的环境中操作。使用 Docker 时，请在容器内执行命令，并确保解压目录在容器重建后仍可用。

把 `.tgz` 安装包放进空目录，进入该目录执行以下命令。安装后请保留 `package` 目录。

```sh
tar -xzf magpie-routing-map-*.tgz
magpie plugin add "$PWD/package"
```

打开 Magpie Web 侧栏的 **路由连线图**，点选 `coding`，应高亮四把 Key 和三个候选模型。要查看自己的配置，请按[快照配置说明](INSTALL.md#让用户看到自己的配置)操作。

卸载时，回到解压时的工作目录。用安装时的路径移除插件，再确认列表中已没有该路径。

```sh
magpie plugin rm "$PWD/package"
magpie plugin list --json
```

</details>

## 从一个熟悉的应用开始

上面的示例里有 12 把 Key、10 个路由组和 3 家供应商。先点左边的 **Cursor**，跟它有关的线就会亮起来。它能用 `chat`、`coding` 和 `review` 三个组。[查看 Cursor 的连线](examples/cursor.png)

再点中间的 **coding**。往左看，除了 Cursor，Claude Code、Codex CLI 和 CI Bot 也连到了这个组。往右看，箭头上的数字标出了候选顺序，依次是 Claude Sonnet 4.6、GPT-5.4 和 Gemini 3.1 Pro。

![选中 coding 路由组。左边高亮四把 Key，右边高亮三个候选模型和各自的顺位。](examples/coding.png)

如果想知道还有谁能用 Sonnet，点右边的模型。除了 `coding`，`docs` 和 `review` 也会亮起来。「代码审阅」还有一条虚线直接连到 Sonnet。

图中的路由组调用量来自示例数据。查看自己的快照时，可以切换 **调用量** 和 **Token 量**，比较各把 Key 和各个模型的历史用量。

## 以后改了配置，怎么看最新结果？

选择 **解锁本机快照**，再点 **从 Magpie 刷新**，核对采集时间。如果使用快照文件，重新采集后选择 **打开快照**。快照超过 24 小时会提示过期。

- **提示核对路由图访问密钥**时，输入路由图专用的访问密钥。网关管理 Key 留在服务端。
- **Magpie 拒绝了采集器使用的凭据**时，请检查专用网关 Key 的本机管理权限。
- **尚未载入快照**时，先刷新或打开文件。如果提示没有配置任何节点，确认采集的是你正在使用的 Magpie 实例。

插件只读访问 Magpie 的配置、额度和用量。本机快照保存在 Magpie 服务器上。**清除快照** 只清空当前页面，**删除本机快照** 才会删除服务器上的副本。分享截图前，检查应用名称、备注和路由规则。

已在原版 Magpie Web v0.1.6199 的 Linux arm64 Docker 镜像上用 Chrome 验证。桌面原生窗口和反向代理尚未验证。详见[安装、权限和数据存储说明](INSTALL.md)。

[项目许可证](LICENSE) · [来源和署名](NOTICE.md) · [Magpie MIT 许可](LICENSES/Magpie-MIT.txt)
