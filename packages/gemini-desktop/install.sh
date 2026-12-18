#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${MAGPIE_GEMINI_REPO_URL:-https://github.com/keepliu28/magpie-gemini-desktop.git}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || pwd)"
INSTALL_SRC="$HOME/.local/share/magpie-gemini-desktop/src"

if [ -f "$SCRIPT_DIR/bin/magpie-gemini-desktop.mjs" ] && [ -f "$SCRIPT_DIR/package.json" ]; then
  TARGET_DIR="$SCRIPT_DIR"
else
  echo "📦 Downloading keepliu28/magpie-gemini-desktop into $INSTALL_SRC ..."
  mkdir -p "$(dirname "$INSTALL_SRC")"
  if [ -d "$INSTALL_SRC/.git" ]; then
    git -C "$INSTALL_SRC" pull --ff-only origin main
  else
    rm -rf "$INSTALL_SRC"
    git clone --depth 1 "$REPO_URL" "$INSTALL_SRC"
  fi
  TARGET_DIR="$INSTALL_SRC"
fi

if ! command -v node >/dev/null 2>&1; then
  echo "❌ Node.js >= 18 is required (https://nodejs.org or brew install node)." >&2
  exit 1
fi

NODE_MAJOR="$(node -p "Number(process.versions.node.split('.')[0])")"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "❌ Detected Node.js $(node -v); please upgrade to Node.js >= 18." >&2
  exit 1
fi

INSTALL_MODE="github"
if command -v magpie >/dev/null 2>&1 || [ -d "$HOME/.config/magpie" ]; then
  INSTALL_MODE="magpie"
  if command -v magpie >/dev/null 2>&1; then
    echo "🔌 Registering plugin with local Magpie CLI ..."
    magpie plugin add "$TARGET_DIR" >/dev/null 2>&1 || true
  fi
fi

# Install convenient global CLI shim when writable
if [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then
  ln -sf "$TARGET_DIR/bin/magpie-gemini-desktop.mjs" /usr/local/bin/magpie-gemini-desktop || true
  chmod +x "$TARGET_DIR/bin/magpie-gemini-desktop.mjs"
elif [ -d "$HOME/.local/bin" ] || mkdir -p "$HOME/.local/bin"; then
  ln -sf "$TARGET_DIR/bin/magpie-gemini-desktop.mjs" "$HOME/.local/bin/magpie-gemini-desktop" || true
  chmod +x "$TARGET_DIR/bin/magpie-gemini-desktop.mjs"
fi

echo "🚀 Running zero-Python helper build, client wiring & smoke test ($INSTALL_MODE) ..."
node "$TARGET_DIR/bin/magpie-gemini-desktop.mjs" install --mode "$INSTALL_MODE"
