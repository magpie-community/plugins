# MagpieMuse 插件

把 **Meta Muse（muse.ai）** 接进 [Magpie](https://usemagpie.ai) 网关，并让 Muse 反过来操作你的手机。
**不需要 Muse Code 订阅**——走免费 hatch 协议 + 设备命令通道。

仓库里有两个插件：

| 目录 | 类型 | 作用 |
|---|---|---|
| `magpie-muse/` | Magpie 提供方插件 | Muse 账号登录、聊天、生图、生视频、多账号池、服务器网关 |
| `local-file-card/` | dsh-go 原生插件 | 给 DSH App 提供 `show_file` 工具，把文件渲染成对话里的文件卡片 |

---

## 支持什么

### 1. 对话 / 生成

| 能力 | 说明 |
|---|---|
| **文字对话** | 走 `hatch-api.meta.ai` 的 `chat.stream`，多轮上下文 |
| **图片原生生成** | 一句话出图，结果转 data URI 直接回给客户端 |
| **视频原生生成** | 8 秒级短视频；文字先完成、视频在第二条消息的 `presentation` 里推送（需 `expectMedia` 等待） |
| **图片/视频读回** | `fs.read` 分块拉取（单块 ≤512KB），转 base64 内联 |

### 2. 多账号

- 一个供应商挂多个 Muse 账号，额度、并发、首选账号都能配
- 每周用量 / 额外 tokens / 百分比实时显示（`auth.usage`）
- 额度用完或出错自动换下一个号
- **视频失败自动冷却**：某账号视频生成失败 → 停用 7 天，到期自动恢复

### 3. 免订阅的工具调用（核心）

Muse Free 账号也能调工具，走 Gadget 设备命令通道：

```
设备 link.register(commands_v2) → Muse 主动 link.invoke → 设备 link.result
```

内置 6 条 `magpie.*` 命令：

| 命令 | 作用 |
|---|---|
| `magpie.time` | 时间 + 主机名 |
| `magpie.shell` | 在手机 Ubuntu 里执行 shell（cwd 默认 `/root/workspace`，超时 30s/上限 120s，输出截断 24KB） |
| `magpie.phone` | **手机操控**：`action` = 手机工具名（`screen`/`tap`/`type`/`key`/`open`/`apps`/`intent`/`scroll`/`collect`/`run`/`notify`/`clipboard`），`args` = 参数 |
| `magpie.chat` | 调本机 Magpie 网关里的**另一个模型**并回传结果 |
| `magpie.image` | 经本机媒体服务生图，返回文件路径 |
| `magpie.sendfile` | 登记一个已存在的文件 → 触发文件卡片 |
| `magpie.server` | 服务器网关：`list`/`probe`/`chat`/`schedule`/`ssh`/`add`/`remove` |

### 4. 手机操控（17 个手机工具）

通过 DSH App 的手机桥（MCP over unix socket）：
`screen` `tap` `type` `key` `open` `apps` `intent` `scroll` `collect` `run` `notify` `clipboard` `android_shell` `diagnostics` `calendar_list` `tap_xy` `handoff`

实测能做到：读屏 → 点击 → 输入 → 打开 App → 发短信草稿 → 闹钟/日程/导航。

### 5. 服务器网关

- 注册表：`~/.config/magpie/magpie-muse/servers.json`
- **统一调度**：`server-gateway/auto` 按优先级逐台试，第一个成功的返回
- **分别调度**：`server-gateway/<服务器id>/<模型>` 只走那台
- 另支持在服务器上执行 ssh 命令

### 6. 文件卡片

`local-file-card` 注册 `show_file` 工具，`presentationMeta` 返回 `{"dsh-go/view": ...}`，
在 DSH App 的对话里渲染成一张卡片（文件名 / 大小 / 类型 / 路径）。

---

## 安装

### magpie-muse（Magpie 插件）

```bash
cp -r magpie-muse ~/.config/magpie/plugin-work/magpie-muse
KEY=$(python3 -c "import json;print(json.load(open('$HOME/.dsh/.xdpool/magpie-auto.json'))['webKey'])")
pkill -f 'magpie web --addr 127.0.0.1:3430'
cd ~/.config/magpie && nohup env MAGPIE_WEB_KEY="$KEY" /usr/local/bin/magpie web --addr 127.0.0.1:3430 --no-open > /tmp/magpie-web.log 2>&1 &
```

然后在 Magpie → 设置 → 模型 → 「Meta Muse」里登录账号（粘贴 abra access token）。

详细的外部依赖（账号文件、手机桥、媒体服务、服务器隧道）见 **[magpie-muse/INSTALL.md](magpie-muse/INSTALL.md)**。

### local-file-card（dsh-go 插件）

```bash
cp -r local-file-card ~/.dsh/dsh-go/plugins/local-file-card
dsh plugin --profile web add ~/.dsh/dsh-go/plugins/local-file-card
node ~/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs ~/.dsh/dsh-go/plugins/local-file-card --load
```

改完 `lib/` 要在 App「设置 → 引擎」重启引擎才生效。

---

## 已知限制与踩过的坑

1. **不是所有账号都能用设备命令**：实测 `qyjirponq1` / `yjn3914idf` 能看到 `magpie.*` 命令，`Jinlongsha955@gmail.com` 看不到（注册回执相同，但模型说“没有这个工具”）。默认账号必须指向能用的号。
2. **免费 hatch 协议没有模型参数**：请求体只有 `{message, output_modality, device_id}`。`muse/Muse Spark` / `Muse Image` / `Muse Video` 是**路由标签**，不是真模型名。真模型 id 只在要订阅的 `api.meta.ai` 上有。
3. **带 `tools` 的请求不要转去 `api.meta.ai`**：没 key 时如果直接 401，Muse 一干活就死。正确做法是忽略客户端 tools、落回 hatch，让 Muse 用自己的内置工具 + 设备命令。
4. **不要向 Muse 发送 DSH 的整段系统提示**：只传最近 8 条对话的 transcript，否则它会复述系统文字、答非所问。
5. **手机桥 `parallelLimit: 1`**：一个任务卡住会拖死所有调用，DSH 会报“屏幕正被另一个对话使用”；用户在 App 里关开「手机操控」可解。
6. **`top_p: 0` 会被上游拒**（腾讯 Marvis 类接口 `400 invalid parameter`），采样参数别传 0。
7. **命令行别用 `pkill -f 'magpie web …'`**：会连执行命令的 bash 一起杀掉。

---

## 结构

```
magpie-muse/
  index.mjs        # 提供方：模型表、路由、账号池、magpie.* 设备命令、服务器网关提供方
  src/proto.mjs    # Noise XX over WebSocket、设备注册、link.invoke/link.result、sendChat、fs.read
  src/noise.mjs    # Noise XX 握手
  src/phone.mjs    # 手机桥 MCP 客户端
  src/meta.mjs     # Meta Model API（可选，需订阅）：工具调用、设备码登录
local-file-card/
  lib/index.js     # show_file 工具 + dsh-go/view 文件卡片
```

## License

MIT
