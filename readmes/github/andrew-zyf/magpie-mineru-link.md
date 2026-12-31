# magpie-mineru-link

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

连接自托管 MinerU 4.x V1 Tasks API 的 Magpie 工具插件（零外部依赖、零 Python 环境，直接运行在各机 Magpie 内置 Bun 中）。

- 插件运行在调用方本机进程：直接读取本机文件路径并流式上传至 MinerU V1 API，结果 ZIP 使用内置 `node:zlib` 安全解压回调用方本机；
- 支持零配置本机默认连接（未配置时自动尝试 `http://127.0.0.1:8000`）、多连接配置（`options.connections`）和 Magpie「设置 › 插件 › MinerU 连接」中英双语面板；填任意可达的 HTTP(S) 服务地址即可使用；
- 鉴权仅引用环境变量名 `token_env`（可选，如 `MINERU_API_KEY`），**绝不在配置中保存明文密钥**；在 macOS 上若 `magpie tray` 未继承 `~/.secrets`，插件会只读解析 `~/.secrets` 中对应变量名（不执行 shell）；
- 自动把反代返回的 `127.0.0.1` / 降级 HTTP 链接规范化回配置源，且仅同源请求附带 `Authorization: Bearer`；遇 `HTTP 404` 会自动提示检查 `mineru-kit api-server` 与末尾 `/v1`。

## 快速上手（本机零配置，无需 Tailscale）

1. **安装 MinerU 4.x 并下载模型**（已安装 4.x 可跳过第 1 行）：
   ```sh
   uv pip install "mineru>=4.0,<5"
   mineru-kit models download --tier standard
   # 国内网络可加 --source modelscope
   ```
2. **启动 MinerU V1 API 服务**（官方默认监听 `127.0.0.1:8000`、`--tier auto`）：
   ```sh
   mineru-kit api-server
   ```
3. **在 Magpie 安装插件与配套 Skill**：
   ```sh
   magpie plugin add github:andrew-zyf/magpie-mineru-link
   npx skills add andrew-zyf/magpie-mineru-link --skill mineru-parse
   magpie library sync
   ```
4. **直接在 Agent 对话中使用**：未配置连接时插件默认自动连接 `http://127.0.0.1:8000`，无需手写 JSON 配置。

## 工具清单

| 工具 | 说明 |
| --- | --- |
| `resources` | 列出已配置连接（留空时显示默认本机 `local`），或查询 `/v1/health`、`/v1/tiers`、`/v1/usage` |
| `parse_document` | 上传本机文档（PDF/图片/Office/HTML/OFD等）并将 Markdown/图片解压回本机 |
| `parse_pdf` | PDF 快捷封装（复用 `parse_document` 流程） |
| `parse_url` | 让远程 MinerU API 抓取 HTTP(S) 文档 URL 解析并把产物保存回本机 |

> 未配置连接（默认回退本机 `http://127.0.0.1:8000`）或仅配置 1 条连接时，调用工具可省略 `connection` 参数。

## 安装

直接从 GitHub 安装（推荐）：

```sh
magpie plugin add github:andrew-zyf/magpie-mineru-link
```

本地开发调试安装：

```sh
magpie plugin add <path-to-magpie-mineru-link>
```

## 启动官方 MinerU 服务端

本插件直接对接官方 [opendatalab/MinerU](https://github.com/opendatalab/MinerU) 提供的 V1 Tasks API（无需自写后端包装）。

### 为什么必须单独启动 `mineru-kit api-server`？

- **仅安装 `mineru` 不会自动监听 HTTP 端口**：装好的只是 Python 包与 CLI，没有常驻 API 服务。
- **单独启动 `mineru-webui`（默认 `:7860`）不含 `/v1/*` 路由**：它只暴露 Gradio 网页，内部自动拉起的 API/router 绑在每次重启都会变化的随机回环端口；因此把插件连到 `:7860` 请求 `/v1/*` 会返回 `HTTP 404`。
- **插件会自动拼接 `/v1/*`**：填写 `server` 地址时不要在末尾手写 `/v1`。
- **后台自启非必需**：前台终端直接跑 `mineru-kit api-server` 即可使用；如需开机自启或崩溃拉起，可按系统自行配置 `launchd` / `systemd`。

```sh
# 本机默认（供本机 Magpie 零配置直连）
mineru-kit api-server --host 127.0.0.1 --port 8000 --tier auto

# 局域网直连示例（可按需加 --api-key 开启 Bearer 鉴权）
mineru-kit api-server --host 0.0.0.0 --port 8000 --tier auto
```

若同一台机器同时运行 WebUI，可复用同一个 API 服务以避免重复加载模型（占用双份内存）：

```sh
mineru-kit webui --api-url http://127.0.0.1:8000
```

## 远程或多连接配置（可选）

仅在**跨机调用、修改默认端口、多节点切换或启用 API Key 鉴权**时需要显式配置。可在 Magpie「设置 › 插件 › MinerU 连接」中填写，或执行命令：

```sh
magpie plugin options magpie-mineru-link '{
  "connections": {
    "local": {
      "server": "http://mineru.example.com:8000",
      "token_env": "MINERU_API_KEY"
    }
  }
}'
```

支持字段：

| 字段 | 说明 |
| --- | --- |
| `server` | 必填，MinerU 4.x V1 API 的 HTTP(S) 基址 |
| `token_env` | 可选，保存 Bearer API Key 的环境变量名 |
| `default_tier` | 可选，默认档位（`flash` / `basic` / `standard` / `advanced`） |
| `output_dir` | 可选，默认落盘根目录（缺省 `~/.cache/magpie-mineru-link/outputs`） |

## 密钥放置约定

- **macOS**：`~/.secrets`（`chmod 600`）中设置 `export MINERU_API_KEY="..."`；
- **Windows**：在用户环境变量 `HKCU\Environment` 中设置 `MINERU_API_KEY`。

## 确认是否联通

1. **在任意 Agent 对话中直接调用工具**（最准，同步验证插件加载、网络与鉴权）：
   - 调 `resources(resource="connections")`：确认连接已保存；
   - 调 `resources(resource="health")` 与 `resources(resource="tiers")`：确认服务在线及可用解析档位；
   - 调 `resources(resource="usage")`：若配置了 `token_env`，返回 `access_level: "registered"` 即代表 Bearer 鉴权通过（免鉴权模式返回 `"anonymous"`）。
2. **在终端核验**：
   ```sh
   magpie plugin list
   magpie library mcp show magpie-mineru-link
   curl -fsS http://mineru.example.com:8000/v1/health
   ```
3. **关于设置面板内无「测试连接」按钮**：Magpie 插件设置面板运行在 `connect-src 'none'` 的沙箱 iframe 中，无法从页面直接向外发网探测，因此与 `magpie-comfyui-link` 一样统一通过 Agent 调用 `resources` 确认连通性。

## 配套 Agent Skill

仓库自带面向 `magpie-mineru-link` MCP 的精简 Skill：[skills/mineru-parse/SKILL.md](skills/mineru-parse/SKILL.md)（指导 Agent 正确路由工具、先查开放档位防 400、大 PDF 分页与防上下文溢出、常见报错自愈）。

安装示例：

```sh
npx skills add andrew-zyf/magpie-mineru-link --skill mineru-parse
```

## 测试

```sh
npm test
```

## License

本仓库采用 [MITNC-1.1](LICENSE)（MIT + No Capture License，源代码可用许可证，非 OSI 开源许可证）。
