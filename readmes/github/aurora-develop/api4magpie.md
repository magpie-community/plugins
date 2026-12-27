# api4magpie

在 Magpie 中使用 [Duck2API](https://github.com/aurora-develop/Duck2api) 和 [Aurora（GPT2api）](https://github.com/aurora-develop/GPT2api)。可让插件管理本地服务，也可连接已有 API。

## 从 GitHub 安装并启动

在已安装 Magpie 的电脑上执行以下命令。两个登录命令分别启用本机托管模式。

    magpie plugin add github:aurora-develop/api4magpie
    magpie plugin login duck2api 1
    magpie plugin login aurora 1

Windows 用户也可解压发布页的 ZIP，在插件目录运行 `.\install.ps1`。脚本从当前目录安装，安装后请保留该目录。

在 Magpie 的模型选择器中选择 `duck2api/gpt-5.4-mini` 或 `aurora/auto`。Duck2API 自动读取实时模型列表，Aurora 本机模式使用访客聊天模型 `auto`。Duck2API 的服务商编辑页提供「默认启用 Duck.ai 联网搜索」开关。

## 验证聊天

    magpie provider test duck2api gpt-5.4-mini
    magpie provider test aurora auto

## 连接已有 API

在 Magpie 添加对应服务商账号时选择「连接已有 API」，填写服务地址（例如 `http://127.0.0.1:8080/v1`）和 API Key。免密服务填 `-`。此模式直接请求指定地址，服务密钥由 Magpie 保管。

## 本机服务

首次连接时，插件从 GitHub Releases 下载 Duck2api v2.1.7 和 Aurora v2.7.2 的对应平台版本，按 [releases.json](releases.json) 校验压缩包和可执行文件的 SHA-256。缓存目录为用户目录下的 `.cache/api4magpie`。每个进程独立监听 `127.0.0.1` 的空闲端口，访问密钥在启动时随机生成，仅保存在运行中的进程内。插件宿主退出时回收子进程，下次使用时自动启动。
