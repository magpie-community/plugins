<p align="center"><img src="https://raw.githubusercontent.com/DaBinBinah/cloudbase-bridge/main/docs/images/logo.png" width="110" alt="CloudBase Bridge logo"></p>

# CloudBase Bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

<p align="center">⭐ If it helps you, please <a href="https://github.com/DaBinBinah/cloudbase-bridge"><b>star it on GitHub</b></a>. 觉得好用，请到 GitHub 点个 Star（页面右上角的五角星）！</p>

<p align="center">[English](README.md) | [简体中文](README.zh-CN.md) · **GitHub**: [DaBinBinah/cloudbase-bridge](https://github.com/DaBinBinah/cloudbase-bridge)</p>

In one sentence: use Tencent CloudBase models inside [Magpie](https://usemagpie.ai).

**Signing in takes two things: the API address and the API Key.** The plugin finds out which models you have turned on and lists them. Replies stream as they are generated, and there is nothing to deploy.

> Community project: not affiliated with Magpie or Tencent Cloud, and not reviewed or curated by Magpie. Your API Key stays on your own computer.

**中文：** 只填 API 地址和 API Key 就能用，请先在云开发控制台「AI → 生文模型」打开模型的「套餐抵扣」。[中文说明](https://github.com/DaBinBinah/cloudbase-bridge/blob/main/README.zh-CN.md)

## Three steps

**1. Turn on plan deduction (套餐抵扣) for a model**

CloudBase console → AI → 生文模型 → switch on the models you want (`hy4-flash` is a good start). It takes up to 5 minutes to apply and needs a resource-point plan.

![Turning on plan deduction for models in the CloudBase console](https://raw.githubusercontent.com/DaBinBinah/cloudbase-bridge/main/docs/images/plan-deduction.png)

**2. Install the plugin and sign in**

Find CloudBase Bridge under **Plugins** in Magpie, or use the command line:

```bash
magpie plugin add opencode-cloudbase-bridge
magpie plugin login cloudbase
```

| Question | Answer |
| --- | --- |
| API address | `https://YOUR-ENV-ID.api.tcloudbasegateway.com/v1/ai/cloudbase`. Paste it whole, or enter just the environment ID (for the international region, paste the full address) |
| API Key | a server-side key from the console: Environment settings → [API Key](https://tcb.cloud.tencent.com/dev?#/identity/token-management) |

The pair is checked before it is saved, and a mistake is reported right away.

**3. Pick a model**

Choose `cloudbase/hy4-flash` in Cherry Studio, DSH, or another agent. When you turn on another model later, refresh models in Magpie and it appears.

> The API Key carries full admin rights over the environment. Don't commit it or hand it to anyone.

## Upgrading

- **Your saved login keeps working.** Update the plugin and refresh models once.
- **0.4.0 removes the cloud function and image generation.** Chat has not needed the `aiProxy` function since 0.3.0; delete it if nothing else uses it. If you generate images through your own function, stay on 0.3.0: `magpie plugin add opencode-cloudbase-bridge@0.3.0`.
- `hy3` (offline on 2026-12-30) and `hy4-preview` (replaced by `hy4`) are no longer listed. Use `hy4-flash` or `hy4`.

## Models

The general text models in the [official list](https://docs.cloudbase.net/ai/available-models) are supported: Hunyuan `hy4-flash` and `hy4`, plus DeepSeek, GLM, Kimi, MiniMax, MiMo and Step. Your plan decides which ones you can turn on; **models without plan deduction are not shown**.

To find out, the plugin sends each model a request without any content. CloudBase checks the switch and answers without generating anything.

**Thinking is off by default**, so Hunyuan and DeepSeek answer directly. In testing the same question took `hy4` about 3 s instead of 14–15 s, and `hy4-flash` about 1.4 s instead of 4 s, with far fewer output tokens. For hard problems, turn on **Let models think** in the plugin panel and refresh the model list; the thinking levels then appear. GLM, `kimi-k3` and Step cannot turn thinking off, and for the remaining models the plugin sends no thinking setting.

**Roughly how many tokens are 40,000 points?**

| Model | Price (points per 1M tokens) | All input | All output | Typical use (95% input, 5% output) |
| --- | --- | --- | --- | --- |
| `hy4-flash` (recommended) | input 500, output 2,000 | 80M | 20M | **about 70M** |
| `hy4` | input 3,000, output 9,000 | about 13.3M | about 4.4M | **about 12M** |

Based on console prices on 2026-12-24, without cache discounts; `hy4` is at its discounted price. Other CloudBase services in your plan use the same points, so check the console for the actual figure. See the [official notice](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance).

## When something goes wrong

| What you see | What to do |
| --- | --- |
| 403 `AI_CHANNEL_NOT_ALLOWED`, 404 `AI_MODEL_NOT_SUPPORTED` | plan deduction is off for this model, or your plan does not cover it. Turn it on, wait up to 5 minutes, then refresh models |
| 401 `INVALID_CREDENTIALS` | wrong API Key, or a key from another environment. Sign in again |
| 429 `EXCEED_CONCURRENT_REQUEST_LIMIT` | too many requests at once. The plugin retries by itself (after about 1, 2, 4 and 8 s) |
| 429 `EXCEED_TOKEN_QUOTA_LIMIT` | the plan's points are used up |
| 429 `LOCAL_QUEUE_BUSY` | earlier requests are still running; try again shortly |

More fixes are in [`docs/troubleshooting.md`](https://github.com/DaBinBinah/cloudbase-bridge/blob/main/docs/troubleshooting.md).

## Good to know

- Up to 3 requests run at once; further ones wait in line. The personal plan was not rate-limited at that number in testing, with conversations of about 30,000 tokens;
- agent loops resend the whole conversation at every step and use points quickly. Compact long conversations;
- the account card in Magpie shows the resource points used in this billing cycle, when they reset, and when the plan ends. The figures come from Tencent Cloud billing and can lag, so the console has the final word; the international region is not supported yet. To read them, the plugin trades the API Key for a temporary credential of about 30 minutes, uses it only for queries, and never saves it;
- image input works where the model supports it, up to about 13 MB per request; video and files are not forwarded;
- tested on a mainland China personal plan with the Hunyuan models. The international region and other vendors' models follow the official documentation and have not been tested.

## Advanced options (rarely needed)

Set them with `magpie plugin options opencode-cloudbase-bridge '{"option": value}'`.

| Option | What it does | Default |
| --- | --- | --- |
| `rate_limit_fallback` | after two 429s on `hy4`, retry on the cheaper `hy4-flash`; never the other way round. Also a switch in the plugin panel | on |
| `thinking` | let Hunyuan and DeepSeek think before answering: slower, more points. Also a switch in the plugin panel | off |
| `maxConcurrency` | requests running at once, 1–10. Lower it if you are rate-limited often | 3 |
| `timeoutMs` | how long nothing may arrive before a request times out. A long reply that keeps arriving is not cut off | 150000 |
| `queueTimeoutMs` | how long a request may wait in line; `0` means no limit | 90000 |
| `historyImages` | how many of the agent's own screenshots stay in the history; images you attach are always kept; `0` keeps all | 2 |
| `apiUrl` | fallback address when the login has none (for OpenCode, which may not show the sign-in questions) | unset |

## Development

```bash
npm install
npm run check     # typecheck, build, unit tests and a load check; no network, no real key
```

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/cloudbase-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/cloudbase-bridge/issues)。

## License

[MIT](LICENSE)
