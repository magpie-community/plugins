# @magpie-community/page-contributors

Bring Magpie's official **Contributors Wall** (`usemagpie.ai/docs/contributors`) directly inside Magpie's window as an optional page plugin.

## Features

- **Interactive Magpie bird replay** — watch every credited contributor arrive release by release to form the magpie bird, with timeline scrubbing, synthesized chime sound, and fullscreen mode.
- **Native trackpad & mouse controls** — MacBook trackpad two-finger free 2D pan and pinch zoom, mouse wheel zoom about cursor, left/middle drag pan, and double-click / `0` to reset camera.
- **Portraits kept on this computer** — every face is asked for as the page opens, small ones first, and kept in the plugin's cache for a week; the full-size ones load only once you zoom in.
- **Virtualized searchable wall** — ordered by most contributions, newest contribution or A to Z (kept across versions), instant search across all contributors, "In the bird" highlight jump, expandable per-release details, and a click on someone's picture shows it large (anyone without one is found in the bird).
- **Zero idle overhead when uninstalled** — install on demand from Magpie's Plugins page; works on both desktop and Docker (`magpie web`) with local ETag caching and wallpaper translucency support.

## Options

| Option | Default | Description |
| --- | --- | --- |
| `port` | `3498` | Local loopback port (`127.0.0.1`) for the page's HTTP service. |
| `siteUrl` | `https://usemagpie.ai` | Base URL for the read-only `/contributors/*` JSON feeds. |
