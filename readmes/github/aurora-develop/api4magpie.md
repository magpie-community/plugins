# api4magpie

在 Magpie 中使用 Duck2API 和 GPT2api。插件注册 `duck2api` 和 `gpt2api` 两个服务商。本机托管自动下载、启动及更新服务，也可连接既有 API。

## 安装

```powershell
magpie plugin add github:aurora-develop/api4magpie#v0.4.1
magpie plugin login duck2api 1
magpie plugin login gpt2api 1
magpie provider test duck2api gpt-5.4-mini
magpie provider test gpt2api auto
```

本机托管会自动生成随机服务密钥，GPT2api 使用访客模式。模型选择器使用 `duck2api/gpt-5.4-mini` 和 `gpt2api/auto`。每个服务商设置页提供独立的自动更新开关，默认开启。使用托管服务时，距上次成功检查满六小时便在后台检查对应 GitHub 正式版，校验 SHA-256，并在新进程通过启动检查后切换。

## 插件设置页

在 Magpie 侧栏的「插件」分组打开 **api4magpie**。点击「检查新版」查询插件版本，点击「插件详情」由 Magpie 管理插件安装。每个服务可单独选择跟随服务商、开启或关闭自动更新。「检查并更新」会立即启动本机服务并检查正式版。

页面中的「保存并使用」将外部 API 地址和服务端 Authorization 密钥写入系统凭据库。对应的本机托管账号从下一次请求起使用该地址。远程地址使用 HTTPS，本机回环地址也可使用 HTTP。「恢复本机」会删除页面保存的这条凭据。单独在 Magpie 服务商中添加的账号使用各自的设置。

## 连接既有 API 和导入服务 Access Token

在 Magpie 的服务商页面选择 Duck2API 或 GPT2api，添加账号时选「连接已有 API」，填写 `http://127.0.0.1:8080/v1` 等完整地址，并填写服务端配置的 `Authorization` 密钥。免密服务填 `-`。在「从文件导入账号」中粘贴 JSON 或选择文件，单个服务使用一个对象，多个服务使用对象数组，每批最多 100 项：

```json
{"baseURL":"http://127.0.0.1:8080/v1","serviceToken":"your-server-authorization-token"}
```

字段名为 `baseURL` 和 `serviceToken`。Access Token 在 Magpie 账号中保存。

## 下载和缓存

插件从 [Duck2api](https://github.com/aurora-develop/Duck2api/releases) 和 [GPT2api](https://github.com/aurora-develop/GPT2api/releases) 下载发布包。关闭自动更新后，插件继续使用已安装的版本。

Windows x64 初始版本为 Duck2API 2.1.9 和 GPT2api 2.8.0。二进制保存在 `%USERPROFILE%\.cache\api4magpie\`：

- `%USERPROFILE%\.cache\api4magpie\duck2api-2.1.9-windows-amd64\duck2api.exe`
- `%USERPROFILE%\.cache\api4magpie\GPT2api-2.8.0-windows-amd64\GPT2api.exe`

更新版使用按服务、版本和平台命名的独立文件夹。运行数据位于 `%USERPROFILE%\.cache\api4magpie\work\<provider>\<version>`。macOS 和 Linux 的缓存根目录为 `~/.cache/api4magpie/`。
