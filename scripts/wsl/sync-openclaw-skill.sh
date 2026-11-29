#!/usr/bin/env bash
# Topview Director: sync the fork skill into OpenClaw (docs/director-bridge.md, "OpenClaw skill sync").
#
# Usage: sync-openclaw-skill.sh [--dry-run]
#   Replaces ~/.openclaw/skills/topview-3d-cli with skills/topview-3d-cli from this repo.
#   The old copy is backed up to ~/.local/share/topview-director/skill-backups/ first.
#   --dry-run  print what would happen and write nothing
#
# Env: OPENCLAW_SKILLS_DIR (default ~/.openclaw/skills), OPENCLAW_BIN (default the nvm openclaw),
#      OPENCLAW_AGENT (optional: the agent the final `skills info` check runs for).
# Touches only <skills dir>/topview-3d-cli and ~/.local/share/topview-director. No network, no git writes.
set -euo pipefail

DRY_RUN=0
case "${1:-}" in
  "") ;;
  --dry-run) DRY_RUN=1 ;;
  -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
  *) echo "usage: $0 [--dry-run]" >&2; exit 2 ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/../.." && pwd)"
SRC="$REPO/skills/topview-3d-cli"
SKILLS_DIR="${OPENCLAW_SKILLS_DIR:-$HOME/.openclaw/skills}"
DEST="$SKILLS_DIR/topview-3d-cli"
DATA_DIR="$HOME/.local/share/topview-director"
BACKUP="$DATA_DIR/skill-backups/topview-3d-cli-$(date +%Y%m%d-%H%M%S)"
OPENCLAW="${OPENCLAW_BIN:-$HOME/.nvm/versions/node/v24.22.3/bin/openclaw}"
MARKER="Topview Director: forwards topview-3d-cli calls"

die() { echo "error: $*" >&2; exit 1; }

# Pre-checks: nothing is written before these pass.
[ -d "$SKILLS_DIR" ] && [ ! -L "$SKILLS_DIR" ] || die "$SKILLS_DIR is not a directory"
[ -d "$SRC" ] && [ ! -L "$SRC" ] || die "$SRC is missing or a symlink"
[ ! -L "$DEST" ] || die "$DEST is a symlink; remove it by hand first"
[ ! -e "$DEST" ] || [ -d "$DEST" ] || die "$DEST exists and is not a directory"
awk '{ sub(/\r$/, "") } NR == 1 && $0 != "---" { exit 1 } NR > 1 && $0 == "---" { exit !found }
  NR > 1 && $0 == "name: topview-3d-cli" { found = 1 } END { if (!found) exit 1 }' "$SRC/SKILL.md" \
  || die "$SRC/SKILL.md frontmatter does not say name: topview-3d-cli"
WRAPPER="$(command -v topview-3d-cli || true)"
if [ -z "$WRAPPER" ] || ! grep -q "$MARKER" "$WRAPPER" 2>/dev/null; then
  die "topview-3d-cli on PATH (${WRAPPER:-none}) is not the bridge wrapper; run scripts/wsl/install-wrapper.sh --replace"
fi
if ! cmp -s "$WRAPPER" "$REPO/scripts/wsl/topview-3d-cli"; then
  echo "WARNING: installed wrapper differs from the repo; run scripts/wsl/install-wrapper.sh --replace" >&2
fi
BEFORE="$(LC_ALL=C ls -1A "$SKILLS_DIR")"
[ -e "$DEST" ] && HAS_OLD=1 || HAS_OLD=0

echo "source:      $SRC"
echo "destination: $DEST"
if [ "$HAS_OLD" = 1 ]; then echo "backup:      $BACKUP"; else echo "backup:      (none, $DEST does not exist)"; fi

if [ "$DRY_RUN" = 1 ]; then
  echo "files to install (plus .install.json):"
  (cd "$SRC" && LC_ALL=C find . -type f | LC_ALL=C sort | sed 's|^\./|  |')
  echo "dry run: nothing written"
  exit 0
fi

# Backup, outside the skills dir (a copy inside it would load as a second skill).
if [ "$HAS_OLD" = 1 ]; then
  mkdir -p "$(dirname "$BACKUP")"
  cp -a "$DEST" "$BACKUP"
  echo "backed up the old copy to $BACKUP"
fi

# Stage outside the skills dir, LF only, plain modes (the /mnt/c checkout reports 0777).
mkdir -p "$DATA_DIR/skill-stage"
STAGE="$(mktemp -d "$DATA_DIR/skill-stage/topview-3d-cli.XXXXXX")"
trap 'rm -rf -- "$STAGE"' EXIT
cp -a "$SRC/." "$STAGE/"
find "$STAGE" -type f -name '*.md' -exec sed -i 's/\r$//' {} +
find "$STAGE" -type d -exec chmod 755 {} +
find "$STAGE" -type f -exec chmod 644 {} +

COMMIT="$(git -C "$REPO" rev-parse HEAD)"
DIRTY="$(GIT_OPTIONAL_LOCKS=0 git -C "$REPO" -c core.autocrlf=true -c core.filemode=false \
  status --porcelain -- skills/topview-3d-cli)"
BACKUP_JSON=""
[ "$HAS_OLD" = 1 ] && BACKUP_JSON="$BACKUP"
python3 - "$STAGE" "$REPO" "$COMMIT" "${DIRTY:+1}" "$BACKUP_JSON" <<'PY'
import hashlib, json, re, sys
from datetime import datetime, timezone
from pathlib import Path

stage, repo, commit, dirty, backup = Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
digest = hashlib.sha256()
for path in sorted(p for p in stage.rglob("*") if p.is_file() and p.name != ".install.json"):
    digest.update(path.relative_to(stage).as_posix().encode("utf-8") + b"\0" + path.read_bytes())
init = (Path(repo) / "agent" / "topview_3d_cli" / "__init__.py").read_text(encoding="utf-8")
version = re.search(r'__version__\s*=\s*"([^"]+)"', init).group(1)
record = {
    "source": repo,
    "commit": commit,
    "dirty": bool(dirty),
    "contentSha256": digest.hexdigest(),
    "cliVersion": version,
    "syncedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "backup": backup or None,
}
(stage / ".install.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
PY
chmod 644 "$STAGE/.install.json"

# Replace only $DEST.
case "$DEST" in
  "$SKILLS_DIR"/topview-3d-cli) ;;
  *) die "refusing to remove $DEST" ;;
esac
rm -rf -- "$DEST"
mv "$STAGE" "$DEST"
echo "installed $DEST"
cat "$DEST/.install.json"

# No other entry in the skills dir may change.
EXPECTED="$( (printf '%s\n' "$BEFORE"; echo topview-3d-cli) | grep -v '^$' | LC_ALL=C sort -u)"
AFTER="$(LC_ALL=C ls -1A "$SKILLS_DIR" | LC_ALL=C sort)"
[ "$AFTER" = "$EXPECTED" ] || die "the listing of $SKILLS_DIR changed beyond topview-3d-cli"

if [ -x "$OPENCLAW" ]; then
  PATH="$(dirname "$OPENCLAW"):$PATH" "$OPENCLAW" skills info topview-3d-cli ${OPENCLAW_AGENT:+--agent "$OPENCLAW_AGENT"} \
    || echo "WARNING: openclaw skills info failed" >&2
else
  echo "WARNING: $OPENCLAW not found; set OPENCLAW_BIN to verify" >&2
fi

if [ "$HAS_OLD" = 1 ]; then
  echo "rollback: rm -rf \"$DEST\" && cp -a \"$BACKUP\" \"$DEST\""
else
  echo "rollback: rm -rf \"$DEST\""
fi
