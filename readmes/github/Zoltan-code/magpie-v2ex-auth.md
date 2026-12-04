# magpie-v2ex-auth

给 [magpie](https://usemagpie.ai)（以及 OpenCode）用的 **V2EX AI Chat** 供应商插件。

用 V2EX 的 Personal Access Token 登录一次，V2EX 账号里可用的角色设定（persona）就会作为模型出现在 magpie 里，所有 Agent 都能用；请求走 V2EX 自己的 5 小时 AI Chat 配额，不花 magpie 的钱。

一句话理解：**一个角色设定 = magpie 里的一个模型**。V2EX 的 OpenAI 兼容接口里，`model` 字段填的不是 `glm-5.2` 这种后端模型名，而是角色设定名称（`coder`、`coder-ds4-0731`、你自己在 [我的角色设定](https://edge.v2ex.com/my/personas) 里建的那个）。后端用哪个模型，由角色设定自己决定。

> 非官方插件：与 V2EX、magpie 都没有隶属或授权关系，用的都是 V2EX 公开文档里的接口。

## 装

```powershell
magpie plugin add github:Zoltan-code/magpie-v2ex-auth
```

装本地副本也行（文件夹就地加载，不安装任何东西）：

```powershell
git clone https://github.com/Zoltan-code/magpie-v2ex-auth.git
magpie plugin add .\magpie-v2ex-auth
```

或者在 magpie 里：设置 → 插件 → 添加插件 → 填 GitHub 仓库地址或本地文件夹路径。

## 登录

1. 打开 <https://edge.v2ex.com/settings/tokens> 新建一个 Personal Access Token，复制下来（只完整显示一次）。
2. `magpie plugin login v2ex`，把 Token 粘进去；或者在 magpie 的插件页上点 V2EX AI 那一行的登录。

Token 只存在 magpie 的 `plugin-auth.json`（权限 600），不会进这个仓库。

账号需要具备 AI Chat 权限，满足下面任意一条即可：持有 50 银币、持有 10000 `$V2EX`、或者曾经付费支持过 V2EX。

## 用

登录后模型列表是实时从 `GET /chat/v1/models` 拉的，包括你自己建的角色设定和社区的公开角色设定，改完不用重装插件，重新加载一下供应商即可。

Agent 里模型 id 形如 `v2ex/coder`（magpie 内部把插件供应商显示成 `v2ex-plugin`，用哪个名字以 `GET /v1/models` 列出来的为准）。键名由角色设定名压成 slug（小写、空格和符号换成 `-`，中文保留），重名会自动加 `-2`；V2EX 对角色设定名大小写不敏感，所以 slug 不会查不到模型。

## 用量卡片

`magpie quota` 或界面上的用量卡片读 `GET /api/v2/chat/quota`。真实响应长这样（数据包在 `result` 里）：

```json
{ "success": true, "result": {
    "active": true, "total_tokens": 8020000, "used_tokens": 166280,
    "remaining_tokens": 7853720, "used_percent": 2,
    "period_start": 1796391765, "period_end": 1796409765,
    "extra_usage": { "pack_count": 1, "total_tokens": 12000000, "used_tokens": 34897, "remaining_tokens": 11965103 }
} }
```

卡片显示成 `AI Chat · 剩余 7.9M · 额外 12M` 加一个 `5 小时窗口 2% ↻3h40m` 的进度条；窗口还没开始时不画进度条，只写「窗口未开始」。

## 插件选项（可选）

写在 `%USERPROFILE%\.config\magpie\plugins.json` 里这个插件条目的 `options` 上，也可以直接命令行写：

```powershell
magpie plugin options github:Zoltan-code/magpie-v2ex-auth '{"proxy":"http://127.0.0.1:7897"}'
```

```json
{
  "plugins": [
    {
      "spec": "github:Zoltan-code/magpie-v2ex-auth",
      "options": {
        "proxy": "http://127.0.0.1:7897",
        "context": 1000000,
        "output": 64000,
        "vision": true,
        "exclude": ["helper"],
        "only": []
      }
    }
  ]
}
```

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `proxy` | 空（读 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` 环境变量） | **大陆网络基本必填**。插件宿主是独立的 Bun 进程，默认直连，`edge.v2ex.com` 往往连不上；填了它，对话、模型列表、配额查询都走这个代理。 |
| `context` | `131072` | 上下文长度。`/models` 不返回角色设定的上下文，接口里带了 `context_length` 之类的字段就用它，否则用这个保守值。已知能跑大上下文的角色设定（如 `coder`）可以调大。 |
| `output` | `32768` | 单次输出上限，同理。 |
| `vision` | `false` | 打开后所有模型都标记为可接收图片。V2EX 只接受 Base64 data URL 图片，且只有支持视觉的后端才真正生效，所以默认关，按角色设定开启。 |
| `exclude` | `[]` | 按角色设定名（不区分大小写）隐藏，比如不想让 Agent 看到某些 persona。 |
| `only` | `[]` | 白名单，只有列出的角色设定会出现；空数组表示不限制。一个账号的 `/models` 常有 170 多个角色设定，嫌杂可以用它只留常用的几个，例如 `["coder","coder-ds4","coder-m3","glm-5.3","deepseek-4-pro"]`。 |

## 出问题时

- **配额卡片空白 / 查不到额度**：先确认代理通了（直连 `edge.v2ex.com` 会 `ECONNREFUSED` / 超时，跟 Token 无关）；早期版本还有解析 bug，V2EX 把数据包在 `result` 里、字段叫 `used_percent`——本仓库的 0.1.1 起已修。
- **401 / `Token not found`**：Token 没粘全、过期了，或者漏了 `Bearer`（本插件会自动补，手写 curl 时要带）。
- **403 + `challenges.cloudflare.com`**：出口 IP 被 Cloudflare 拦了，换节点或给这个供应商配代理。
- **429**：配额或并发打满。V2EX 的配额跟网页版 AI Chat 共用，等窗口恢复；包里的 `maxConcurrency` 是 2，也可以在 magpie 里对这个供应商调低。
- **503 / `upstream connect error`**：V2EX 侧不稳或本地网络到 `edge.v2ex.com` 不通。先 `curl.exe -sS -H "Authorization: Bearer <token>" https://edge.v2ex.com/chat/v1/models` 确认。
- **看不到模型**：`/models` 拉失败时插件会退回内置的 `coder`，不会把列表清空；确认 Token 有 AI Chat 权限。
- **`model_not_found`**：角色设定名大小写不敏感（`ai` 会命中 `AI`），但名字得存在；用 `GET /chat/v1/models` 核对。删掉的角色设定不会自动从 magpie 里消失，重新加载供应商即可。

## 图标

用的是 V2EX 官方图标：<https://www.v2ex.com/static/icon-192.png>（192×192 PNG）。原图存在 `icon.png`，同时以 `data:image/png;base64,…` 的形式放在两处：

- `icon.mjs` 导出 `ICON`，由 `index.mjs` 挂到 `auth.icon`（供应商卡片 / 那一行用这个）
- `package.json` 的 `magpie.icon`（插件自己的图标，供应商没有图标时回退到它）

内嵌而不是直接写 https 地址，是因为 magpie 只接受 `https://` 或 `data:` 的图标值，而 `v2ex.com` 在国内网络下直连常常不通，挂在链接上会变成一个空格子。换图标时替换 `icon.png` 并重新生成这两处的 data URI 即可。

## 兼容 OpenCode

插件是 OpenCode v1 形态，导出的是 `V2EXAuthPlugin`，同一个包也能在 OpenCode 里用（供应商 id `v2ex`）。它用到的 `auth.usage` 是 magpie 自己的钩子，OpenCode 会忽略。

## 自测

```powershell
node test/smoke.mjs
```

不联网，把 `fetch` 换成假的 V2EX，覆盖配置声明、Bearer 注入、角色设定去重与 slug、白名单/黑名单、拉取失败回退、配额百分比与秒→毫秒、窗口未开始、坏响应等。

真实联调（读本机 magpie 已登录的 Token，需要代理）：

```powershell
bun test/live.mjs http://127.0.0.1:7897
```

## License

MIT，见 [LICENSE](LICENSE)。
