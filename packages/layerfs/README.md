# LayerFS for Magpie (`v2.0.0` Pure Native)

Pure-native [LayerFS](https://github.com/Ephemeral-AI-Lab/layerfs) (`v2.0.0+`)
workspaces for every agent [magpie](https://usemagpie.ai) connects: instead of
each agent copying a project tree to work on it, agents share one deduplicated,
content-addressed Store (`LAYERFS_ROOT`) and work through **stable mounted
filesystem paths** or **zero-mount headless Store calls**. Forking a branch for
a parallel agent copies **no file bytes**; a checkpoint stores **only changed
FastCDC chunks**; any agent can resolve, diff, merge, read, and build on what
the others committed.

给每个 agent 的原生 LayerFS 2.0+ 工作区：多个 agent 共享一份基于 FastCDC +
BLAKE3 + zstd 的内容寻址持久历史，而不是各自复制整棵项目树。给并行 agent 开分支
不复制任何文件字节；存检查点只写变化的数据块；既可挂载稳定文件系统路径，也可无
挂载直接读写 Store。

```sh
magpie plugin add @magpie-community/tools-layerfs
magpie plugin            # lists layerfs_provision, layerfs_checkpoint, layerfs_merge, layerfs_file, ...
```

## Pure-Native Requirement (`layerfs >= 2.0.0`)

`@magpie-community/tools-layerfs` `v2.0.0` is **100% pure native LayerFS 2.0+**.
It discovers `layerfs` (`>= 2.0.0`, paired with its sibling `layerfs-daemon`)
from `options.layerfsBin`, `LAYERFS_BIN`, `~/.local/bin/layerfs`, or `PATH`.
If no `layerfs >= 2.0.0` binary is present, calls fail fast with
`LayerfsBinaryNotFoundError` — there is no legacy tree-copy or manifest
fallback.

## Tools

Served on magpie's MCP server as `layerfs_<tool>` (with a strict `<= 4,096 B`
inline response budget and lossless `0600` spill files for oversized outputs):

| Tool | What it does |
|---|---|
| `provision` | Gives the agent a mounted (`macos-host` loopback NFSv3 / Linux FUSE) or `headless` LayerFS workspace for a project branch. The first provision imports the explicit `source` directory (excluding `.git` and secret-shaped files by default); later provisions reuse the workspace without re-importing. |
| `checkpoint` | Commits the mounted workspace's state on its branch, storing only new FastCDC chunks; returns commit ID, `added` / `modified` / `deleted` counts, and byte-deduplication accounting. |
| `fork` | Forks an O(1) branch pointer at an existing checkpoint (`0` bytes copied), supporting slash and mixed-case branch names via a bijective codec. |
| `merge` | Runs a 3-way `branch merge` into a target or new branch and refreshes any open mount on the target branch, protected by mechanical **`#1749`** dirty-overlay refusal (or `autoCommitDirty: true`) and **`#1590`** nested-unit checks. |
| `publish` | Advances `main` to a branch's head as a new Layer, refusing stale bases unless `force: true` is passed deliberately. |
| `file` | Runs zero-mount headless Store operations (`read`, `stat`, `write`, `apply`, `glob`, `grep`, `diff`) directly against a branch without mounting a filesystem. |
| `restore` | Exports or restores a branch's committed tree to disk (`overwrite: true` updates an existing Git working tree while preserving `.git` metadata untouched). |
| `close` | Cooperatively unmounts a workspace (refusing dirty overlays unless `commit: true` or `discard: true`, with OS mount-wedge fallback) and optionally runs `store compact`. |
| `exec` | Runs a shell command inside a mounted workspace with `TMPDIR`, `XDG_CACHE_HOME`, and `SQLITE_SCRATCH_DIR` bound to off-mount native scratch directories, then checkpoints changes. **Disabled by default** unless opted in (`options.exec = true`, `LAYERFS_EXEC=1`, or `MAGPIE_LAYERFS_EXEC=1`). |
| `history` | Lists a branch's checkpoints, newest first, with logical tree size, newly stored bytes, and calling agent. |
| `resolve` | Resolves a project / branch / relative file path to its mounted filesystem path, head commit, size, and SHA-256 hash. |
| `status` | Reports active native `layerfs` version, package version (`2.0.0`), resolved `LAYERFS_ROOT`, Plane-0 partition, projects, branches, active mounts, and dedup ratio. |

## Store Root (`LAYERFS_ROOT`) & Mechanical `v2.0.1` Safety Invariants

- **Canonical `LAYERFS_ROOT` & Plane-0 Physical Store Separation:**
  - Explicit root override uses `options.layerfsRoot` or `LAYERFS_ROOT`.
  - Otherwise routes automatically by workspace/source path: `~/bilibili/**`
    uses `~/bilibili/local/layerfs-home` (`plane: "bili"`, `0700`), and all
    other workspaces use `~/.local/share/layerfs-portable` (`plane: "portable"`,
    `0700`).
  - Attempting to import a `~/bilibili` source into the portable Store throws
    `Plane0Violation` fail-closed.
- **`.git` & Secret Exclusion + `.lww` `.git` Guard:**
  - Imports stage an APFS CoW (`cp -cR` / `clonefile(2)`) view excluding `.git`,
    `.env*`, SSH/AWS/GnuPG directories, and private keys, and strip or refuse any
    `.lww` rule targeting `.git/**` so LWW merges never corrupt Git metadata.
- **`#1749` Dirty-Overlay Guard & Post-Merge NFSv3 Remount:**
  - Inspects `workspace status` across open mounts before `merge`, `publish`, or
    headless mutations, refusing dirty overlays unless `autoCommitDirty: true`
    checkpoints them first, and remounts open target mounts after head advances
    so stale `branch_moved` overlays never trigger silent data loss.
- **`#1590` Nested Merge-Units Guard:**
  - Rejects nested parent/child `units` prefixes that can silently drop winning
    child files in LayerFS `v2.0.1`.
- **macOS Loopback NFSv3 WAL & NFD Protections:**
  - Places `TMPDIR`, `XDG_CACHE_HOME`, and `SQLITE_SCRATCH_DIR` on native local
    APFS (`0700`) so toolchains never hit macOS NFSv3 `SQLITE_CANTOPEN (14)` on
    SQLite WAL files, and warns if `.sqlite-wal` or NFD filenames (`#1621`) are
    detected on a mount.
- **`<= 4,096 B` Lossless `0600` Spill:**
  - Any response exceeding `4,096` UTF-8 bytes writes the full JSON payload to
    `/tmp/layerfs-plugin-spill/lfs-<sha12>.json` (`0600`) and returns a compact
    summary with `spilled: true`, `byteLength`, and `spillPath`.

## Trajectory Page

The package declares the **LayerFS trajectory** (`轨迹`) page served by the
plugin host's localhost-only `page-service.mjs` (`magpie.page.service`, default
port `43717`, configurable via `pagePort`):

