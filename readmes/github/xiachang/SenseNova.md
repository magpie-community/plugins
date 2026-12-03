# 商汤SenseNova

Magpie 的商汤SenseNova 供应商插件：登录、积分池额度、API Key 管理，以及实时模型发现。

provider id 为 `sensenova-token-plan-plus`，可与其它 SenseNova 插件共存。

## Magpie 与 OpenCode

| 宿主 | 支持 |
|---|---|
| Magpie | 聊天、图片模型、积分池额度、Key 管理 |
| OpenCode 1.x / 2.x | 聊天与三种登录方式；额度卡片和图片模型是 Magpie 专属，不会出现 |

入口分开：Magpie 走 `exports["./server"]`，OpenCode 1.x 走 `main`，OpenCode 2.x 走 `exports["."]`。

## 安装

```bash
magpie plugin add github:xiashaokun/SenseNova
```

本地开发也可以直接指向目录：

```bash
magpie plugin add "E:\aiwork\插件\github\SenseNova"
```

重启 Magpie 后，在 Providers 里选择 **商汤SenseNova** 登录。三种方式：

- 浏览器登录（自动创建 `magpie-plus-*` API Key）
- 控制台账号密码（无头回退）
- 仅 API Key（有模型，无积分池）

## 模型

登录后按 `GET /v1/models` 实时拉取，再用控制台计划清单补齐接口暂未列出的模型。

| 类型 | 模型 |
|---|---|
| 聊天 | `sensenova-6.8-flash-lite`、`sensenova-6.8-flash`、`deepseek-flash`、`glm-5.3`、`glm-5.2`、`kimi-k3` |
| 图片 | `sensenova-u1.6-lite`、`sensenova-u1.5-lite`、`sensenova-u1.5-fast` |

图片模型带 `capabilities.output.image = true` 和 `api.url`，Magpie 的 Drawers / `generate_image` 可以直接选用。

`/v1/models` 当前不返回 `sensenova-u1.6-lite` 和 `sensenova-u1.5-fast`，插件会从控制台计划覆盖清单补上；接口以后返回时会以接口为准。

当前计划下登录后应看到 9 个模型：6 个聊天 + 3 个图片。单测覆盖图片分类、计划过滤与额度映射：

```bash
node --test test/*.test.mjs
```

## 选项

| 选项 | 默认 | 说明 |
|---|---|---|
| `create_key` | `true` | 浏览器登录后自动创建 API Key |
| `prune_old_keys` | `false` | 只保留本账号最新的两个 `magpie-plus-*` Key |
| `watermark` | `false` | 生成图片时加水印。默认关闭：生图请求会带 `watermark:false` 去水印；调用方自己指定 `watermark` 时以它为准 |
| `baseURL` | `https://token.sensenova.cn/v1` | 模型 API 根地址 |
| `quotaTtlMs` | `60000` | 额度缓存时间 |
| `protocol` | `chat` | `chat` / `anthropic` / `responses` |

## 说明

- 非官方插件，与商汤无隶属关系；控制台接口未公开，可能变化。
- 浏览器登录会在本机启动一次性 Chromium，关闭后删除临时 profile。
- Windows 上凭据用 DPAPI 密封；其他平台按明文保存。
- Key 前缀为 `magpie-plus-*`，不会与其它插件的 `magpie-*` Key 冲突。
