# Interface research and implementation decisions

Checked on **November 23, 2026**. Only public documentation/source and local CLI help were used for research. No existing project environment file, Google credential, token, key or cookie was inspected.

## Magpie host evidence

Local commands:

```text
magpie --version       => magpie 0.1.4685
magpie --help          => provider plugins, tools, accounts, quota, routing groups
magpie plugin --help   => add <name | npm | git | path>; options; login
```

Primary specifications:

- [Writing a Magpie plugin](https://usemagpie.ai/docs/plugins): package/folder installation; OpenCode v1 factory; `config`, `auth.methods`, `auth.loader`, `auth.usage`, `tool`, options and one-minute hook deadlines.
- [Magpie community plugin repository](https://github.com/magpie-community/plugins): packaging, `magpie-plugin` discovery metadata, community contribution pattern.
- [Community GCP AI provider](https://github.com/magpie-community/plugins/blob/main/packages/gcp-ai/index.mjs): a working host-native multi-account OAuth callback, `accountId`, extra account fields, account-specific `getAuth` and usage reporting.

This package exports exactly one async factory. It has no top-level I/O, npm dependencies or install lifecycle scripts. `package.json` points `main` and `exports` at the same v1 module. A native OpenCode v2 export is not claimed; tools use the Magpie-documented JSON Schema form.

| Host surface | Implementation |
|---|---|
| `config` | Declares `colab-cli`, display name, and an empty model catalog |
| `auth.methods` | Non-network profile registration through the OAuth callback surface |
| Auth result | `accountId`, `profileId`, empty access/refresh fields and `expires: 0` |
| `auth.loader` | Explicit 501 response if a client incorrectly attempts model inference |
| `auth.usage` | Resolves only the supplied profile reference and reports CU credit balance |
| `tool.status` | Cached state or demand-driven account polling |
| `tool.execute` | Existing-session code execution with ordered/sticky failover |
| Settings | Second factory argument, set with `magpie plugin options <local-path> <json>` |
| Installation | `magpie plugin add <absolute-local-package-directory>` |

Actual local Magpie accepted the package, discovered both tools, retained two distinct profile references, and reported both fake CU windows. The test used an isolated `HOME` and synthetic account data only. Magpie suppresses subscription quotas when account discovery is disabled or `MAGPIE_NO_ACCOUNTS=1`; the optional host smoke enables ordinary loading only in its otherwise empty temporary home.

## Official Colab CLI evidence

Upstream: [googlecolab/google-colab-cli](https://github.com/googlecolab/google-colab-cli).

Pinned research commit: **`0abf82dadc2b95c02b6ab2c08b1b4d664e616fbb`**. This is a source compatibility target, not a claimed installed/released CLI version.

| Question | Primary source at the pinned commit | Result |
|---|---|---|
| Auth modes and global options | [cli.py](https://github.com/googlecolab/google-colab-cli/blob/0abf82dadc2b95c02b6ab2c08b1b4d664e616fbb/src/colab_cli/cli.py) | Global `--auth adc`, `--config` session-state path |
| Account isolation | [auth.py](https://github.com/googlecolab/google-colab-cli/blob/0abf82dadc2b95c02b6ab2c08b1b4d664e616fbb/src/colab_cli/auth.py) | OAuth uses fixed keyring service `google-colab-cli`, username `oauth_token`; ADC uses `google.auth.default` |
| CU query | [commands/usage.py](https://github.com/googlecolab/google-colab-cli/blob/0abf82dadc2b95c02b6ab2c08b1b4d664e616fbb/src/colab_cli/commands/usage.py) | `colab usage` calls `get_consumption_user_info` and renders text |
| CU format | [consumption.py](https://github.com/googlecolab/google-colab-cli/blob/0abf82dadc2b95c02b6ab2c08b1b4d664e616fbb/src/colab_cli/consumption.py) | `Current balance`, `Usage rate`, `Active assignments`; balance/rate rendered to two decimals |
| Session storage/auth defaults | [common.py](https://github.com/googlecolab/google-colab-cli/blob/0abf82dadc2b95c02b6ab2c08b1b4d664e616fbb/src/colab_cli/common.py) | Lazy credential/client access and per-session state |
| Non-file code input | [commands/execution.py](https://github.com/googlecolab/google-colab-cli/blob/0abf82dadc2b95c02b6ab2c08b1b4d664e616fbb/src/colab_cli/commands/execution.py) | `exec --session <name>` accepts non-TTY stdin |
| Runtime creation distinction | [commands/session.py](https://github.com/googlecolab/google-colab-cli/blob/0abf82dadc2b95c02b6ab2c08b1b4d664e616fbb/src/colab_cli/commands/session.py) | `new` allocates a runtime; the plugin never invokes it |
| Explicit ADC discovery | [Google Auth ADC implementation](https://github.com/googleapis/google-auth-library-python/blob/main/google/auth/_default.py) | An explicit ADC path distinct from the Cloud SDK default raises on missing files; a path equal to the SDK default instead enters a fallback-capable special case |

The source does not establish a supported named multi-account profile flag or a `usage --json` mode. Neither was invented. We isolate the supported ADC flow and parse the supported `usage` display. The plugin does not call undocumented Colab HTTP endpoints directly.

## Isolation boundary

Each process receives only a constructed environment:

- `HOME`, XDG config/cache/data directories beneath the configured profile; runtime `CLOUDSDK_CONFIG` uses `.config/gcloud-runtime`.
- `GOOGLE_APPLICATION_CREDENTIALS` explicitly beneath that profile's gcloud directory.
- Fixed locale, no-color and nonbuffered output flags; inherited `PATH` only.
- Explicit `--config <profile>/.config/colab-cli/sessions.json`.
- The profile home as `cwd`, `shell: false`, and stdin code.

No host Google ADC, API key, proxy, keyring D-Bus, Python path or Node preload variable is forwarded. Profile directory ownership, mode and symlink components are checked; credential file contents are never opened by plugin code. The profile directories and the executable installation are trusted local operator assets; this is process configuration isolation, not an OS sandbox against a malicious local executable or an attacker with write access to those directories.

The explicit ADC is `.config/gcloud/application_default_credentials.json`, different from the runtime SDK default `.config/gcloud-runtime/application_default_credentials.json`. This deliberately avoids Google Auth's equal-path special case, which can otherwise fall through to GCE metadata discovery when the SDK-default file is absent. The fake executable and a regression test enforce this separation. Operator login uses the `.config/gcloud` directory directly, with no copying or plugin-side reading of credentials.

## Routing and failure boundary

```text
unknown -> successful usage above reserve -> healthy
healthy -> CU <= reserve / quota / auth / service failure -> cooling
cooling -> deadline elapsed -> needs-probe -> successful usage -> healthy
```

The router has ordered selection, sticky success, finite attempts, per-profile probe deduplication and execution serialization. Probe revisions prevent an old usage result from erasing a newer execution failure. Errors are reduced to fixed categories; arbitrary subprocess stderr and exception messages are never included in status/events. Raw stdout is returned only for successful user-requested execution.

HTTP 401/credential failures rest for the auth cooldown; 429/resource exhaustion/insufficient CU use the quota cooldown; transient 403/5xx/network/timeouts use the general cooldown. A 403 is treated as unavailable rather than automatically claiming that credentials expired. Other execution failures stop without retrying or penalizing the account. Unknown/changed usage formats fail closed. No HTTP status is guessed from successful code stdout.

`Retry-After` in failed subprocess stderr supports seconds and HTTP dates and is bounded by `maxCooldownMs`. If CLI versions omit HTTP headers from stderr, only the configured cooldown can be applied. Authentication recovery requires operator repair and a subsequent successful probe.

State is local to one loaded plugin process and resets on restart. Model routing groups are a design analogy, not a claimed invocation path or native tool-account authorization mechanism. Replays after dispatch require an explicit idempotency assertion because CLI failure cannot establish remote nonexecution.

## Unperformed live validation

Real Google login, real Colab usage, real execution/GPU/runtime allocation, production deployment, npm publication, upstream contribution and remote Git push were not performed. Live behavior is bounded by the pinned official source contract and mock tests; an operator-approved acceptance test against an authenticated account remains a publication checklist item.
