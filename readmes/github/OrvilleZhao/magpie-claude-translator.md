# magpie-claude-translator

[简体中文](./README.zh-CN.md) | English

A native **Chinese ↔ English translation plugin and transparent gateway middleware** for [**Magpie**](https://github.com/yetone/magpie).

When you use Claude models across coding agents (Claude Code, Codex, Cursor, OpenCode, etc.), this plugin automatically translates your Chinese prompts into idiomatic technical English via your pooled fast/monthly-plan channels before sending them to Claude—and optionally translates Claude's replies back into Chinese.

---

## Features

- **Zero Extra Daemons**: Runs natively inside Magpie's built-in Bun plugin host (`claude-zh`) and `moejs` gateway middleware (`claude-translate.middleware.js`).
- **Monthly Coding/Agent Plan Priority & Auto-Cooldown**:
  1. **Tier 1 — Volcengine Ark Coding/Agent Plan (`volcengine/*`)**
  2. **Tier 2 — Aliyun Bailian Coding/Token Plan (`ai/*`)**
  3. **Tier 3 — DeepSeek Pay-as-you-go API (`deepseek/deepseek-flash`)**
  4. **Tier 4 — Generic Magpie Fast Group (`auto/fast`)**
  Includes automatic 60-second cooldown failover when a plan window hits `429`.
- **Coding-Agent Safe Masking**:
  - Replaces fenced ```` ```...``` ```` code blocks with zero-token placeholders so code is **100% untouched** and translation runs 5–10× faster.
  - Preserves quoted Chinese UI copy/regex literals intended for target code (e.g. `把报错改成 "请求过于频繁"` → `Change the error message to "请求过于频繁"`).
  - Leaves `tool_use`, `tool_result`, `<system-reminder>`, cryptographic `thinking` signatures, and Codex `guardian` safety subrequests completely untouched.
- **100% Prompt Cache Preservation**:
  - Built-in persistent LRU cache (`~/.cache/magpie/claude-zh-translation-cache.json`) keeps historical turns byte-identical across multi-turn conversations so Anthropic Prompt Caching (`cache_read_input_tokens`) hits consistently.

---

## Quick Start

### Option A: One-command install (Provider + Transparent Claude Interceptor)

```bash
git clone https://github.com/OrvilleZhao/magpie-claude-translator.git
cd magpie-claude-translator
bash ./install.sh
```

Once installed, **you don't need to change the model name in your coding agents**—any request to a `*claude*` model on Magpie is automatically translated `Zh → En` before reaching Claude.

### Option B: Install Provider Plugin directly from GitHub

```bash
magpie plugin add github:OrvilleZhao/magpie-claude-translator
magpie plugin login claude-zh 1
```

Then pick `claude-zh/<model>-zh` (e.g. `claude-zh/claude-opus-4-6-zh`) in Magpie or your agent.

---

## Configuration & Toggles

Open **Magpie → Providers → `Claude 中英双向翻译` (`claude-zh`)** to toggle options at runtime without restarting:

| Option | Default | Description |
| :--- | :---: | :--- |
| `translateInput` | **On** | Translate Chinese user prompts into English before calling Claude |
| `translateOutput` | **Off** | Back-translate Claude's English replies to Chinese via the fast translator model |
| `directChineseReply` | **Off** | Ask Claude itself to think in English and write the final answer directly in Claude's native Chinese |
| `forceEnglishReasoning` | **On** | Force pure English reasoning & output when `translateOutput` is enabled |
| `streamingParagraphs` | **On** | Real-time paragraph-by-paragraph SSE streaming translation when `translateOutput` is enabled |
| `preserveCodeAndTerms` | **On** | Zero-loss code-fence placeholder masking and technical identifier protection |

### Toggle Global Auto-Interception Anytime

```bash
# Pause global interception (only translate when explicitly selecting claude-zh/*)
magpie plugin off claude-translate

# Resume global interception for all *claude* requests
magpie plugin on claude-translate
```

---

## Development & Tests

```bash
npm test
```

## License

[MIT](./LICENSE)
