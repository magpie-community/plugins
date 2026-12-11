# Magpie Model Audit · 模型一致性巡检

A local Magpie dashboard for repeatable comparisons of model output distributions.
本地运行的 Magpie 页面插件，用一致的采样条件比较两个模型端点的输出分布。

**No model pairs are enabled by default. Notifications and automatic provider disabling are off.**
**默认不配置模型对；告警和自动停用均关闭。**

## English

### What it measures

The Python runner calls the original `whichmodel.equality.mmd_test`, pinned to
`1fb4ffce978ec10a2fe7467004d74d6dc0079983` (MIT). This is a two-sample MMD
equality-of-distributions test, not a proof of statistical equivalence. It uses
whichmodel's 25 public neutral prompts, normalization, first-50-character Hamming
kernel, and 1,000 label permutations. Generated samples stay in memory; logs contain
statistics, response IDs, routes and usage, never prompt or response bodies.

A small p-value is evidence of an output-distribution difference under the sampled
conditions. It does **not** identify a replacement model, prove intentional mixing,
measure a mixing percentage, or rule out parameter/version/quantization differences.
A non-significant result does **not** authenticate model identity or establish
equivalence. Run A/A calibration before interpreting production comparisons.

Both sides use the same prompts, temperature, top_p, max_tokens and thinking options.
Retries and automatic parameter downgrades are disabled. Providers may interpret
thinking and token limits differently; identical request fields cannot prove identical
internal execution. Unsupported parameters make the run invalid rather than being
silently removed.

All model requests go through the configured Magpie gateway. A short-lived,
model-restricted gateway credential is issued by the Magpie CLI and revoked afterward.
The runner correlates each response ID with Magpie's usage log and checks provider,
requested/sent/served model, status and effort. Missing or mismatched routing evidence
makes the result invalid. A response's self-reported model name alone is insufficient.
This verifies Magpie routing, not the internals of an upstream provider.

### Requirements and installation

- Magpie with page-service support and `gateway-key issue/remove` CLI commands.
- Bun available in PATH for standalone preview/tests; Magpie supplies its plugin host.
- Python 3.11+; Python 3.12 is the tested and recommended interpreter.
- Access to the same Magpie usage log that records gateway requests. Remote gateways
  need a locally accessible matching log; without it results are invalid.

Clone this repository, enter its directory, and use a Python 3.12 interpreter:

```sh
git clone https://github.com/OWNER/magpie-model-audit.git
cd magpie-model-audit
python -m venv .venv
```

