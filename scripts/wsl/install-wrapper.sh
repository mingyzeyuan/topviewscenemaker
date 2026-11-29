#!/usr/bin/env bash
# Topview Director: install the WSL bridge wrapper (docs/director-bridge.md).
#
# Usage: install-wrapper.sh [--replace]
#   (default)  install as ~/.local/bin/topview-3d-cli-bridge; the existing topview-3d-cli is untouched
#   --replace  move ~/.local/bin/topview-3d-cli to topview-3d-cli.wsl-venv (backup), install the wrapper
#              as ~/.local/bin/topview-3d-cli. The WSL venv itself is never deleted.
#
# Writes ~/.config/topview-director/bridge.json. Touches nothing outside ~/.local/bin and
# ~/.config/topview-director. Runs as the normal user (no root).
set -euo pipefail

REPLACE=0
case "${1:-}" in
  "") ;;
  --replace) REPLACE=1 ;;
  -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
  *) echo "usage: $0 [--replace]" >&2; exit 2 ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WRAPPER="$SCRIPT_DIR/topview-3d-cli"
BIN_DIR="$HOME/.local/bin"
CONFIG_DIR="$HOME/.config/topview-director"
CONFIG="$CONFIG_DIR/bridge.json"
MARKER="Topview Director: forwards topview-3d-cli calls"

[ -f "$WRAPPER" ] || { echo "error: wrapper not found at $WRAPPER" >&2; exit 1; }
command -v python3 >/dev/null || { echo "error: python3 is required by the wrapper" >&2; exit 1; }

# Token file location on Windows, as a WSL path.
if [ -n "${TOPVIEW_BRIDGE_TOKEN_FILE:-}" ]; then
  TOKEN_FILE="$TOPVIEW_BRIDGE_TOKEN_FILE"
else
  command -v powershell.exe >/dev/null && command -v wslpath >/dev/null || {
    echo "error: powershell.exe/wslpath not available (WSL interop off?); set TOPVIEW_BRIDGE_TOKEN_FILE" >&2
    exit 1
  }
  # Run Windows binaries from /mnt/c: a Linux cwd makes them warn about UNC paths.
  LAD="$(cd /mnt/c && powershell.exe -NoProfile -Command "[Environment]::GetFolderPath('LocalApplicationData')" | tr -d '\r')"
  [ -n "$LAD" ] || { echo "error: could not read %LOCALAPPDATA%; set TOPVIEW_BRIDGE_TOKEN_FILE" >&2; exit 1; }
  TOKEN_FILE="$(wslpath -u "$LAD")/topview-3d-cli/Cache/studio/bridge-token"
fi

mkdir -p "$CONFIG_DIR"
(umask 077 && python3 -c 'import json, sys; print(json.dumps({"tokenFile": sys.argv[1], "port": 3002}))' \
  "$TOKEN_FILE" > "$CONFIG")
chmod 600 "$CONFIG"
echo "wrote $CONFIG (tokenFile: $TOKEN_FILE)"
[ -f "$TOKEN_FILE" ] || echo "warning: $TOKEN_FILE does not exist yet; start Studio on Windows once to create it"

mkdir -p "$BIN_DIR"
if [ "$REPLACE" = 1 ]; then
  TARGET="$BIN_DIR/topview-3d-cli"
  BACKUP="$BIN_DIR/topview-3d-cli.wsl-venv"
  if [ -e "$TARGET" ] && ! grep -q "$MARKER" "$TARGET" 2>/dev/null; then
    if [ -e "$BACKUP" ]; then
      echo "error: both $TARGET and $BACKUP exist and $TARGET is not the bridge wrapper; move one away first" >&2
      exit 1
    fi
    mv "$TARGET" "$BACKUP"
    echo "backed up the WSL CLI shim to $BACKUP"
  fi
else
  TARGET="$BIN_DIR/topview-3d-cli-bridge"
fi

install -m 755 "$WRAPPER" "$TARGET"
echo "installed $TARGET"
if [ "$REPLACE" = 1 ]; then
  echo "undo: mv ~/.local/bin/topview-3d-cli.wsl-venv ~/.local/bin/topview-3d-cli"
fi
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "note: $BIN_DIR is not on PATH" ;;
esac

echo "health check (expect 401 = reachable; the token is not sent):"
echo "  curl -sS -m 3 -o /dev/null -w '%{http_code}\n' http://\$(ip route show default | awk '{print \$3}'):3002/api/cli/health"