- **Remote & local forwarding (`magpie.page.service`):** `page/index.html`
  navigates to Magpie's authenticated service forward when opened from `magpie web`,
  a remote browser, or Docker (`#1228`), and falls back to `http://127.0.0.1:<port>/`
  on older hosts.
- **Zero-write startup & host-handover recovery:** The service starts at host
  load so frames never hang on `"Connecting…"`. When `LAYERFS_ROOT` has no
  initialized Store yet, it serves the empty state without instantiating
  `NativeBackend` or creating any directory on disk, reloading every 5 seconds
  until the first `provision` lands. Failed port binds during host handovers
  retry automatically with bounded 1–30 s backoff.
- **Loopback & framing security:** Emits no CORS headers, refuses any `Origin`
  header and non-loopback `Host` headers, serves `X-Content-Type-Options: nosniff`
  and `Content-Security-Policy: frame-ancestors` restricted to Magpie's window,
  syncs Magpie theme and wallpaper tokens over `postMessage`, and never writes
  into the installed `page/` directory.

## Develop & Test

```sh
bun test packages/layerfs/      # pure-native LayerFS v2.0+ integration, lifecycle & page suites
bun scripts/check.mjs layerfs   # plugin contract, port, framing & tool schema verification
```

Zero runtime npm dependencies; MIT licensed.
