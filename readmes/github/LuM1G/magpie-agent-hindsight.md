# magpie-agent-hindsight

**简体中文** | [English](README.en.md)

非官方社区插件：把 **Hindsight（后知后觉）** 接入 Magpie 的 Agents 页。在 Magpie 中勾选模型，插件会写入 Hindsight 当前账号的 SQLite 设置并保持同步；断开时恢复原设置。

## 要求

- Magpie `0.1.5169+`
- **Hindsight `0.12.0+`**（`0.11.x` 会直接报错要求升级，不会写坏设置）
- 所选模型支持 OpenAI 兼容聊天接口，对话还需支持 `tools`

使用 Magpie 自带的 Bun 运行时，无 npm 运行时依赖。

## 安装

```text
magpie plugin add github:LuM1G/magpie-agent-hindsight
```

打开 **Agents → Hindsight**，勾选模型并连接。更新插件后重启一次 Magpie。已连接时无需重新勾选。

## 接管范围

插件接管 Hindsight 的三个 AI 任务：**日报、周报、对话**。

| 任务 | 写入值 |
| --- | --- |
| 日报 / 对话 | 指向当前 Magpie 连接 |
| 周报 | `inherit`，跟随日报 |
| OCR、embedding、本地视觉 | 不接管 |

没有单独的对话/总结开关，连接即全部接管，都会消耗 token。

## 路由组

Agents 页除单个模型外，也列出 Magpie 的**路由组**（如 `auto/deepseek-v4.1-flash`）。勾选路由组可让 Hindsight 走 Magpie 的故障转移，而不是固定在某个模型上。

## 连接与上限

Hindsight 最多保存 10 个云端连接，插件创建的连接以 `magpie:` 为 id、显示为 `Magpie · <model>`。

- 10 个上限包含你已有的连接，插件不会删除你的连接。
- 槽位不足时填满可用槽位、激活第一个勾选模型，其余记为跳过。
- id 冲突时改用 `#2` 后缀，绝不覆盖你的数据。

连接期间在 Hindsight 里切到另一个 `Magpie · ...` 连接会保留；切到非 Magpie 连接会被视为漂移并写回。

## 断开与恢复

首次连接前插件会快照 `ai.picks` 的三个任务，断开时只恢复仍由插件控制的部分：

- pick 仍等于插件写入的值、或指向插件即将删除的连接时，恢复原值。
- 只删除插件记录过的连接，你自建的连接一律保留。
- 插件只清理指向自己连接的高级设置项，你添加的覆盖项保留。

## 数据位置

- 桥接与状态：`~/.magpie-agent/hindsight/`（`bridge.json`、`state.json` 及 `.bak` 备份）
- Hindsight 数据库：按 `HINDSIGHT_DATA_DIR` → `%APPDATA%\Hindsight\bootstrap.json` 的 `data_path` → 平台默认目录定位

状态文件含恢复所需密钥，请勿分享；日志不输出密钥。主文件损坏时从备份恢复，两者都坏则停止写库并报错。

## 限制

- 只接管 Hindsight 的 AI 对话、日报、周报，一次只处理当前账号。
- Hindsight 设置结构属于内部实现，本版本以 `0.12.0`–`0.13.x` 为准，未来升级可能需跟版。

## 开发

```text
npm test
npm pack --dry-run
```

需要 Node.js 22.5+ 和 Bun。测试只用临时目录与临时 SQLite，不碰真实数据。

## 许可

源代码与图标使用 MIT 许可，见 [`LICENSE`](./LICENSE)。
