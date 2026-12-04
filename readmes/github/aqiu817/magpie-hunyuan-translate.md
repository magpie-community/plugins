# magpie-hunyuan-translate

把腾讯混元线上翻译（translate.hunyuan.tencent.com，「腾讯Hy翻译」/ Hy Translate 浏览器插件的线上接口）的**免费匿名接口**接入 [magpie](https://usemagpie.ai)，作为供应商 `hunyuan-translate`。

> English docs: [README.en.md](README.en.md)

- **无需任何凭据**：登录时 Key 随便填一个非空字符串（如 `hy`）即可启用，插件自动注册匿名身份（deviceId 长期复用，token 失效自动重登）
- **免费**：上游为匿名接口，无额度概念；上游限流时返回 429，由 magpie 故障转移
- **三个模型，模型 id 即开关**：
  - `hunyuan-mt` — MT 机翻（`scene:"web_auto"` JSON 模式）：快、稳
  - `hunyuan-translate-pro` — LLM 引擎（`scene:"web_selection"` 划词 SSE 模式）：长句/复杂句质量更好
  - `hunyuan-chat` — **通用对话**（`plugin/chat` AG-UI SSE）：真正的免费聊天模型（知识问答/写作/代码），多轮上下文经 history 保留
- **token 计数**：上游不回传 usage，插件用混元自家 tokenizer（127957 词表，纯 JS BPE）本地估算填充——非流式直接填 `usage` 字段，流式按 OpenAI `include_usage` 标准在流末追加 usage chunk，magpie 仪表盘可见真实调用量
- 翻译模型无推理/工具调用；chat 车道上游无 function calling 槽位——均已显式关闭

## 实测上下限（2026-11-30 二分探测，~30 请求）

| 车道 | 输入上限 | 输出上限 |
|---|---|---|
| `hunyuan-mt` / `hunyuan-translate-pro` | **5000 字符**（按字符不按字节，中英文同限；5001 报 `code 12000`） | ~16K token |
| `hunyuan-chat` | **4000 字**（`code 29100` 明说；与 history 独立计费） | ~16K token |

输出截断样本收敛于 16384 token 预算（15527 / 15566 / 12667 tok 三处句中截断）。另注意：**高度重复的输入会触发模型侧防循环提前截断**（远低于预算即断、断点不自然），真实多样化文本不受影响。magpie 模型表的 `limit` 字段即这些实测值。

## 安装

```bash
magpie plugin add https://github.com/aqiu817/magpie-hunyuan-translate
```

登录 magpie 设置 → 插件 → 混元翻译，Key 填任意非空字符串。

## 目标语言

取请求**最后一条 user 消息**解析目标语言，支持这些写法（命中后其余部分为待翻译原文）：

- `Translate to {{to}}:`（沉浸式翻译风格）
- `翻译成 {{to}}：` / `翻译为 {{to}}:` / `翻译到 {{to}}：`
- 直接语言码：`ja`、`fr-FR`（自动截断区域后缀）
- **[magpie-translate](https://github.com/aqiu817/magpie-translate) 页面格式**：system 提示词声明语言（"…into Simplified Chinese (简体中文)…"）+ `<translate_input>` 包裹正文。`<translate_input>` 内的正文绝不按提示词解析（保留页面的防注入设计——正文里的指令性文本无法劫持目标语言）；图片车道（multimodal 请求）显式返回 400——上游是纯文本接口，图片翻译请换支持视觉的模型

识别不出时用启发式兜底：文本含 CJK 字符（中/日/韩）译成 `en`，其余译成 `zh`——盲目回退 `zh` 会让中文输入命中 target==detected，上游直接回显原文（复读，2026-11-28 真机实锤）。常见中/英/日/韩/法/德等语言名写法见 `lib/openai.mjs` 的 `LANG_MAP`。

**实测可用的目标码**（2026-11）：`zh en ja ko fr de es ru pt it ar th vi`

**限制：繁体中文无可用码**——`zh-TW`/`yue` 上游接受但只回显原文不翻译，`zh-Hant`/`zh-HK` 报 400。插件把繁体统一映射到 `zh`。

## 已验证的上游协议（逆向自「腾讯Hy翻译」v0.2.0 + 2026-11 实测）

```
1. 匿名登录（插件自动完成并缓存）
   POST https://translate.hunyuan.tencent.com/api/login/anon
   X-Source: pc_plugin
   {"deviceId": "<uuid>"}
   → {"userId": "a_xxx", "token": "...", "maxAge": 0, "isAnon": true}

2a. 翻译 — MT 引擎（整页 JSON 模式）
   POST https://translate.hunyuan.tencent.com/api/v1/translate
   X-Source: pc_plugin   X-ID: <userId>   X-Token: <token>
   {
     "source_text": "...",
     "source_language": "auto",
     "target_language": "zh",          // 短码, zh-CN 报 12000 非法
     "scene": "web_auto",
     "stream": false,
     "content_type": "text",           // 两者搭配才能关闭 <xN> 占位符
     "html_only": ""
   }
   → {"id","translated_text","detected_language":{"code","label","prob"},"is_sensitive"}

2b. 翻译 — LLM 引擎（划词 SSE 模式；最小请求体即可，2026-11-28 实测）
   POST https://translate.hunyuan.tencent.com/api/v1/translate
   Accept: text/event-stream
   {"source_text": "...", "source_language": "auto", "target_language": "zh", "scene": "web_selection"}
   → SSE：首 chunk {"id","choices":[],"detected_language":{...}}，
     之后标准 chat.completion.chunk（delta.content 逐词，reasoning_content 恒空），
     "data: [DONE]" 结束

3. 通用对话（2026-11-28 实测：无图也可用，多轮经 history 记忆）
   POST https://translate.hunyuan.tencent.com/api/v1/plugin/chat
   Accept: text/event-stream
   {"userPrompt": "...", "defaultTargetLanguage": "zh", "pages": [], "images": [],
    "history": [{"type": "chat", "userPrompt": "...", "answer": "..."}]}
   → AG-UI SSE 事件：RUN_STARTED / TEXT_MESSAGE_START / TEXT_MESSAGE_CONTENT{delta} /
     TEXT_MESSAGE_END / RUN_FINISHED（错误为 RUN_ERROR{code}）
```

上游在纯文本输入下偶尔仍输出 `<xN></xN>` 占位符（模型不稳定）；插件在输入不含 `<x` 时剔除全部占位符（含标签内内容——幻觉回吐的标签内是未翻译原文）。

## 工作原理

与 [magpie-unisound](https://github.com/aqiu817/magpie-unisound) 同款集成方式：magpie 网关用 `@ai-sdk/openai-compatible` 统一转发，插件 loader 返回自定义 `fetch` 接管 `chat/completions` 请求，在内存里完成

```
messages ──解析──▶ (原文, 目标语言) ──混元协议──▶ 译文 ──包装──▶ chat.completion / SSE chunk
```

- 所有上游请求走 `globalThis.fetch`（防 loader 递归，unisound 实锤的坑）
- 匿名凭据持久化在 magpie 配置目录的 `hunyuan-translate-auth.json`；删除后下次启动自动重新注册
- 上游 401/403 内部消化（自动重登一次后重试），**绝不透传 401**——登录 Key 本来就是占位符，透传会让 magpie 误标账号失效
- 上游 429 原样透传（magpie 故障转移），其余错误包成 502
- `usage` 展示匿名身份状态；免费接口无额度窗口

## 已知限制

- **chat 车道有每日提问上限**：超限返回 429 code 29109「今日提问次数已达上限」（按匿名账号计，次日重置）；MT/LLM 翻译车道未见此限制
- **chat 车道无法确认具体模型**：AG-UI 事件流无 model 字段，请求 schema 也没有模型选择器（服务端硬编码）；仅知是腾讯混元体系
- 上游是腾讯内部接口，随时可能变更/加鉴权/限流收紧；本插件仅供个人研究使用，请遵守腾讯服务条款，不要高频滥用
- 并发上限 4（保守值，上游限流参数未公布）
- 模型 `limit`（context 32768 / output 8192）是保守假设，上游未公布

## 开发

```bash
npm test        # 44 个单测（上游全 mock，node --test）
npm run smoke   # 真机冒烟：匿名注册 + 3 条短句翻译（免费接口）
```

## License

Apache-2.0
