#!/usr/bin/env bash
set -euo pipefail

# Cross-platform local Turing Shield setup for WorkBuddy CN (macOS & Linux x86_64 / WSL2).
# Zero proprietary binaries are stored in this repository.

OS_NAME="$(uname -s)"
ARCH="$(uname -m)"
SHIM_DIR="${WORKBUDDY_TURING_SHIM_DIR:-$HOME/.local/share/magpie-workbuddy-turing-shim}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
NODE_WIN_VER="${WORKBUDDY_WIN_NODE_VERSION:-22.21.1}"

verify_domestic_variant() {
  local variant_file="$1"
  if [[ -f "$variant_file" ]]; then
    if ! python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if d.get("variant")=="domestic" else 1)' "$variant_file"; then
      echo "error: detected non-domestic WorkBuddy SDK variant; aborting (workbuddy-ai does not use this shim)." >&2
      exit 1
    fi
  fi
}

setup_macos() {
  local app_path="${WORKBUDDY_APP_PATH:-/Applications/WorkBuddy.app}"
  local sdk_release_dir="$app_path/Contents/Resources/app.asar.unpacked/native/turing-sdk/build/Release"

  if [[ ! -f "$sdk_release_dir/turing_sdk.node" ]]; then
    echo "error: WorkBuddy CN native SDK not found at:" >&2
    echo "  $sdk_release_dir/turing_sdk.node" >&2
    echo "Install domestic WorkBuddy.app (or set WORKBUDDY_APP_PATH) and retry." >&2
    exit 1
  fi

  verify_domestic_variant "$sdk_release_dir/turing-sdk-variant.json"

  if ! command -v clang >/dev/null 2>&1; then
    echo "error: clang is required on macOS. Run: xcode-select --install" >&2
    exit 1
  fi
  if ! command -v node >/dev/null 2>&1; then
    echo "error: node (>= 20) is required." >&2
    exit 1
  fi

  mkdir -p "$SHIM_DIR/build/Release"
  chmod 700 "$SHIM_DIR"
  cp "$REPO_ROOT/shim/cfpump.c" "$SHIM_DIR/cfpump.c"
  cp "$REPO_ROOT/shim/index.cjs" "$SHIM_DIR/index.cjs"
  cp "$REPO_ROOT/shim/package.json" "$SHIM_DIR/package.json"

  ln -sfn "$sdk_release_dir/turing_sdk.node" "$SHIM_DIR/build/Release/turing_sdk.node"
  if [[ -f "$sdk_release_dir/turing-sdk-variant.json" ]]; then
    ln -sfn "$sdk_release_dir/turing-sdk-variant.json" "$SHIM_DIR/build/Release/turing-sdk-variant.json"
  fi

  echo "Compiling cfpump.node for macOS $ARCH -> $SHIM_DIR/cfpump.node ..."
  clang -arch "$ARCH" -bundle -undefined dynamic_lookup -O2 \
    -framework CoreFoundation \
    -o "$SHIM_DIR/cfpump.node" \
    "$SHIM_DIR/cfpump.c"

  echo "OK: macOS shim ready at $SHIM_DIR"
}

