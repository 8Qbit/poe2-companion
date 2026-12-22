#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "=== 1. Checking Node.js >= 22.18 ==="
NODE22_BIN=""
if command -v mise >/dev/null 2>&1 || [ -x "${HOME}/.local/bin/mise" ]; then
  MISE_BIN="$(command -v mise 2>/dev/null || echo "${HOME}/.local/bin/mise")"
  NODE22_DIR="$("${MISE_BIN}" where node@22 2>/dev/null || "${MISE_BIN}" where node 2>/dev/null || true)"
  if [ -n "${NODE22_DIR}" ] && [ -x "${NODE22_DIR}/bin/node" ]; then
    NODE22_BIN="${NODE22_DIR}/bin/node"
    export PATH="${NODE22_DIR}/bin:${PATH}"
  fi
fi

if [ -z "${NODE22_BIN}" ]; then
  NODE22_BIN="$(command -v node || true)"
fi

if [ -z "${NODE22_BIN}" ]; then
  echo "Error: Node.js >= 22.18 is required." >&2
  exit 1
fi

NODE_MAJOR="$("${NODE22_BIN}" -p 'process.versions.node.split(".")[0]')"
NODE_MINOR="$("${NODE22_BIN}" -p 'process.versions.node.split(".")[1]')"
if [ "${NODE_MAJOR}" -lt 22 ] || { [ "${NODE_MAJOR}" -eq 22 ] && [ "${NODE_MINOR}" -lt 18 ]; }; then
  echo "Error: Found Node.js $("${NODE22_BIN}" -v) at ${NODE22_BIN}, but Node.js >= 22.18 is required." >&2
  exit 1
fi

echo "Using Node.js $("${NODE22_BIN}" -v) at ${NODE22_BIN}"

echo "=== 2. Installing devDependencies and compiling TypeScript ==="
cd "${REPO_ROOT}"
npm install
npm run build

echo "=== 3. Checking local config (.env & MCP config) ==="
if [ ! -f "${REPO_ROOT}/.env" ]; then
  cp "${REPO_ROOT}/.env.example" "${REPO_ROOT}/.env"
  echo "Created .env from .env.example — fill in your local paths and league."
fi

MCP_CFG="${REPO_ROOT}/.agents/plugins/poe2-companion/mcp_config.json"
mkdir -p "$(dirname "${MCP_CFG}")"
if [ ! -f "${MCP_CFG}" ]; then
  NODE_BIN="${NODE22_BIN}" REPO_ROOT="${REPO_ROOT}" \
    "${NODE22_BIN}" -e '
      const fs = require("node:fs");
      const out = {
        mcpServers: {
          poe2_companion: {
            command: process.env.NODE_BIN,
            args: [`${process.env.REPO_ROOT}/dist/mcp-server.js`],
          },
        },
      };
      fs.writeFileSync(process.argv[1], JSON.stringify(out, null, 2) + "\n");
    ' "${MCP_CFG}"
  echo "Generated ${MCP_CFG} (gitignored)."
fi

echo "=== Done! Connect any MCP-compatible AI agent to: ${NODE22_BIN} ${REPO_ROOT}/dist/mcp-server.js ==="
