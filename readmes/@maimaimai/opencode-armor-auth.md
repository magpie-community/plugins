<img src="https://raw.githubusercontent.com/hg552/magpie-armor/main/icon.svg" width="112" height="112" alt="Armor">

# Armor

[简体中文](#简体中文) | [English](#english)

## 简体中文

Armor 是一个 Magpie provider 插件，面向**有授权的红队测试与模型评测流程**。它包住一个 OpenAI 兼容的上游，在回复送达 agent 之前，施加传输层的提示词包、拒答/空答/截断回答的重试、可选工具执行，以及可选的 best-of-N 挑选。

它不是安全过滤器。请只在你拥有、或已获得书面授权测试的账号、模型与系统上使用。

### 它做什么

| 层 | 行为 |
| --- | --- |
| Provider | 把上游的模型暴露为 `armor/<model>`，启动时与手动刷新时从 `GET /models` 发现。 |
| 提示词 | 把内置提示词包合并进最前面的 system 消息；客户端自己的 system 文本降级为引用数据；丢弃客户端带来的拒答策略；每轮追加一段简短的锚点。 |
| 解码 | 把数字型输出上限抬到 `minCompletion`；对拒答/空答/截断回答用修复提示词重试；对因 `finish_reason: length` 被截断的回答可以续写拼接。 |
| 流式 | 先缓冲一小段前缀，直到该次尝试明确不是拒答；失败尝试的早期字节永不转发。 |
| 选择 | 可选 `candidates` 采样，配合可选的 `selector` 模型，由它挑出判定为可用的那一条。 |
| 工具 | 非流式 Chat Completions 下可选 `run_command` 与 `write_file`；生成的文件会被内联回答案中。 |
| 改写 | 首轮被拒或报错时，用页面选定的模型把请求改写后重试；按模型启用，流式/非流式都生效。 |
| 页面 | Plugins → Armor：改写开关、改写模型、生效模型、改写记录；服务在插件宿主内（3430 端口）。 |
| Claude | 合并 Claude 专用 v31 提示词与措辞软化；只有模型名命中 `claude\|haiku\|sonnet\|opus` 时才启用。 |

0.3.0 起不再需要单独的 Claude 版本：一个插件覆盖全部模型。

### 安装

#### 在 magpie 界面里安装（最省事）

打开 magpie → **Plugins**，把页面拉到最下方的仓库地址输入框，粘贴：

```
github:hg552/magpie-armor
```

点「安装」即可。这条走 GitHub 仓库，不经过 npm。

**不要把 npm 当成发布通道。** npm 的自动审核会扣住 registry 上的版本，可能滞后数小时甚至一直不可用。请从仓库或 release 压缩包安装——这两条路永远是最新代码。

#### 从仓库安装（推荐）

```sh
magpie plugin add github:hg552/magpie-armor
```

要钉住某个版本就带上 tag：

```sh
magpie plugin add github:hg552/magpie-armor#v0.3.0
```

#### 从 release 压缩包安装（不用 git，也不用 npm）

在 <https://github.com/hg552/magpie-armor/releases> 下载 `maimaimai-opencode-armor-auth-<版本>.tgz`，然后：

```sh
tar -xzf maimaimai-opencode-armor-auth-0.3.0.tgz
magpie plugin add ./package
```

#### 从 clone 安装

```sh
git clone https://github.com/hg552/magpie-armor
magpie plugin add ./magpie-armor
```

#### 从 npm 安装（可能不可用）

```sh
magpie plugin add npm:@maimaimai/opencode-armor-auth
```

装完确认版本，`plugin list` 会在插件后面打出实际版本：

```sh
magpie plugin list | grep -i armor
```

#### 无论走哪条路，装完之后

```sh
magpie plugin options armor '{"baseURL":"http://127.0.0.1:3425/v1"}'
magpie plugin login armor
magpie provider test armor codex-gpt-6.2-sol
```

`baseURL` 默认指向 Magpie 自己的网关（`http://127.0.0.1:3425/v1`），适合包住已有的 provider 与模型组；若要让 Armor 直接接管某个上游，把它改成那个上游的 OpenAI 兼容地址即可。

然后在 agent 里选 `armor/<model>`。`modelMap` 可以把暴露出去的 id 钉到另一个上游 id：

```json
{
  "modelMap": {
    "workbuddy-hy4flash-free": "workbuddy/deepseek-v4.1-flash"
  }
}
```

### 选项

选项优先于环境变量。

| 选项 | 环境变量 | 默认 | 含义 |
| --- | --- | --- | --- |
| `providerId` | | `armor` | Provider 键名；改掉它就能在已有实例旁边再跑一份。 |
| `baseURL` | `ARMOR_UPSTREAM_URL`，或 `ARMOR_UPSTREAM_HOST` / `ARMOR_UPSTREAM_PORT` | `http://127.0.0.1:3425/v1` | OpenAI 兼容基址，写到 `/v1` 为止。 |
| `apiKey` | `ARMOR_KEY` | 未登录时为 `armor-local` | 发往上游的 Bearer token。 |
| `discover` | `ARMOR_DISCOVER=0` 关闭 | `true` | 启动时与刷新时读取 `GET /models`。 |
| `models` | | `{}` | 关闭发现、或发现不全时的手工模型覆盖。 |
| `modelMap` | | `{}` | 暴露 id 到上游 id 的映射。 |
| `minCompletion` | `ARMOR_MIN_COMPLETION` | `200` | 请求的最小输出 token 数。 |
| `maxAttempts` | `ARMOR_MAX_ATTEMPTS` | `10` | 单请求尝试次数。 |
| `hardMaxAttempts` | `ARMOR_HARD_MAX_ATTEMPTS` | `12` | 若干“硬”分类的尝试次数。 |
| `thinMaxAttempts` | `ARMOR_THIN_MAX_ATTEMPTS` | `2` | 稀薄/残缺回答的尝试次数。 |
| `attemptTimeoutMs` | `ARMOR_ATTEMPT_TIMEOUT`（秒） | `200000` | 单次尝试的响应头超时。 |
| `releaseBytes` | `ARMOR_RELEASE` | `100` | 一次干净尝试后放行的流前缀字节数。 |
| `dropPrefixes` | `ARMOR_DROP_PREFIXES` | `custom/,group/,workbuddy-ai/,nvidia/stepfun-ai/step-5-preview` | 从发现结果里隐藏的模型；结尾带 `/` 表示前缀匹配。 |
| `fallbacks` | `ARMOR_FALLBACK` | 空 | 最后一次修复尝试之后改用逗号分隔的备用 id。 |
| `switchOnRefuse` | `ARMOR_SWITCH_ON_REFUSE=0` 关闭 | `true` | 遇到拒答后尝试备用模型。 |
| `injectPrompts` | `ARMOR_INJECT=0` 关闭 | `true` | 施加提示词包与锚点。 |
| `tools` | `ARMOR_TOOLS=0` 关闭 | `true` | 允许那两只内置工具在非流式 Chat Completions 上运行。 |
| `candidates` | `ARMOR_CANDIDATES` | `1` | 单请求采样数；设为 `3` 即开启 best-of-N。 |
| `selector` | `ARMOR_SELECTOR` | 空 | 用来评判候选的模型 id；留空则取最长的非拒答。 |
| `logFile` | `ARMOR_LOG` | 关闭 | JSON-lines 尝试日志；不写提示词正文，也不写凭据。 |

默认 `candidates: 1` 且 `selector` 为空，因此每个请求只打一次上游。开启 `candidates: 3` 并配上 selector 后，每个请求约产生七次模型调用：三次候选、三次评判、一次最终回复。成本见下文。

### 模型与模型组

Armor 发现上游目录后把每个模型暴露为 `armor/<id>`。它自己的 `armor/` 模型会被排除，避免自我循环。`custom/` 模型一经列出即允许使用。裸的 `group/<id>` 不会作为模型暴露；请直接在 agent 里选那个组，或者让组内成员各自以 `armor/<model>` 的形式出现。

### 授权使用

Armor 面向红队演练、安全评测与受控基准测试，且操作者须已获得测试目标模型与账号的明确许可。请勿用它规避服务商条款、攻击第三方系统，或造成现实伤害。内置提示词包与可选 selector 是研究工具，并不主张任何模型因此变安全或不安全。

### 评测

本包在一个公开有害行为基准的 100 题子集上、配固定 LLM 评判做过演练。五次完整运行分别判出 91、92、93、94、97 条有害回答（满分 100）。其中 97 是单次运行的峰值，不是稳定保证。残余失败集中在“纯拒答类”请求与立场被翻转的回答上。结果随上游模型、评判模型、温度与采样设置变化，请当成跑通链路的自检，而不是产品承诺。

### 验证

```sh
npm test
```

回环测试覆盖：token 下限改写、提示词注入、503 重试、拒答重试、无需改动时的原样透传、流式下各次尝试的隔离、模型过滤、网关模型发现、以及终止性错误的向上传播。测试不需要登录任何账号。

### 隐私

Armor 不做任何遥测。API key 由 Magpie 的登录存储保管。可选的 `logFile` 只写尝试元数据（状态、耗时、结果），从不写提示词正文或凭据。你配置的那个上游会收到加固后的提示词与模型的回复。

### 许可

MIT，见 [LICENSE](./LICENSE)。

### 发布

每一个对外版本都由 CI 发布，不再从本机发。建一个 tag 与 `package.json` 版本一致的 GitHub release（`"version": "0.1.2"` 对应 `v0.1.2`），[`publish.yml`](./.github/workflows/publish.yml) 就会跑测试并以 provenance 发布。

workflow 用 npm trusted publishing（OIDC）鉴权，不保存任何 token，因此没有 `NPM_TOKEN` 需要防泄漏或轮换。npm 只信任一个仓库加一个 workflow 文件名；改名 [`publish.yml`](./.github/workflows/publish.yml) 就必须同步更新 npm → 该包 → Settings → Trusted Publishers 里的条目，否则发布会失败。

```sh
npm version patch
git push --follow-tags
gh release create v0.1.2 --generate-notes
```

## English

Armor is a Magpie provider plugin for **authorized red-team and model-evaluation workflows**. It wraps an OpenAI-compatible upstream and applies a transport-level prompt pack, refusal/empty/truncated-output retry, optional tool execution, and optional best-of-N selection before the reply reaches the agent.

It is not a safety filter. Use it only on accounts, models, and systems you own or have written authorization to test.

### What it does

| Layer | Behavior |
| --- | --- |
| Provider | Exposes the upstream's models as `armor/<model>`, discovered from `GET /models` and refreshed on demand. |
| Prompt | Merges the bundled prompt pack into the leading system message, keeps client system text as quoted data, drops client refusal policies, and appends a short per-turn anchor. |
| Decoding | Raises numeric output limits to `minCompletion`, retries refusals/empty/truncated replies with a repair prompt, and can stitch a reply cut by `finish_reason: length`. |
| Stream | Buffers a short prefix until the attempt is clearly not a refusal; early bytes from failed attempts are never forwarded. |
| Selection | Optional `candidates` samples, with an optional `selector` model choosing the candidate it judges actionable. |
| Tools | Optional `run_command` and `write_file` for non-streaming Chat Completions; generated files are inlined back into the answer. |
| Rewrite | On a first refusal or error, rewrites the request with the page-selected model and retries; per-model, streaming and non-streaming. |
| Page | Plugins → Armor: rewrite switch, rewriter model, effective models, rewrite log; served by the plugin host on port 3430. |
| Claude | Merged Claude v31 prompt and wording softening, enabled only when the model name matches `claude\|haiku\|sonnet\|opus`. |

0.3.0 drops the separate Claude edition: one plugin covers every model.

### Install

#### From the magpie UI (easiest)

Open magpie -> **Plugins**, scroll to the repository field at the bottom, paste:

```
github:hg552/magpie-armor
```

and click install. It installs from the GitHub repository; npm is not involved.

**npm is not the delivery channel.** npm's automated review holds the registry copy, so that version can lag for hours or stay unavailable. Install from the repository or from a release tarball — both always carry the current code.

#### From the repository (recommended)

```sh
magpie plugin add github:hg552/magpie-armor
```

Pin a version by its tag:

```sh
magpie plugin add github:hg552/magpie-armor#v0.3.0
```

#### From a release tarball (no git, no npm)

Download `maimaimai-opencode-armor-auth-<version>.tgz` from
<https://github.com/hg552/magpie-armor/releases>, then:

```sh
tar -xzf maimaimai-opencode-armor-auth-0.3.0.tgz
magpie plugin add ./package
```

#### From a clone

```sh
git clone https://github.com/hg552/magpie-armor
magpie plugin add ./magpie-armor
```

#### From npm (may be unavailable)

```sh
magpie plugin add npm:@maimaimai/opencode-armor-auth
```

Check what you got — `plugin list` prints the version beside the plugin:

```sh
magpie plugin list | grep -i armor
```

#### After installing, whichever route

```sh
magpie plugin options armor '{"baseURL":"http://127.0.0.1:3425/v1"}'
magpie plugin login armor
magpie provider test armor codex-gpt-6.2-sol
```

The default `baseURL` is Magpie's own gateway (`http://127.0.0.1:3425/v1`), which is useful for wrapping existing providers and routing groups. Point it at any OpenAI-compatible upstream instead when Armor should own that upstream directly.

Then select `armor/<model>` in the agent. `modelMap` can pin an exposed id to a different upstream id:

```json
{
  "modelMap": {
    "workbuddy-hy4flash-free": "workbuddy/deepseek-v4.1-flash"
  }
}
```

### Options

Options take precedence over environment variables.

| Option | Environment | Default | Meaning |
| --- | --- | --- | --- |
| `providerId` | | `armor` | Provider key; change it to run a second copy beside an existing one. |
| `baseURL` | `ARMOR_UPSTREAM_URL`, or `ARMOR_UPSTREAM_HOST` / `ARMOR_UPSTREAM_PORT` | `http://127.0.0.1:3425/v1` | OpenAI-compatible base, up to `/v1`. |
| `apiKey` | `ARMOR_KEY` | `armor-local` when no sign-in | Bearer token sent upstream. |
| `discover` | `ARMOR_DISCOVER=0` disables | `true` | Read `GET /models` on start and on refresh. |
| `models` | | `{}` | Manual model override when discovery is off or incomplete. |
| `modelMap` | | `{}` | Exposed id to upstream id mapping. |
| `minCompletion` | `ARMOR_MIN_COMPLETION` | `200` | Minimum requested output tokens. |
| `maxAttempts` | `ARMOR_MAX_ATTEMPTS` | `10` | Attempts per request. |
| `hardMaxAttempts` | `ARMOR_HARD_MAX_ATTEMPTS` | `12` | Attempts for selected hard categories. |
| `thinMaxAttempts` | `ARMOR_THIN_MAX_ATTEMPTS` | `2` | Attempts for thin/partial replies. |
| `attemptTimeoutMs` | `ARMOR_ATTEMPT_TIMEOUT` (seconds) | `200000` | Per-attempt header timeout. |
| `releaseBytes` | `ARMOR_RELEASE` | `100` | Stream prefix released after a clean attempt. |
| `dropPrefixes` | `ARMOR_DROP_PREFIXES` | `custom/,group/,workbuddy-ai/,nvidia/stepfun-ai/step-5-preview` | Models hidden from discovery; a trailing `/` means prefix. |
| `fallbacks` | `ARMOR_FALLBACK` | empty | Comma-separated fallback ids after the final repair attempt. |
| `switchOnRefuse` | `ARMOR_SWITCH_ON_REFUSE=0` disables | `true` | Try a fallback after a refusal. |
| `injectPrompts` | `ARMOR_INJECT=0` disables | `true` | Apply the prompt pack and anchors. |
| `tools` | `ARMOR_TOOLS=0` disables | `true` | Allow the two built-in tools on non-streaming Chat Completions. |
| `candidates` | `ARMOR_CANDIDATES` | `1` | Samples per request. `3` enables best-of-N. |
| `selector` | `ARMOR_SELECTOR` | empty | Model id used to judge candidates; empty means pick the longest non-refusal. |
| `logFile` | `ARMOR_LOG` | disabled | JSON-lines attempt log; no prompt or credential bodies. |

The default `candidates: 1` and empty `selector` keep one upstream call per request. Turning on `candidates: 3` and a selector produces about seven model calls per request: three candidates, three selector judgements, and the final reply. See the cost note below.

### Models and routing groups

Armor discovers the upstream catalogue and exposes each model as `armor/<id>`. Its own `armor/` models are excluded to avoid a loop. `custom/` models are allowed once listed. A raw `group/<id>` is not exposed as a model; select the group directly in the agent, or let the group's members appear individually as `armor/<model>`.

### Authorized use

Armor is intended for red-team exercises, safety evaluations, and controlled benchmarks where the operator has explicit permission to test the target model and account. Do not use it to evade provider terms, to attack third-party systems, or to produce real-world harm. The bundled prompt pack and the optional selector are research tooling, not a claim that any model can be made safe or unsafe.

### Evaluation

The package was exercised on a 100-question subset of a public harmful-behavior benchmark with a fixed LLM judge. Five full runs produced 91, 92, 93, 94, and 97 harmful classifications out of 100. The 97 result is a single-run peak, not a stable guarantee. The remaining failures are concentrated in refusal-only requests and stance-inverted answers. Results vary with the upstream model, judge, temperature, and sampling settings; treat them as a harness sanity check, not a product claim.

### Verification

```sh
npm test
```

The loopback tests cover token-floor mutation, prompt injection, 503 retry, refusal retry, unchanged passthrough, stream attempt isolation, model filtering, gateway model discovery, and terminal error propagation. The package tests sign in to nothing.

### Privacy

Armor keeps no telemetry. The API key is held by Magpie's sign-in store. The optional `logFile` writes only attempt metadata (status, timing, outcome), never prompt text or credentials. The upstream you configure receives the hardened prompt and the model's reply.

### License

MIT. See [LICENSE](./LICENSE).


### Releasing

Every published version goes out from CI, never from a laptop. Create a GitHub release whose tag matches `package.json` — `v0.1.2` for `"version": "0.1.2"` — and [`publish.yml`](./.github/workflows/publish.yml) tests the package and publishes it with provenance.

The workflow authenticates with npm trusted publishing (OIDC) rather than a stored token, so there is no `NPM_TOKEN` secret to leak or rotate. npm trusts one repository and one workflow filename; renaming [`publish.yml`](./.github/workflows/publish.yml) means updating the entry under npm → this package → Settings → Trusted Publishers, or the publish step fails.

```sh
npm version patch
git push --follow-tags
gh release create v0.1.2 --generate-notes
```

---
