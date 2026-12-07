# magpie-stepthesis-provider-plugin

Unofficial [magpie](https://usemagpie.ai) / [OpenCode](https://opencode.ai) provider plugin for the **StepFun StepThesis（阶跃星辰科研助力计划）** dedicated research gateway (`co.air-outer.com`).

> [!NOTE]
> This is an unofficial community plugin. Your StepThesis API key (`ak-...`) is stored locally by magpie in `plugin-auth.json` (`0600`) and is only sent to the configured StepThesis gateway endpoints.

## Features

- **API Key Sign-In**: Signs in with your StepThesis `ak-...` key (automatically trims whitespace and accidental `Bearer ` prefixes).
- **Live Model Discovery**: Fetches available models from `GET /v1/models` and supplies complete metadata for `step-5` (`1M` context window, `64K` max output, text/image/video modalities, and `low` / `medium` / `high` / `xhigh` / `max` reasoning efforts).
- **Live Quota & Cost Card (`auth.usage`)**: Reads `GET /desk/v2/open/cost` to display the StepThesis budget pool remaining balance, total quota, used percentage, and cumulative call / token counters in magpie's Usage view and `magpie quota`.
- **Switchable Upstream Protocols**: Defaults to OpenAI Chat Completions (`@ai-sdk/openai-compatible`), and supports switching to native Anthropic Messages (`"anthropic"`) or OpenAI Responses (`"responses"`) via plugin options.

## Installation

### From GitHub (Recommended)

```bash
magpie plugin add github:ch1y1z1/magpie-stepthesis-provider-plugin
magpie plugin login stepthesis
```

Paste your StepThesis `ak-...` API key when prompted. Models are exposed as `stepthesis/<model>` (for example, `stepthesis/step-5`).

### Verify

```bash
magpie plugin
magpie provider test stepthesis
magpie quota
```

## Plugin Options

You can override the upstream protocol or gateway URLs via magpie's plugin options:

```bash
# Use native Anthropic Messages API (/v1/messages)
magpie plugin options github:ch1y1z1/magpie-stepthesis-provider-plugin '{"protocol":"anthropic"}'

# Use native OpenAI Responses API (/v1/responses)
magpie plugin options github:ch1y1z1/magpie-stepthesis-provider-plugin '{"protocol":"responses"}'

# Reset to defaults (OpenAI Chat Completions)
magpie plugin options github:ch1y1z1/magpie-stepthesis-provider-plugin off
```

After changing plugin options, toggle the plugin off/on in magpie (or run `magpie plugin off` / `magpie plugin on`) to refresh the cached provider metadata.

| Option | Default | Description |
| --- | --- | --- |
| `protocol` | `"openai"` | Upstream API format: `"openai"` (Chat Completions), `"anthropic"` (Messages), or `"responses"` (OpenAI Responses). |
| `baseURL` | `"https://co.air-outer.com/v1"` | Model API base URL. |
| `costURL` | `"https://co.air-outer.com/desk/v2/open/cost"` | Quota / usage query endpoint. |

## Development & Tests

```bash
node --test index.test.mjs
```

## License

[MIT](./LICENSE)
