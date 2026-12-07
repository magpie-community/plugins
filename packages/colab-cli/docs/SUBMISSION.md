# Magpie community submission checklist / 社区提交清单

The implementation can be reviewed locally. A community submission, package publication or remote push needs a separate explicit operator instruction. Do not publish from this checklist automatically.

实现可在本地审阅。本清单不授权远端 push、npm 发布或向社区提交；这些动作需要另外明确指示。

## Completed locally / 已在本地完成

- [x] Initialize Git, initial commit, repo-local development identity, feature branch.
- [x] Check actual `magpie --help`, `magpie plugin --help`, version and public plugin specification.
- [x] One v1 factory export, consistent `main`/`exports`, installable local package folder.
- [x] `magpie-plugin` and `opencode-plugin` keywords, bilingual summary, existing icon and MIT license.
- [x] Explicit account directory isolation with ADC; no Google credentials embedded in options.
- [x] CU credit windows through `auth.usage`, empty model catalog, JSON Schema tool definitions.
- [x] Ordered/sticky routing, finite failover, cooldown, recovery, stale state and bounded events.
- [x] Disabled execution default, existing-session-only execution and explicit replay permission.
- [x] Mock unit tests, subprocess tests and optional real-Magpie/fake-Colab host smoke.
- [x] English/Chinese READMEs, research evidence and compatibility boundaries.

## Before a public submission / 对外提交前

- [ ] Replace the repo-local development identity for future commits. Decide whether to rewrite existing development authors; do not rewrite shared history automatically.
- [ ] Confirm ownership, MIT licensing and the package name; add the final public `repository`, `homepage` and `bugs` URLs. This local repository has no invented remote URL.
- [ ] Review the current [official plugin documentation](https://usemagpie.ai/docs/plugins) and [community repository](https://github.com/magpie-community/plugins) again for changed conventions.
- [ ] Choose standalone npm distribution or a contribution under `magpie-community/plugins/packages/<name>`. For the monorepo, adapt its current package scope, directory and registry metadata.
- [ ] If using the community scope, obtain maintainer approval; do not claim ownership of `@magpie-community` locally.
- [ ] Pin an actual released Colab CLI version after an operator-approved non-GPU acceptance check. The current pinned source SHA is not evidence of a live installed CLI version.
- [ ] With explicit permission, check two real isolated accounts' CU readings and an existing-session idempotent execution. Confirm Google account identity manually, without exposing credentials.
- [ ] With separate explicit permission, perform any test requiring runtime allocation; do not provision GPU/TPU resources as part of normal validation.
- [ ] Confirm the human-readable `usage` format and actual auth/quota stderr against the selected release; add redacted fixtures if upstream changes.
- [ ] Re-run `npm test`, `npm run check`, `npm run test:coverage`, `npm run test:magpie` and `npm pack --dry-run`.
- [ ] Check the package archive contains only source, examples, license and docs; exclude all local account/config/environment data.
- [ ] Review memory-only cooldown behavior, process boundaries, tool access controls, account ordering and replay semantics in the submission description.
- [ ] Add release notes and bump the version for the chosen release.
- [ ] Only after authorization: push the branch, open the community PR or publish the npm package, and add its install entry to the current community plugin catalog.

## Suggested submission description / 建议提交描述

> Add a multi-account Google Colab CLI compute-tool and native console page plugin (`magpie.page`, default port `17865`) with zero runtime dependencies. It combines:
> 1. Isolated per-account ADC/OAuth2 profiles, per-account CU credit reporting (`auth.usage`, zero chat models), and ordered/sticky/highest-CU failover with cooldown and explicit `replaySafe` replay gating (`allowExecution: false` by default).
> 2. An opt-in standalone & Magpie-embedded multi-account Colab Console (`autoStartConsole: false` and `enableConsoleTools: false` by default) featuring direct Colab tunnel monitoring (`/tun/m/*`), Jupyter Proxy live RAM/VRAM & idle countdown, 4-minute dual-state WebSocket keepalive, `auto` highest-CU GPU sniper with 429 exponential backoff, zero-dependency HTTP/HTTPS/SOCKS5 + WebSocket no-TUN proxy engine, and `bridge.json`-decoupled Stdio MCP support.
>
> **Credits & Acknowledgments:** Special thanks to [`cyscjl/agy-colab-panel`](https://github.com/cyscjl/agy-colab-panel) (MIT License). `src/console/proxy.mjs` and `src/console/proxy-detect.mjs` are ported and adapted from `cyscjl/agy-colab-panel` (see `NOTICE`), and the console's dual-state WebSocket keepalive, Jupyter Proxy real-time monitoring, GPU sniper 429 exponential backoff, and `bridge.json` MCP decoupling are directly inspired by its design.

Include the measured test results from `docs/VALIDATION.md`, exact Magpie version and upstream source/release compatibility target. Do not claim a real GPU or live-Google test that was not performed.
