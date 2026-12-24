# Provider Hosted Tools

[![CI](https://github.com/niheaven/magpie-hosted-tools/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/niheaven/magpie-hosted-tools/actions/workflows/ci.yml)
[![Version](https://img.shields.io/github/package-json/v/niheaven/magpie-hosted-tools/main?label=version)](CHANGELOG.md)

English | [中文](README.zh-CN.md)

Provider Hosted Tools adds tools that model providers run for [Magpie](https://usemagpie.ai) clients. When the client already supplies tools, the plugin adds missing ones and the model decides whether to use them.

## Install

```sh
magpie plugin add github:niheaven/magpie-hosted-tools
```

The plugin uses your existing Magpie provider connections and needs no extra setup. Turn **Provider Hosted Tools** on or off in Magpie’s plugin list.

## Supported providers and models

| Provider | Model families | Tools added |
| --- | --- | --- |
| Bailian Token Plan | `auto`, Qwen 4 (Max, 35B-A3B), 3.8 (Max, Flash), 3.7 Plus and 3.6 (Plus, Flash) | Web search, page extraction, code execution, image search and reverse image search |
| Bailian Token Plan | Qwen 3.7 Max, GLM 5.4, Kimi K3.1 Pro, DeepSeek V4 Flash (0731) and V4.1 Flash (1017, 1214) | Web search, page extraction and code execution |
| Bailian Token Plan | GLM 5.2 and DeepSeek V4 Pro (including 0813) | Web search and page extraction |
| Bailian Token Plan | GLM 5.3 and undated DeepSeek V4.1 Flash | Web search |
| MiniMax China | MiniMax M4 and DeepSeek Flash | Web search |
| ChatGPT / Codex | All models available through the Codex subscription | Web search |

The Bailian rows cover the [personal](https://help.aliyun.com/zh/model-studio/token-plan-personal-overview) and [team](https://help.aliyun.com/zh/model-studio/token-plan-team-overview) plans. Only the team plan lists Qwen 3.6 Plus and Kimi K3.1 Pro. Reverse image search requires an image in the input.

Tool calls may incur additional charges and send queries or images to a service provider.

[Changelog](CHANGELOG.md) · [MIT license](LICENSE)
