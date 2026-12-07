# ScoutCode Magpie

**magpie / OpenCode 插件：把 [ScoutCode](https://scoutcode.dev) 的 5 个免费桌面模型接进来，免注册、免 key。**

装上之后 agent 里就多一个 provider `scoutcode`，模型写 `scoutcode/qwen3.8-27b` 即可；额度、换号、故障转移全交给 magpie。

> 上游是 ScoutCode 自己开源桌面客户端（[gentraxyz/scoutcode](https://github.com/gentraxyz/scoutcode)，MIT）使用的公开接口。协议逆向与复现命令见 [`docs/PROTOCOL.md`](docs/PROTOCOL.md)。

## 装

```bash
# 从本仓库装（magpie 会拉下来当插件加载，无需 npm 包）
magpie plugin add github:pingmike2/scoutcode-magpie

# 或者先把仓库 clone 下来，指目录
git clone https://github.com/pingmike2/scoutcode-magpie
magpie plugin add ./scoutcode-magpie

magpie plugin login scoutcode     # 选 1「免账号直连（guest）」
magpie provider test scoutcode    # ✓ chat
```

图形界面里就是 **Plugins → Add a plugin**，给仓库地址（或目录），然后在 provider 那一行点登录。

OpenCode 也能直接吃这个插件（它就是 OpenCode v1 形状的 provider 插件），把目录放进 OpenCode 加载插件的位置即可。

## 它做了什么

- **免账号**：guest 档只要 `x-scoutcode-desktop-guest: 1`，不用注册、不用 key。
- **一账号一出口**：每次点「免账号直连」就多一个账号，magpie 里给每个账号挂不同代理，就是一条出口；额度按出口各算各的，`magpie quota` 一眼看全。
- **自动换号**：429（这一分钟的额度用完）、403+人机验证、5xx 都由 magpie 自己挪到下一个账号，插件只把上游原话交回去。
- **额度卡片**：读 `GET /v1/free`，把「分钟窗 / 当天窗」画进 magpie 的 Usage，`magpie quota` 与 `GET /v1/magpie/quotas` 同样能看到。
- **模型表实时拉**：`GET /v1/models` 在 guest 档只回 5 个 free preset，字段（上下文、工具、视觉）照抄，拉不到就沿用 magpie 手里的静态表。
- **版本头**：自动补 `x-scout-desktop-version`（默认 `0.3.6`）。少了这个头上游会返回一段**假 SSE**「请更新客户端」，HTTP 还是 200，很多人卡在这。
- **relay 兜底**：5xx 或网络错误退到 `epsilon.scoutcode.dev/relay`；429/403 不退，交给 magpie 换号（同一个 IP 换 relay 没意义）。
- **零依赖**：纯 ESM，没有 npm 依赖，magpie 自带 Bun 跑它。

## 免费模型

五个 preset 全部在 guest 档实测过（`qwen3.8-27b`、`nemotron-3-ultra`、`nemotron-3.5-super-vl`、`agnes-3.0-flash`、`minimax-m3.1-flash`）：

| preset | 工具调用 | 看图 | 上下文 |
| --- | --- | --- | --- |
| `qwen3.8-27b` | ✅ | ✅ | 1M |
| `nemotron-3-ultra` | ✅ | ✅ | 1M |
| `nemotron-3.5-super-vl` | ✅ | ✅ | 1M |
| `agnes-3.0-flash` | ✅ | ✅ | 512K |
| `minimax-m3.1-flash` | ✅ | ❌ 收图但认不出 | ≥400K（400,178 tokens 通过） |

「看图」的判据是给它一张左红右蓝的 64×64 图问左右颜色：除 `minimax-m3.1-flash` 外都能答对；minimax 答成「上下分半、蓝和棕」——图能塞进去、不报错，但它确实没看见。

两处上游元数据是错的，插件已按实测覆盖（`lib/models.mjs` 的 `CAPS`）：

- `minimax-m3.1-flash` 标 `tools: false`，实际能正常出 `tool_calls`；它也没给 `context_length`，实测 400K tokens 通过，到 950K 时上游回 `413 Request Entity Too Large`。
- `nemotron-3-ultra` 标 `vision: false`，实际能正确读图。

额度按 IP 计：guest `10 次/分钟`、`200 次/天`；填 `sk-scout-` 账号 key 则 `15 次/分钟`、`400 次/天`。想要更多就是加账号（每个账号挂一条出口代理）。

## 用它

```bash
$ magpie plugin login scoutcode
$ magpie quota
scoutcode · 免账号（guest） · guest-tfml9d  subscription  分钟 20%  今天 15% (170 / 200 次) ↻13h52m
```

agent 那边模型写 `scoutcode/nemotron-3-ultra`。走 magpie 网关（`magpie serve`）时就是普通 OpenAI 端点：

```bash
curl http://127.0.0.1:3499/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"scoutcode/qwen3.8-27b","messages":[{"role":"user","content":"你好"}]}'
```

实测（magpie 0.1.5888）：非流、流式、工具调用、`reasoning_content` 透传、两账号并行都通过。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `SCOUTCODE_DESKTOP_VERSION` | 冒充的桌面端版本，默认 `0.3.6` |
| `SCOUTCODE_RELAY=0` | 关掉 relay 兜底 |

## 不装 magpie？

`standalone/` 里还有一份零依赖的常驻 HTTP 反代（自己实现出口池、429 轮换、HTTP/SOCKS5 代理），协议与本插件完全一致，见 [`standalone/README.md`](standalone/README.md)。

## 边界

- 上游按 IP 限流，云厂商共享 IP 基本已被别人用满；自带代理池或多账号才有意义。
- 偶尔 `403` + `x-scoutcode-challenge`（人机验证）：插件不破解验证，换账号即可；要解除得在浏览器里开上游给的 `/verify?c=…`。
- 仅供学习与个人自用，上游条款与额度由运营方决定。

MIT，见 [LICENSE](LICENSE)。
