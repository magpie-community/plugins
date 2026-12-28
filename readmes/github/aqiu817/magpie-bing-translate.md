# magpie-bing-translate

把 Bing 翻译（`www.bing.com/translator`，微软 Translator 网页版同款免费匿名接口）接入 [magpie](https://usemagpie.ai)，作为供应商 `bing-translate`。

> English docs: [README.en.md](README.en.md)

- **无需任何凭据**：登录时 Key 随便填一个非空字符串（如 `bing`）即可启用，会话 token 由插件自动抓取与刷新
- **免费**：上游为匿名接口，无额度概念
- **两个模型，模型 id 即开关**：
  - `bing-translate` — **真翻译**（`ttranslatev3` `fromLang=Auto-Detect`）：Bing 翻译的本义，质量与稳定性最好，**沉浸式翻译/magpie-translate 的翻译需求用这个**
  - `bing-chat` — **LLM 车道简单问答**（指令式提示词包装 `usedLLM` 车道）：英译中走底层大模型，能答简单问题；无真多轮、无工具、无视觉
- **token 计数**：上游不回传 usage，插件用 GPT-2 tokenizer（50257 词表，纯 JS BPE，~1.4MB）本地估算填充——非流式直接填 `usage` 字段，流式按 OpenAI `include_usage` 标准在流末追加 usage chunk
- 两个模型均无推理/工具调用——已显式关闭，避免 magpie 给客户端启用 reasoning/tool_call

## 适用场景

| 场景 | 用哪个 | 说明 |
|---|---|---|
| **真•翻译**（沉浸式翻译、magpie-translate 页面、划词翻译） | `bing-translate` | 上游本来就是翻译服务，直进直出，最稳 |
| 简单问答（常识、一句话回复） | `bing-chat` | 质量有限、单轮为主，当免费玩具用 |
| 复杂对话/写作/代码 | 建议换 [magpie-hunyuan-translate](https://github.com/aqiu817/magpie-hunyuan-translate) 的 `hunyuan-chat` | Bing 这条路没有真多轮 |

## 安装

```bash
magpie plugin add https://github.com/aqiu817/magpie-bing-translate
```

登录 magpie 设置 → 插件 → Bing Translate，Key 填任意非空字符串。

## 目标语言

取请求**最后一条 user 消息**解析目标语言，支持这些写法（命中后其余部分为待翻译原文）：

- `Translate to {{to}}:`（沉浸式翻译风格）
- `翻译成 {{to}}：` / `翻译为 {{to}}:` / `翻译到 {{to}}：`
- 直接语言码：`ja`、`fr-FR`（区域后缀自动归一）
- **[magpie-translate](https://github.com/aqiu817/magpie-translate) 页面格式**：system 提示词声明语言（"…into Simplified Chinese (简体中文)…"）+ `<translate_input>` 包裹正文。`<translate_input>` 内的正文绝不按提示词解析（保留页面的防注入设计）；图片车道（multimodal 请求）显式返回 400——上游是纯文本接口

识别不出时启发式兜底：文本含 CJK 字符译成 `en`，其余译成 `zh-Hans`。

**与混元翻译不同，Bing 原生支持繁体中文**：`zh-TW` / `zh-Hant` / `繁體中文` → `zh-Hant`（真繁体输出，不归入简体）。完整码表见 `lib/openai.mjs` 的 `LANG_MAP` / `SUPPORTED`（微软 Translator 语言表常用子集：zh-Hans/zh-Hant/en/ja/ko/fr/de/es/ru/pt/it/ar/th/vi/hi/id/tr/pl/nl/cs/uk）。

## 已验证的上游协议（bingt2api 静态阅读 + 2026-12-29 真机探针）

```
1. 会话抓取（插件自动完成并缓存 ~1h，失效自动重取）
   GET https://www.bing.com/translator
   → 页面内 params_AbusePreventionHelper = [<key ms>, "<token>", <ttl ms>] 与 IG:"..."
   （重定向跟随：大陆出口 www.bing.com → cn.bing.com，origin 跟随最终 URL）

2. 翻译 / LLM 车道（同一端点，form 协议）
   POST https://<origin>/ttranslatev3?isVertical=1&&IG=<IG>&IID=translator.5028.1
   content-type: application/x-www-form-urlencoded
   fromLang=Auto-Detect&to=zh-Hans&text=<原文>&token=<token>&key=<key>
   → [{"translations":[{"text":"<译文>","to":"zh-Hans"}],
       "detectedLanguage":{"language":"en"},"usedLLM":true}]

实测要点（2026-12-29）：
   - ⚠️ fromLang 的自动检测码是 "Auto-Detect"（大小写敏感）：auto / autodetect
     一律 400，Auto-Detect / auto-detect 可用
   - to 参数决定输出语言，不锁中文（en→en 同样 usedLLM:true）
   - 指令式提示词（"Write a short reply..."）可让英译中车道按指令生成回复
     而非逐句翻译——bing-chat 模型即此原理
   - zh→zh 会退化为回显垃圾（bingt2api 对中文输入同样如此）——插件在回显
     检测命中后自动换提示词模板重试，全部回显则报 502
```

## 工作原理

与 [magpie-hunyuan-translate](https://github.com/aqiu817/magpie-hunyuan-translate) 同款集成方式：magpie 网关用 `@ai-sdk/openai-compatible` 统一转发，插件 loader 返回自定义 `fetch` 接管 `chat/completions` 请求，在内存里完成

```
messages ──解析──▶ (原文, 目标语言) ──ttranslatev3──▶ 译文 ──包装──▶ chat.completion / SSE chunk
```

- 所有上游请求走 `globalThis.fetch`（防 loader 递归，unisound 实锤的坑）
- 会话 token 缓存在内存（TTL 按上游下发，提前 2 分钟刷新）；401/403/205/非 JSON 自动刷新会话重试一次
- 429 透传（magpie 故障转移），其余错误包成 502
- 上游单次请求上限 **5000 字符**；聊天提示词预算 4800 字符，超限从最早的对话轮次开始丢（system 与最后一轮保留）
- `usage` 展示匿名说明；免费接口无额度窗口

## 已知限制

- **非官方接口**：随时可能变更布局、加验证码或收紧风控（页面解析失败/非 JSON 响应会显式报 502，不会静默吐垃圾）
- **bing-chat 无真多轮**：历史只是拼进提示词文本，且受 4800 字符预算限制；LLM 车道质量有限，只适合简单问答
- **bing-chat 回显风险**：zh→zh 等场景上游退化为回显而非回复，插件以回显检测 + 多模板重试兜底，兜不住时报 502
- 沉浸式翻译默认目标语言写法已覆盖；小众语言码（如 `yue` 粤语）上游行为未验证
- 并发上限 4（保守值，上游限流参数未公布）
- GPT-2 tokenizer 计数与上游真实计量有偏差（上游模型未知，属近似口径，误差与文本语言相关）

## 相关插件

- [magpie-translate](https://github.com/aqiu817/magpie-translate) — magpie 内置翻译页面（本插件的翻译车道已适配其 `<translate_input>` 协议与语言声明格式）
- [magpie-hunyuan-translate](https://github.com/aqiu817/magpie-hunyuan-translate) — 腾讯混元翻译（MT + LLM 双引擎 + `hunyuan-chat` 真多轮聊天；繁体中文不可用是它的已知限制，需要繁体输出时用本插件）

## 开发

```bash
npm test        # 41 个单测（上游全 mock，node --test；bun test 亦绿）
npm run smoke   # 真机冒烟：会话抓取 + 三语翻译 + LLM 车道双路（免费接口）
```

## License

Apache-2.0
