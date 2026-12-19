# @magpie-community/tools-dialog-pet

A chibi pet that lives on the top-right edge of [Alma](https://usemagpie.ai)'s chat composer:
it types while your agents work, hides when Alma isn't in the foreground, and reacts when you
call its tools. Windows only (named pipe + WinForms overlay).

![dialog pet](demo.png)

## What you get

- **Always there when you work** — the pet appears whenever Alma is the foreground window and
  plays its 32-frame typing animation while a turn runs; it sits idle otherwise.
- **Interactive** — click it (reaction), drag it anywhere (position is remembered relative to
  the input box, per-DPI), double-click it (full dance).
- **Tool calls for every agent** — six tools through magpie's MCP server:
  `pet_react` (happy / surprise / think / celebrate), `pet_dance`, `pet_move`,
  `pet_reset`, `pet_hide`, `pet_show`.
- **Self-setup** — on first use the companion overlay starts itself and pulls its 32 sprite
  frames out of your local Alma install, so nothing from Alma ships in this package.

## How it works

`face-overlay.exe` (compiled from `pet/FaceOverlay.cs`, MIT) is a per-pixel-alpha layered
window. It finds Alma's composer via UI Automation, positions itself by pixel offsets from
the composer's right/top edges (DPI-aware), and watches the window title to tell working
from idle. Commands arrive over the named pipe `\\.\pipe\alma-dialog-pet`; this package's
tools are just a thin client for that pipe (and start the exe if it isn't running).

The sprite frames come from **your own Alma installation** — on first launch the exe
extracts them from the local `alma.*.wasm.gz`, so Alma's built-in art never ships in this
package. If extraction can't find your Alma, set `ALMA_WEB_DIR` to Alma's
`alma-server/resources/web` folder and restart the pet.

## Setup

1. Install the plugin: `magpie plugin add @magpie-community/tools-dialog-pet`
   (the bundled `pet/face-overlay.exe` is used automatically on the first tool call).
2. Optional, to compile the overlay yourself: run `pet/build.cmd` (.NET Framework 4 csc).
3. Optional autostart: put a one-line `.vbs` that runs `pet\face-overlay.exe` into your
   Startup folder (`Win+R` → `shell:startup`).

Everything is per-user and per-machine; nothing is installed system-wide, and uninstalling
is deleting the folder.

## Requirements

- Windows 10/11, [Alma](https://usemagpie.ai) desktop installed (the pet reads its window
  title and extracts its sprite from the local install)
- .NET Framework 4 only if you want to rebuild the exe yourself

## Tools

| Tool | Effect |
|---|---|
| `pet_react {emotion}` | `happy` (eyes-closed smile), `surprise` (wide eyes + sweat drop), `think` (typing + idea spark), `celebrate` (smile + spark bounce) |
| `pet_dance` | Full 32-frame animation once |
| `pet_move {corner}` | `top-right` (default), `top-left`, `bottom-right`, `bottom-left`, `center` |
| `pet_reset` | Back to the default spot |
| `pet_hide` / `pet_show` | Hide / bring back |

## License

MIT — see LICENSE. The sprite frames are extracted from your own Alma installation at
runtime and are not distributed with this package.