Windows PowerShell:

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements.lock.txt
magpie plugin add .
magpie plugin on .
```

macOS/Linux:

```sh
.venv/bin/python -m pip install -r requirements.lock.txt
magpie plugin add .
magpie plugin on .
```

Use Magpie's official plugin manager for installation and activation. Discover's
GitHub/npm installation also needs the Python dependencies: create `.venv` in the
installed package directory, or point `MAGPIE_MODEL_AUDIT_PYTHON` at a separate
prepared environment. This release does not download Python or install packages
automatically. Runtime data is stored in the package's writable `data/` directory;
preserve it when updating if history is needed.

Open **Model Audit / 模型一致性巡检** in Magpie, or preview with `bun run start`.
The local page normally listens on `127.0.0.1:3499`. Configure model pairs before
clicking Run. No real requests are made simply by installing the default empty setup.

### Configuration

Edit the page or `data/settings.json`. The page exposes JSON editors for pairs,
sampling and notifications. Providers/models are user choices; this example uses
placeholder identifiers, not enabled defaults:

```json
{
  "gatewayUrl": "http://127.0.0.1:3425/v1",
  "magpieCli": "magpie",
  "usageFile": "",
  "modelPairs": [{"model":"candidate/example-model","reference":"reference/example-model"}],
  "intervalHours": 24,
  "jitterMinutes": 60,
  "dailyRequestLimit": 4000,
  "alpha": 0.01,
  "autoDisable": false,
  "consecutiveRequired": 2,
  "sampling": {"temperature":1,"topP":1,"maxTokens":96,"reasoningEffort":"low","thinking":true},
  "notifications": {"type":"none","url":"","secretEnv":""}
}
```

An empty `usageFile` selects Magpie's standard `~/.config/magpie/usage.jsonl`.
Use `magpieCli` to select an official CLI executable if `magpie` is not in PATH.
Settings contain no credentials. Use endpoints without credentials embedded in URLs.

| Setting | Default / behavior |
| --- | --- |
| Schedule | Every 24 hours plus a random 0–60 minute offset; manual runs use the same lock/budget. |
| Daily requests | 4,000 max, configurable down to 0; uses the host's local calendar day. A pair needs 500 available requests. |
| Significance | `alpha=0.01`; route-invalid runs never count as significant. |
| Auto disable | Off; when enabled, 2 consecutive valid significant results for the same comparison call `magpie provider off <candidate-provider>`. This disables the **whole provider**, including other models. Invalid/non-significant runs and changed comparison parameters break the streak. No auto re-enable. |
| Alerts | Optional; per-candidate-model 6-hour cooldown. No prompt/response text in notifications. |

Optional notifications:

```json
{"type":"bark","url":"https://api.day.app/push","secretEnv":"MODEL_AUDIT_BARK_KEY"}
```

or:

```json
{"type":"webhook","url":"https://example.invalid/model-audit","secretEnv":"MODEL_AUDIT_WEBHOOK_TOKEN"}
```

Populate the named environment variable securely in the environment inherited by the
Magpie host. Bark receives `device_key` in the POST JSON. Generic webhooks receive
`{title,body,group}` JSON and, when configured, `Authorization: Bearer <environment value>`.
An unauthenticated webhook can leave `secretEnv` empty. Secrets are read at send time,
never saved to settings/history, and errors never include raw exceptions or response
bodies. Missing secrets/non-2xx responses are recorded as notification failures. HTTP
redirects are not followed. No local relay or notification account is required.

Environment overrides:

- `MAGPIE_MODEL_AUDIT_PYTHON`: prepared Python executable.
- `MAGPIE_MODEL_AUDIT_PORT`: production page port. If changing Magpie's plugin port
  option, set this to the same value; other mapped ports serve the page without a scheduler.
- `MAGPIE_MODEL_AUDIT_MODE=no-scheduler`: standalone preview without scheduled work.
- `MAGPIE_MODEL_AUDIT_LEGACY_DIR`: optional directory containing `state.json` and
  `log.jsonl` from another tokenizer monitor. It is read-only and disabled by default.

### Requests and token estimate

For **P pairs**, one normal run sends **500 × P requests** (25 prompts × 10 samples
× 2 sides). `python audit.py calibrate` runs two reference-vs-itself comparisons per
configured pair: **1,000 × P requests**. No model requests are retried by this runner.

If average billed input is I and average output is O tokens, budget about
`500 × P × (I + O)` tokens per normal run. At the default requested 96 output tokens,
the nominal output component is `48,000 × P`, before provider-specific reasoning-token
accounting. This is an estimate, **not a hard token/spending ceiling**. Configure a
Magpie key/provider budget for monetary limits and inspect actual usage. Providers or
Magpie may perform internal retries that this request ledger cannot observe.

### Tests without paid APIs

After installing the pinned dependencies:

```sh
python -m unittest -v test_audit test_smoke
bun test service.test.js
bun run test:smoke
```

Use the `.venv` Python executable (activate it first, or set
`MAGPIE_MODEL_AUDIT_PYTHON` for `test:smoke`). The smoke tests use temporary files,
synthetic samples, a local stub gateway and a stub CLI. They never contact a provider,
send an alert, disable a real provider or change Magpie's installation.

### Publishing

See [MARKETPLACE.md](MARKETPLACE.md) for official Discover routes and source links,
and [RELEASE_PLAN.md](RELEASE_PLAN.md) for a review-only command plan. A GitHub
`magpie-plugin` topic is separate from npm keywords. Listing an
independent package requires a published npm `latest` first. The manifest is currently
`private:true` to prevent accidental npm publication; remove that flag only after
approving npm publication and confirming package-name ownership.

MIT. See [LICENSE](LICENSE), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), and the
retained [whichmodel license](third_party/whichmodel-LICENSE).

## 中文

### 原理与结论边界

插件直接调用固定提交的 whichmodel `mmd_test`，只运行 equality，不重写 MMD。
它使用 25 个公开中性提示词、每边每题 10 个样本、前 50 字符 Hamming 核和 1000 次标签置换。
这里的 equality 是“双样本等分布检验”，**不能据此证明统计等价或模型身份**。
小 p 值表示本轮条件下存在分布差异证据，无法确认替换模型、掺用比例或主观意图；
版本、推理实现、量化和参数解释也可能造成差异。p 值不显著也不能证明没有掺模型。
建议先用“参照端点和自己比较”的 A/A 校准，再解读正式结果。

两边提示词和采样参数完全相同，禁用客户端重试与参数自动降级。
不同供应商对推理 token 和输出长度的语义仍可能不同，插件不能证明内部实现一致。
每次通过 Magpie 临时限模型令牌发请求，结束后撤销；按用量日志逐条核对 response_id、
provider、requested/sent/served 模型、状态和 effort。核对失败则本轮无效，不能告警或累计停用。
这些证据确认 Magpie 的实际路由，不能证明上游内部用了什么权重。

### 安装与配置

需要 Magpie、Python 3.11+（推荐并已验证 3.12）；独立预览和测试需要 Bun。
按上方安装命令克隆仓库，在包目录建立 `.venv`、安装锁定依赖，再通过 **Magpie 正式 CLI**
执行 `plugin add` 和 `plugin on`。市场安装同样需要准备 Python 环境；不会自动下载解释器。
打开“模型一致性巡检”页面后填写模型对，默认空配置不会发送模型请求。

可在页面或 `data/settings.json` 设置任意 `provider/model` 对。可选的实际模型示例为：

```json
[
  {"model":"deeprelay/deepseek-v4.1-flash","reference":"siliconflow/deepseek-ai/DeepSeek-V4.1-Flash"},
  {"model":"deeprelay/glm-5.3-flash","reference":"siliconflow/zai-org/GLM-5.3-Flash"}
]
```

示例不是默认值，代码不内置这些提供商。所有端点都走配置的 Magpie 网关；用量日志必须
与该网关匹配且可本地读取。`usageFile` 留空使用 Magpie 默认日志；`magpieCli` 可指定正式 CLI。
共享 `sampling` 支持 temperature、topP、maxTokens、reasoningEffort 和 thinking。
调度默认每 24 小时加 0–60 分钟随机偏移，每日最多 4000 请求，可调低或设为 0。
日界按宿主本地时区计算。数据存于包目录 `data/`，更新时如需保留历史，应保留该目录。

**自动停用默认关闭。** 开启后，同一比较连续 2 次有效且显著，才停用待测端点所属的
整个 provider，可能影响该 provider 下其他模型。无效、不显著或比较配置变化会中断连续计数，
不会自动恢复 provider。默认 α=0.01，同一待测模型 6 小时内最多告警一次。

告警可选 Bark 或通用 webhook，默认关闭，不依赖任何本机中继。
参考上方 JSON 配置，仅保存 URL 和密钥的**环境变量名**；实际密钥在发送时从环境读取，
不进设置、页面或日志。Bark 用 JSON 的 device_key，webhook 可用 Bearer 认证。
没有凭据、网络失败或非成功 HTTP 状态会记录发送失败，不回显异常或响应正文。
URL 不应包含密钥；环境变量必须由 Magpie 宿主继承。旧 tokenizer 日志仅通过
`MAGPIE_MODEL_AUDIT_LEGACY_DIR` 显式启用，只读，不改旧检测。

### 费用与验证

每轮每个模型对 500 请求；P 对共 500P。A/A 校准每个参照端点自比 2 次，共 1000P。
token 估算为 `500P ×（平均输入 token＋平均计费输出 token）`；默认 96 输出长度对应
名义输出约 48000P token，但推理 token 记账可能额外增加，**这不是费用硬上限**。
需要金额限制时请另用 Magpie 的预算能力，并查看实际用量。

测试命令见上方；测试桩只在本机临时目录运行，不访问付费接口、不发真实告警、
不停用真实 provider，也不改变已有 Magpie 插件。发行采用 MIT，第三方版权声明保留。
市场提交规则和待确认的发布命令见同目录的两份发布材料。
