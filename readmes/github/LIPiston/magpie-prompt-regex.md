# 提示词正则替换（magpie middleware）

按供应商（可选按模型）对发往上游的提示词做正则替换。只有正则规则，没有预设人格、没有整体替换/追加模式。

- 规则可限定 **供应商**：`codex`、`acme`，留空或 `*` 表示全部。
- 可选限定 **模型**：短名、`provider/model` 或前缀（结尾 `*`）。
- 选择作用位置：系统提示词、消息文本，或两者都改。
- 在插件页里编辑、排序、启用/禁用、试运行；配置保存在本插件的 `options` 里。
- 只在 `onProvider`（请求即将发往某个供应商）时改，所以故障切换不会把 A 供应商的规则套到 B 上。
- 不碰工具定义、图片、参数；只改文本块里的 `text` 和字符串内容。

## 安装

```sh
magpie plugin add ./prompt-regex
```

在 Magpie 的 Plugins → Installed 里打开本插件，页面侧栏会出现「提示词正则替换」。

发布到 npm 后也可以：

```sh
magpie plugin add magpie-prompt-regex
```

需要支持网关中间件 `onProvider` 钩子的 Magpie 版本；插件只声明了 `magpie.middleware`，不启动 Bun 插件宿主。

## 规则的含义

每条规则按数组顺序执行，前一条的输出是后一条的输入。

```json
{
  "enabled": true,
  "rules": [
    {
      "id": "r1",
      "enabled": true,
      "provider": "codex",
      "model": "",
      "target": "system",
      "pattern": "^You are Claude Code",
      "flags": "gi",
      "replacement": "You are My Agent"
    }
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `enabled` | 插件总开关。默认关闭；写成 `"true"` / `1` / `"on"` / `"yes"` 也认。 |
| `rules` | 规则数组，最多 200 条；页面上最多 100 条。 |
| `id` | 页面用的稳定 id，中间件不读。 |
| `enabled`（规则内） | 这条规则是否启用；缺省为启用，显式 `false` 才跳过。 |
| `provider` | 供应商。空或 `*` = 所有供应商；逗号分隔多个；不区分大小写；结尾 `*` 是前缀匹配。同时匹配供应商 id 和显示名。 |
| `model` | 可选。短名、`provider/model` 或结尾 `*` 的前缀；不区分大小写。留空 = 所有模型。 |
| `target` | `system`（默认）= 系统提示词；`messages` = 消息文本；`all` = 两者都改。 |
| `pattern` | JavaScript 正则源。空规则跳过；最长 4000 字符。 |
| `flags` | 正则标志，只保留 `g` / `i` / `m` / `s` / `u`。不带 `g` 只替换第一处。 |
| `replacement` | 替换字符串，按 JS `String.replace` 语义处理 `$1`、`$<name>`、`$&`、`$$`；留空表示删除匹配内容。 |

### 供应商与模型匹配

- `provider` 同时匹配 `ctx.provider.id` 和 `ctx.provider.name`；取不到供应商时，用模型 id 的斜杠前缀兜底（`codex/gpt-5` → `codex`）。
- 配了 `provider` 但请求里完全取不到供应商时，**不替换**（fail-closed），不会把规则套到未知上游。
- 模型候选包括完整 id、最后一段和去掉第一段后的剩余部分，所以 `gpt-5*` 能命中 `gpt-5.2` 和 `openai/gpt-5.2`。
- `provider` 与 `model` 同时配置时是 AND。

### 作用位置

| 协议 | `target: "system"` | `target: "messages"` |
| --- | --- | --- |
| Anthropic | `system` 字符串或文本块 | `messages[].content` 字符串/文本块 |
| OpenAI Chat | `system` / `developer` 消息 | 其它角色消息 |
| OpenAI Responses | `instructions`，以及 `input` 里的 `system` / `developer` 项 | 其它 `input` 项 |
| Gemini | `systemInstruction` / `system_instruction` 的 `parts[].text` | `contents[].parts[].text` |

只改 `text` 字段；图片块、`cache_control`、工具调用、参数和结构都不动。请求里没有系统提示词时不会凭空创建一条。

## 页面

- 规则卡片：供应商、模型、作用位置、正则、标志、替换为；可上移/下移/复制/删除/逐条启用。
- 保存前在本地校验正则；有启用的规则正则无效时**拒绝保存**并指出第几条。
- 测试区：填示例文本和可选供应商/模型，按当前规则在本机跑一次，不发往任何模型。
- 「重新读取」会丢掉未保存的修改：有未保存修改时，第一次点击只把按钮变成「确认重新读取」，再点一次才丢弃。页面在只开 `allow-scripts` 的沙箱里，`confirm()` 会被浏览器拦掉，所以不用弹窗。
- 供应商列表通过 `magpie.read("providers:list")` 读取（页面声明了该权限）；读取失败时仍可手动填写。

## 安全与边界

- 正则写错、标志不认识、替换执行失败：只跳过这一条规则，其它规则继续；整个 hook 抛错或超时则这次请求原样放行。
- 单段文本超过 512 KiB 时跳过替换，避免在大提示词上跑正则。
- 正则复杂度由用户负责。Magpie 给钩子的时间是 250 ms，写得太慢的规则不会拖垮请求，只会让这次替换不生效。
- 只处理四种 Agent API（Anthropic Messages / OpenAI Chat / Responses / Gemini）；`ctx.protocol` 不认识时不猜、不改。
- 中间件在 Magpie 进程内运行，没有网络、定时器和 Node API。

## 开发

```sh
npm run build   # 改 page/style.css 或 page/index.src.html 后重新生成 page/index.html
npm test        # 中间件、页面、报到脚本、打包一致性
npm run check   # build + test
```

`page/index.html` 是生成物；改了 `style.css` 或 `index.src.html` 忘了 build，测试会失败。
