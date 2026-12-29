#!/usr/bin/env bash
set -euo pipefail

# Remove the locally built macOS shim or Linux Wine/WSL2 runner directory without touching installed apps.
SHIM_DIR="${WORKBUDDY_TURING_SHIM_DIR:-$HOME/.local/share/magpie-workbuddy-turing-shim}"

if [[ -d "$SHIM_DIR" ]]; then
  rm -rf "$SHIM_DIR"
  echo "Removed shim directory: $SHIM_DIR"
else
  echo "Nothing to remove: $SHIM_DIR does not exist."
fi
