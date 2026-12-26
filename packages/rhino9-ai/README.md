# Magpie-Rhino 1.0.0

Official Magpie Marketplace agent descriptor for **MikiRhino (Rhino 8.20+ and Rhino 9)**. The retained package name is `@magpie-community/agent-rhino9-ai` and Agent ID is `rhino9-ai`.

**MikiRhino（Rhino 8.20+ 与 Rhino 9）的官方 Magpie 插件市场 Agent 描述包。** 市场包名 `@magpie-community/agent-rhino9-ai` 与 Agent ID `rhino9-ai` 保持不变。

Version 1.0.0 replaces the legacy Rhino 9-only RhinoAI panel, Agent loop, OpenBIM copy and offline IFC runtime with a pure zero-dependency agent descriptor that syncs Magpie models, custom routing groups and gateway credentials to MikiRhino.

1.0.0 版本已彻底移除旧版 RhinoAI 适配、Agent 循环、OpenBIM 副本与离线 IFC 运行时，精简为纯零依赖的 Magpie Agent 描述包，将模型、自定义路由组与网关凭据同步给 MikiRhino。

## Two-step installation / 两步安装

1. In Rhino **PackageManager**, install the Yak package **miki-rhino**, then restart Rhino (or install from [MikiRhino Releases](https://github.com/mikidaren/MikiRhino/releases)).
2. Install **Magpie-Rhino** from Magpie's Plugins page, connect a model or custom routing group on Magpie's Agents page, and open the **MikiRhino** panel in Rhino.

The former `RhinoAI` panel and `_MCPStart` command are no longer needed. For the standalone `miki-rhino-mcp` Stdio bridge & `--doctor` CLI, see [mikidaren/Magpie-Rhino](https://github.com/mikidaren/Magpie-Rhino).

## Configuration / 配置说明

Magpie checks `~/.config/miki-rhino` and writes connection credentials plus the exact selected `model` (including `provider/model/x`, `group/smart-split`, and `auto/balanced`) to `~/.config/miki-rhino/magpie-connection.json`. Disconnecting in Magpie clears the managed keys.

License / 许可证：[MIT](https://github.com/mikidaren/Magpie-Rhino/blob/main/LICENSE).
