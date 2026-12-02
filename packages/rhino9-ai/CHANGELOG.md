# Changelog

## 1.0.0 (2026-12-02)

- Rebuilt as a zero-dependency thin bridge to **MikiRhino** for **Rhino 8.20+ and Rhino 9** (replacing the legacy Rhino 9-only RhinoAI panel and offline IFC bundle).
- Updated detection directory to `~/.config/miki-rhino` and connection config to `~/.config/miki-rhino/magpie-connection.json`; `connect()` now returns normalized `{ baseUrl, gatewayUrl, apiKey }` while preserving custom routing group IDs unchanged.
- Added hardened native MCP Streamable HTTP (`2025-03-26`) bridge (`miki-bridge.mjs`) and Stdio proxy/doctor CLI (`miki-rhino-mcp`) with loopback/ACL/symlink checks, token redaction, and no silent write retries.
