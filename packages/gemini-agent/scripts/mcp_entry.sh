#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ -n "${PYTHONPATH:-}" ]; then
  export PYTHONPATH="${ROOT_DIR}:${PYTHONPATH}"
else
  export PYTHONPATH="${ROOT_DIR}"
fi

PYTHON_BIN="${GEMINI_AGENT_PYTHON:-python3}"
exec "$PYTHON_BIN" -m gemini_agent.mcp_server "$@"
