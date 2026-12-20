# magpie-plugin-sculta

A [Magpie](https://github.com/yetone/magpie) tools plugin that exposes the
[Sculta](https://github.com/wrong-nebula/sculta) MCP server: watertight 3D
modeling, inspection, checkpoints and export from one Sculta-Pipe scene.

## Install

In Magpie: **Plugins → search `sculta` under "Unofficial, on GitHub"**, or:

```bash
magpie plugin add github:Jasper1277/magpie-plugin-sculta
```

The plugin needs Node.js with `npx` and network access the first time it runs
(it starts `npx -y -p sculta-3d sculta-mcp`). No API key is required.

## Tools

| Tool | What it does |
| --- | --- |
| `sculta_eval` | Run Sculta-Pipe code (`strict=true` by default); `out` exports files, `.png` returns an inline render. |
| `sculta_inspect` | Inspect the scene, a part, or lint findings (`deform`, `curves`, `uv`, `normals`, `remesh`, `scene`, `lint`). |
| `sculta_tx` | Scene transactions: `checkpoint`, `rollback`, `undo`, `reset` (optional `tag`). |
| `sculta_export` | Export the current scene or part to `.glb`, `.stl`, `.obj`, `.step`, `.3mf`, `.svg`, `.png`. |

Sculta's default unit is meters. To work in millimeters, start the script with
`units("mm")` (car models, mechanical parts, etc.).

## Development

```bash
node --test
```

The plugin is a thin proxy: `sculta-mcp.mjs` starts `sculta-mcp` over stdio,
does the MCP handshake and forwards each tool call, so scene state and
checkpoints persist across calls. Tool descriptions and schemas live in
`tools.json`, taken from Sculta's `tools/list`.

## License

MIT
