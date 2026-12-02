# Changelog

## 1.0.0 (2026-12-02)

- Rebuilt as a zero-dependency Magpie Marketplace agent descriptor connecting Magpie to **MikiRhino** for **Rhino 8.20+ and Rhino 9** (replacing the legacy Rhino 9-only RhinoAI panel and offline IFC bundle).
- Updated detection directory to `~/.config/miki-rhino` and connection config to `~/.config/miki-rhino/magpie-connection.json`; `connect()` returns normalized `{ baseUrl, gatewayUrl, apiKey }` while preserving custom routing group IDs unchanged.
- Standalone native MCP Streamable HTTP (`2025-03-26`) bridge and `miki-rhino-mcp` Stdio CLI are distributed in `https://github.com/mikidaren/Magpie-Rhino`, keeping this marketplace package pure agent-only (no `main` or `exports` host entry).
