# APIMart Images for Magpie

在 [Magpie](https://usemagpie.ai/zh/) 里使用 APIMart 文生图和参考图编辑。插件复用 Magpie 的密钥登录和图片网关。它向 APIMart 提交任务，查询完成状态，再把图片链接交给 Magpie。使用 Magpie Image 的 `generate_image` 工具时，Magpie 会下载图片并返回文件路径。

## 服务器安装

在运行 Magpie 网关的服务器上，用**运行网关的同一系统用户和配置目录**执行以下命令。插件没有第三方运行时依赖，无需克隆仓库或手动构建。Magpie 首次运行插件时可能下载 Bun。

```bash
magpie plugin add github:tszones/magpie-apimart-images
magpie plugin login apimart
magpie models | grep 'apimart/'
```

在登录提示中输入 [APIMart API Key](https://apimart.ai/keys)。Magpie 将登录信息保存在配置目录的 `plugin-auth.json` 中。不要把密钥写入命令行参数、插件选项或源码。列出模型无需发起生图请求，账号权限及余额由 APIMart 在调用时检查。

需要固定版本时，将安装命令中的仓库地址换成 `github:tszones/magpie-apimart-images#v0.1.0`。若网关尚未运行，另开一个终端启动 `magpie serve`。已有网关时无需再启动一个进程。

### Docker

如果使用 [Magpie 官方镜像](https://github.com/yetone/magpie)，请持久化 `/config` 目录。以下命令假设容器名为 `magpie`，可按实际名称替换。

```bash
docker exec -it magpie magpie plugin add github:tszones/magpie-apimart-images
docker exec -it magpie magpie plugin login apimart
docker exec magpie magpie models | grep 'apimart/'
```

### Windows 或离线安装插件文件

Windows 也能使用上面的 GitHub 安装命令，将最后一步换成 `magpie models | Select-String 'apimart/'`。如果服务器无法从 GitHub 拉取仓库，可从 [Releases](https://github.com/tszones/magpie-apimart-images/releases) 下载单文件 `magpie-apimart-images.js`，放到服务器的固定目录后运行 `magpie plugin add ./magpie-apimart-images.js`，再按上面的步骤登录。Magpie 会直接加载该路径的文件，请保留它。运行时需要访问 APIMart。

## 可用模型

| 模型 | 网关中使用的完整名称 | 参考图限制 |
| --- | --- | --- |
| [GPT Image 2](https://docs.apimart.ai/en/api-reference/images/gpt-image-2/generation) | `apimart/gpt-image-2` | 最多 15 张，每张 20 MB，总计 256 MB |
| [Nano Banana 2](https://docs.apimart.ai/en/api-reference/images/gemini-3.1-flash/generation) | `apimart/gemini-3.1-flash-image-preview` | 最多 14 张，每张 10 MB |
| [Nano Banana Pro](https://docs.apimart.ai/en/api-reference/images/gemini-3-pro/generation) | `apimart/gemini-3-pro-image-preview` | 最多 14 张，每张 30 MB |

如果已有同名服务商，以 `magpie models` 列出的实际前缀为准。两个 Nano Banana 模型使用 APIMart 标准通道。插件不主动启用官方通道回退。

## 在 Magpie 中使用

下面的生成和编辑操作会把提示词、参考图发送给 APIMart，按账号费率计费。直接调用网关时使用完整模型名即可，无需改动默认图片模型。

- **Magpie 0.1.7899** 能读取插件声明的图片输出类型。在「设置 → 模型 → 图片生成」选择上述模型，在资源库给需要的 Agent 启用 Magpie Image。可以让 Agent 调用 `generate_image`，例如“生成一幅 16:9 的水彩画，雨后松枝上停着一只喜鹊，保存到 `images/magpie.png`”。编辑时通过 `reference_images` 传入本地文件路径。
- **无桌面环境或 Magpie 0.1.1108** 的图片下拉列表不可用时，如果需要让 `magpie mcp image` 默认使用插件，可先停止网关并备份配置目录下的 `settings.json`，在原 JSON 对象中设置顶层字段 `"imageGen": "apimart/gpt-image-2"`，保留其他配置并重启。此选项会影响所有使用默认图片模型的请求。恢复时将该字段改回原值，原先没有这个字段就删除它。

配置目录通常是 Linux 的 `${XDG_CONFIG_HOME:-$HOME/.config}/magpie`、官方容器的 `/config/magpie` 或 Windows 的 `%USERPROFILE%\.config\magpie`。

### Linux 网关示例

以下示例在与网关相同的主机上运行，适用于默认的本地回环地址。Docker 容器外或共享网关的调用需要使用管理员分配的 Magpie 网关密钥，替换示例中的 `Bearer magpie`。请勿将 APIMart 密钥发给网关客户端。

```bash
curl -sS --fail-with-body --max-time 300 http://127.0.0.1:3425/v1/images/generations \
  -H 'Authorization: Bearer magpie' \
  -H 'Content-Type: application/json' \
  -d '{"model":"apimart/gpt-image-2","prompt":"松枝上的喜鹊，水彩画","size":"16:9","n":1}'
```

编辑当前目录下的 `reference.png` 时使用 `multipart/form-data`。两种请求都从响应的 `data[0].url` 读取临时图片链接，请及时下载。

```bash
curl -sS --fail-with-body --max-time 300 http://127.0.0.1:3425/v1/images/edits \
  -H 'Authorization: Bearer magpie' \
  -F 'model=apimart/gemini-3.1-flash-image-preview' \
  -F 'prompt=保留构图，把背景换成雪后的森林' \
  -F 'image=@reference.png;type=image/png'
```

### PowerShell 网关示例

以下示例适用于 PowerShell 7 和默认本地网关。若你设置了其他端口或网关密钥，请按自己的网关配置调整。`Bearer magpie` 是 Magpie 默认回环网关的占位值，APIMart 密钥由插件读取。

```powershell
$gateway = 'http://127.0.0.1:3425/v1/images'
$headers = @{ Authorization = 'Bearer magpie' }
$request = @{
  model = 'apimart/gpt-image-2'
  prompt = '雨后的松枝上停着一只喜鹊，水彩画，留白充足'
  size = '16:9'
  n = 1
}
$result = Invoke-RestMethod -Method Post -Uri "$gateway/generations" -Headers $headers `
  -ContentType 'application/json; charset=utf-8' -Body ($request | ConvertTo-Json) -TimeoutSec 300
$result.data[0].url
```

返回的是临时链接，请及时保存。参考图编辑可以接着在同一窗口执行，示例从当前目录读取 `reference.png`。

```powershell
$png = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path .\reference.png).Path))
$request.prompt = '保留画面构图，把背景换成雪后的森林'
$request.images = @(@{ image_url = "data:image/png;base64,$png" })
$edit = Invoke-RestMethod -Method Post -Uri "$gateway/edits" -Headers $headers `
  -ContentType 'application/json; charset=utf-8' -Body ($request | ConvertTo-Json -Depth 5) -TimeoutSec 300
$edit.data[0].url
```

## 分辨率、计费与失败处理

- 默认 `1K`。通过 GitHub 安装后可用 `magpie plugin options magpie-apimart-images '{"resolution":"2K"}'` 切换为 `2K`，也可选 `4K`。`magpie plugin options magpie-apimart-images off` 恢复默认。若从本地文件安装，请将插件名替换为 `magpie plugin list` 显示的完整路径。不同版本的网关可能会重写请求中的 `resolution`，建议使用插件选项。高分辨率可能更贵。
- `size` 推荐用 `1:1`、`3:2`、`16:9` 或 `9:16`。Nano Banana 2 的 `1:4`、`4:1`、`1:8` 和 `8:1` 仅支持 `1K`。参考图支持 PNG、JPEG、WebP。蒙版、局部标注、透明背景、指定输出格式及质量档位未适配。
- 每个上游任务生成一张，请设 `n = 1`。部分 Magpie 版本会将 Gemini 多图请求拆成多个独立任务，每个都可能计费。
- 插件只提交一次，默认每 2.5 秒查询一次[任务状态](https://docs.apimart.ai/en/api-reference/tasks/status)。查询遇到网络错误、限流或服务端临时错误时最多连续重试两次。插件等待上限为 270 秒，客户端或网关可能提前终止。
- MCP 如果先返回等待 ID，按提示使用 `generation_result` 等待原任务。发生超时或断线时，APIMart 可能仍在生成。请先在 APIMart 查任务记录，收到 `task_id` 时可按该 ID 查询，避免重复付费。停止本地等待不会撤销上游任务。

## 卸载与开发

若曾设置默认图片模型，请先恢复原值。若需清除本插件的登录，运行 `magpie plugin logout apimart`。再执行 `magpie plugin rm magpie-apimart-images`。本地文件安装请使用 `magpie plugin list` 显示的完整路径。

`index.js` 注册服务商，`images.js` 负责格式转换和任务轮询。使用 Node.js 22+ 运行 `npm test`，用 Bun 执行 `bun run build` 生成 `dist/magpie-apimart-images.js`。GitHub 安装直接加载仓库根目录的 `index.js`。

自动化测试使用模拟 APIMart 响应，不需要密钥。已在 Linux 上验证 Magpie 0.1.7899 CLI 的插件加载、模拟登录和模型列表。在 Windows 上使用 Magpie 0.1.1108 和 0.1.7899 CLI、Bun 1.4.3 验证了三个模型经网关生成和编辑，以及 GPT Image 2 经 MCP 保存测试图片。未使用真实 APIMart 密钥验证出图、账号权限、费用或图片质量。

本项目是独立维护的第三方插件，采用 [MIT 许可证](./LICENSE)。
