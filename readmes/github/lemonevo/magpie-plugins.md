# Magpie 插件

在这里维护的 [Magpie](https://usemagpie.ai) 插件，**一个插件一个目录**。

| 目录 | 说明 |
| --- | --- |
| [`session-manager/`](./session-manager) | **Session Manager（会话管理）**：读取本机和 SSH 服务器上受支持 Agent 的历史会话，支持切换系统用户、搜索、按时间 / 按项目分组、完整对话详情及 Markdown / JSON 导出。macOS 本机另外支持恢复会话、重命名和移到废纸篓。 |

## Session Manager 0.3.2

搜索框默认按标题快速查找。切换到「对话内容」可只搜用户和助手的正文，选择「全部」可同时搜索目录、会话 ID 和完整记录。支持高亮、长消息定位和跨会话跳转。

支持删除软链接目录内符合条件的独立会话。若目录指向发生变化，插件会中止删除。

使用 SSH 时请按[容器部署说明](./session-manager/README.md#持久化-ssh-客户端)构建带 OpenSSH 的镜像。Linux SSH 账号缺少 trash 时，可在红色警告中确认永久删除，无法从废纸篓恢复。

在会话顶部打开 **仅看对话**，专注用户和助手的文字。关闭即可恢复系统提示词、上下文、思考和工具记录。切换只影响显示，导出仍保留完整会话。

- 点击服务器名称聚合多个账号，点击箭头折叠，点击用户名切换到单个账号。
- 拖动多选或按 ⌘A / Ctrl+A 选择所有匹配项，批量导出 Markdown 或 JSON 压缩包。
- 默认仅本机访问。SSH、多用户授权和远程只读浏览均需单独配置。

## 安装 Session Manager

在 Magpie 插件页的 GitHub 第三方插件中查找 **Session Manager**，或运行以下命令。

```sh
magpie plugin add github:lemonevo/magpie-plugins
```

安装时需要访问 GitHub Releases。已安装本地版的用户请先停用旧版，避免端口冲突。也可以手动安装 ZIP 包。

1. 从 [Releases](../../releases) 下载适合运行 Magpie 的系统及架构的 Session Manager 插件包，或从源码构建 `bin/`。
2. 把解压出的 `magpie-session-manager` 文件夹放到固定位置，例如 `~/Applications/magpie-session-manager`。
3. 在 Magpie 的“插件”页面添加本地插件文件夹，或运行：

   ```sh
   magpie plugin add "$HOME/Applications/magpie-session-manager"
   ```

4. 启用后打开“会话管理”标签页。

支持 macOS 和 Linux（arm64、amd64），包括 Docker 版 Magpie，要求 Magpie 0.1.6157 及以上。多用户管理、SSH 服务器连接、开放浏览器访问端口及构建说明见 [`session-manager/README.md`](./session-manager/README.md)。

## 截图

![Session Manager 浅色](./session-manager/docs/screenshot-light.png)

![Session Manager 深色](./session-manager/docs/screenshot-dark.png)

## 目录约定

每个插件目录都是一份完整、可直接载入的 Magpie 插件：`package.json` 在目录根部，`host.hooks.mjs` 为宿主钩子，`page/` 为插件页面，`native/` 为重新编译用的 Go 源码。

根目录的 package.json 用于 Magpie 市场发现并从对应版本的 Release 加载原生读取器。本仓库只包含插件源码与文档，不包含任何用户会话、偏好设置或本机路径。
