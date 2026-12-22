#!/usr/bin/env bash
set -euo pipefail

if ! command -v powershell.exe >/dev/null 2>&1; then
  echo "Error: powershell.exe not found (expected WSL environment with Windows interop)." >&2
  exit 1
fi

content="$(powershell.exe -NoProfile -Command 'Get-Clipboard -Raw' </dev/null 2>/dev/null | tr -d '\r')"

if [ -z "${content}" ]; then
  echo "Error: Windows clipboard is empty (or does not contain text)." >&2
  exit 1
fi

printf '%s\n' "${content}"