try_setup_wsl() {
  if [[ "${WORKBUDDY_FORCE_WINE:-0}" == "1" ]]; then
    return 1
  fi
  if ! grep -qiE "microsoft|wsl" /proc/version 2>/dev/null; then
    return 1
  fi

  local win_node="${WORKBUDDY_WIN_NODE_EXE:-}"
  if [[ -z "$win_node" ]]; then
    for cand in \
      "/mnt/c/Program Files/nodejs/node.exe" \
      /mnt/c/Users/*/AppData/Local/Programs/nodejs/node.exe; do
      if [[ -f "$cand" ]]; then
        win_node="$cand"
        break
      fi
    done
  fi
  [[ -n "$win_node" && -f "$win_node" ]] || return 1

  local win_sdk="${WORKBUDDY_WIN_SDK_DIR:-}"
  if [[ -z "$win_sdk" ]]; then
    for cand in \
      /mnt/c/Users/*/AppData/Local/Programs/WorkBuddy/resources/app.asar.unpacked/native/turing-sdk \
      /mnt/c/Users/*/AppData/Local/Programs/WorkBuddy/versions/*/resources/app.asar.unpacked/native/turing-sdk \
      "/mnt/c/Program Files/WorkBuddy/resources/app.asar.unpacked/native/turing-sdk" \
      "/mnt/c/Program Files/WorkBuddy/versions"/*/resources/app.asar.unpacked/native/turing-sdk; do
      if [[ -f "$cand/build/Release/turing_sdk.node" ]]; then
        win_sdk="$cand"
        break
      fi
    done
  fi
  [[ -n "$win_sdk" && -f "$win_sdk/build/Release/turing_sdk.node" ]] || return 1

  verify_domestic_variant "$win_sdk/build/Release/turing-sdk-variant.json"

  local sdk_win_path=""
  if command -v wslpath >/dev/null 2>&1; then
    sdk_win_path="$(wslpath -w "$win_sdk")"
  fi
  if [[ -z "$sdk_win_path" ]]; then
    sdk_win_path="$(python3 -c 'import re,sys; m=re.match(r"^/mnt/([a-zA-Z])/(.*)$", sys.argv[1]); print(f"{m.group(1).upper()}:\\" + m.group(2).replace("/","\\") if m else "")' "$win_sdk")"
  fi
  [[ -n "$sdk_win_path" ]] || return 1

  mkdir -p "$SHIM_DIR"
  chmod 700 "$SHIM_DIR"
  python3 - "$SHIM_DIR/runner.json" "$win_node" "$win_sdk" "$sdk_win_path" <<'PY'
import json, sys
out, node_exe, sdk_linux, sdk_win = sys.argv[1:5]
with open(out, "w", encoding="utf-8") as fh:
    json.dump({
        "mode": "wsl",
        "nodeExe": node_exe,
        "sdkDirLinux": sdk_linux,
        "sdkDirWin": sdk_win,
    }, fh, indent=2)
    fh.write("\n")
PY
  echo "OK: WSL2 Windows-host Turing runner configured at $SHIM_DIR/runner.json"
  return 0
}

setup_linux() {
  if ! command -v node >/dev/null 2>&1; then
    echo "error: node (>= 20) is required on Linux." >&2
    exit 1
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    echo "error: python3 is required on Linux." >&2
    exit 1
  fi

  if try_setup_wsl; then
    return 0
  fi

  if [[ "$ARCH" != "x86_64" && "$ARCH" != "amd64" ]]; then
    echo "error: Tencent only publishes darwin and win32-x64 Turing Shield binaries (current Linux arch: $ARCH)." >&2
    echo "On Linux arm64, point WORKBUDDY_DEVICE_TOKEN_FILE at a synced token file instead." >&2
    exit 1
  fi

  local wine_bin="${WORKBUDDY_WINE_BIN:-}"
  if [[ -z "$wine_bin" ]]; then
    for cand in "$(command -v wine64 2>/dev/null || true)" /usr/lib/wine/wine64 /usr/lib64/wine/wine64 "$(command -v wine 2>/dev/null || true)"; do
      if [[ -n "$cand" && -x "$cand" ]]; then
        wine_bin="$cand"
        break
      fi
    done
  fi
  if [[ -z "$wine_bin" ]]; then
    echo "error: wine64 is required on standalone Linux x86_64." >&2
    echo "Install prerequisites first (Debian/Ubuntu):" >&2
    echo "  sudo apt-get update && sudo apt-get install -y wine64 p7zip-full curl unzip python3" >&2
    exit 1
  fi

  local sevenz_bin=""
  for cand in 7z 7zz 7za; do
    if command -v "$cand" >/dev/null 2>&1; then
      sevenz_bin="$(command -v "$cand")"
      break
    fi
  done
  if [[ -z "$sevenz_bin" ]]; then
    echo "error: 7z (p7zip-full) is required to extract turing-sdk from the official WorkBuddy Windows package." >&2
    echo "  sudo apt-get update && sudo apt-get install -y p7zip-full" >&2
    exit 1
  fi
  for tool in curl unzip sha256sum; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      echo "error: $tool is required on Linux." >&2
      exit 1
    fi
  done

  mkdir -p "$SHIM_DIR/win-sdk" "$SHIM_DIR/node-win" "$SHIM_DIR/run"
  chmod 700 "$SHIM_DIR" "$SHIM_DIR/run"

  local tmp_stage
  tmp_stage="$(mktemp -d "${TMPDIR:-/tmp}/wb-turing-linux.XXXXXX")"
  trap 'rm -rf "${tmp_stage:-}"' EXIT

  local sdk_target="$SHIM_DIR/win-sdk/native/turing-sdk"
  if [[ ! -f "$sdk_target/build/Release/turing_sdk.node" || "${WORKBUDDY_FORCE_REFRESH:-0}" == "1" ]]; then
    echo "Querying official Tencent WorkBuddy win32-x64 update feed ..."
    local feed_json
    feed_json="$(curl -fsSL --max-time 20 'https://copilot.tencent.com/v2/update?platform=workbuddy-win32-x64-user&version=5.0.0')"
    local exe_url expected_sha wb_ver
    read -r exe_url expected_sha wb_ver < <(python3 -c '
import json, sys
d = json.loads(sys.argv[1])
url = str(d.get("url") or "").strip()
sha = str(d.get("sha256hash") or "").strip().lower()
ver = str(d.get("productVersion") or d.get("version") or "").strip()
if not url.startswith("https://download.codebuddy.cn/") or len(sha) != 64:
    raise SystemExit("unexpected update feed payload")
print(url, sha, ver)
' "$feed_json")

    echo "Downloading official WorkBuddy Windows package ($wb_ver) and verifying SHA-256 ..."
    curl -fL --max-time 300 -o "$tmp_stage/wb-win.exe" "$exe_url"
    echo "${expected_sha}  $tmp_stage/wb-win.exe" | sha256sum -c -

    echo "Extracting native/turing-sdk (~2 MB) and discarding temporary installer ..."
    "$sevenz_bin" x -y "$tmp_stage/wb-win.exe" "-o$tmp_stage/nsis" '$PLUGINSDIR/app-64.7z' >/dev/null
    "$sevenz_bin" x -y -r "$tmp_stage/nsis/\$PLUGINSDIR/app-64.7z" "-o$tmp_stage/sdk" '*turing*' >/dev/null

    local found_node
    found_node="$(find "$tmp_stage/sdk" -name 'turing_sdk.node' | head -n 1)"
    if [[ -z "$found_node" ]]; then
      echo "error: turing_sdk.node not found inside official Windows package." >&2
      exit 1
    fi
    local found_sdk_dir
    found_sdk_dir="$(dirname "$(dirname "$(dirname "$found_node")")")"
    verify_domestic_variant "$found_sdk_dir/build/Release/turing-sdk-variant.json"

    rm -rf "$sdk_target"
    mkdir -p "$(dirname "$sdk_target")"
    cp -R "$found_sdk_dir" "$sdk_target"
  fi

  local node_exe="$SHIM_DIR/node-win/node.exe"
  if [[ ! -f "$node_exe" || "${WORKBUDDY_FORCE_REFRESH:-0}" == "1" ]]; then
    local zip_name="node-v${NODE_WIN_VER}-win-x64.zip"
    echo "Downloading official Node.js v${NODE_WIN_VER} win-x64 runtime and verifying SHA-256 ..."
    curl -fsSL --max-time 30 -o "$tmp_stage/SHASUMS256.txt" "https://nodejs.org/dist/v${NODE_WIN_VER}/SHASUMS256.txt"
    curl -fL --max-time 180 -o "$tmp_stage/$zip_name" "https://nodejs.org/dist/v${NODE_WIN_VER}/${zip_name}"
    local node_sha
    node_sha="$(awk -v f="$zip_name" '$2 == f { print $1; exit }' "$tmp_stage/SHASUMS256.txt")"
    if [[ -z "$node_sha" ]]; then
      echo "error: failed to find $zip_name in official Node.js SHASUMS256.txt" >&2
      exit 1
    fi
    echo "${node_sha}  $tmp_stage/$zip_name" | sha256sum -c -
    unzip -q -o "$tmp_stage/$zip_name" "node-v${NODE_WIN_VER}-win-x64/node.exe" -d "$tmp_stage/node"
    cp "$tmp_stage/node/node-v${NODE_WIN_VER}-win-x64/node.exe" "$node_exe"
  fi

  local wine_prefix="$SHIM_DIR/.wineprefix"
  local sdk_win="Z:${sdk_target//\//\\}"
  local worker_win="Z:${REPO_ROOT//\//\\}\\turing-worker.cjs"
  local probe_out="$tmp_stage/probe.json"
  local probe_out_win="Z:${probe_out//\//\\}"

  echo "Initializing headless Wine prefix and probing Turing SDK ..."
  local wineboot_bin=""
  for wb_cand in "$(command -v wineboot 2>/dev/null || true)" "$(dirname "$wine_bin")/wineboot" /usr/lib/wine/wineboot /usr/bin/wineboot; do
    if [[ -n "$wb_cand" && -x "$wb_cand" ]]; then
      wineboot_bin="$wb_cand"
      break
    fi
  done
  local wineserver_bin=""
  for ws_cand in "$(command -v wineserver 2>/dev/null || true)" "$(dirname "$wine_bin")/wineserver" /usr/lib/wine/wineserver /usr/bin/wineserver; do
    if [[ -n "$ws_cand" && -x "$ws_cand" ]]; then
      wineserver_bin="$ws_cand"
      break
    fi
  done
  if [[ ! -f "$wine_prefix/system.reg" && -n "$wineboot_bin" ]]; then
    env -u LD_PRELOAD WINEPREFIX="$wine_prefix" WINEDEBUG=-all "$wineboot_bin" --init </dev/null >/dev/null 2>&1 || true
    if [[ -n "$wineserver_bin" ]]; then
      WINEPREFIX="$wine_prefix" "$wineserver_bin" -w 2>/dev/null || true
    fi
  fi
  env -u LD_PRELOAD WINEPREFIX="$wine_prefix" WINEDEBUG=-all \
    TURING_SDK_DIR="$sdk_win" TURING_OUT_FILE="$probe_out_win" \
    "$wine_bin" "$node_exe" "$worker_win" probe </dev/null >/dev/null 2>&1 || true
  if [[ -n "$wineserver_bin" ]]; then
    WINEPREFIX="$wine_prefix" "$wineserver_bin" -w 2>/dev/null || true
  fi

  if [[ ! -f "$probe_out" ]] || ! python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if d.get("ok") and d.get("supported") else 1)' "$probe_out"; then
    echo "error: headless Wine probe failed. Contents:" >&2
    cat "$probe_out" >&2 2>/dev/null || true
    exit 1
  fi

  python3 - "$SHIM_DIR/runner.json" "$wine_bin" "$wine_prefix" "$node_exe" "$sdk_target" "$sdk_win" <<'PY'
import json, sys
out, wine_bin, wine_prefix, node_exe, sdk_linux, sdk_win = sys.argv[1:7]
with open(out, "w", encoding="utf-8") as fh:
    json.dump({
        "mode": "wine",
        "wineBin": wine_bin,
        "winePrefix": wine_prefix,
        "nodeExe": node_exe,
        "sdkDirLinux": sdk_linux,
        "sdkDirWin": sdk_win,
    }, fh, indent=2)
    fh.write("\n")
PY

  echo "OK: Linux x86_64 Wine Turing runner ready at $SHIM_DIR"
}

case "$OS_NAME" in
  Darwin)
    setup_macos
    ;;
  Linux)
    setup_linux
    ;;
  *)
    echo "error: scripts/setup-shim.sh supports macOS (Darwin) and Linux (standalone x86_64 / WSL2). Current OS: $OS_NAME" >&2
    exit 1
    ;;
esac
