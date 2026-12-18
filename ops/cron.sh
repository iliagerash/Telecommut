#!/usr/bin/env bash
# Runs one import task (the scripts host, from cron).
#
#   ops/cron.sh drip|expire|dedupe|logos
#
# A lock per task: if the previous run of the same task is still going, this one is skipped (and says so in the log).
# Output is appended to $TELECOMMUT_LOG_DIR/<task>.log (default ~/logs/telecommut).
set -uo pipefail
cd "$(dirname "$0")/.."

TASK="${1:-}"
LOG_DIR="${TELECOMMUT_LOG_DIR:-$HOME/logs/telecommut}"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/$TASK.log"

case "$TASK" in
  drip | expire | dedupe | indexing) EXTRA=() ;;
  logos) EXTRA=(--apply) ;;
  *) echo "usage: $0 drip|expire|dedupe|logos|indexing" >&2; exit 2 ;;
esac

exec 9>"/tmp/telecommut-$TASK.lock"
if ! flock -n 9; then
  echo "$(date -u +%FT%TZ) $TASK: previous run still active, skipped" >>"$LOG"
  exit 0
fi

if [ "$TASK" = indexing ]; then cmd=(node ops/google-indexing.mjs --board telecommut --remote)
else cmd=(node ops/import.mjs --mode "$TASK" --remote "${EXTRA[@]}"); fi
"${cmd[@]}" >>"$LOG" 2>&1 || {
  echo "$(date -u +%FT%TZ) $TASK: exited with an error (see above)" >>"$LOG"
  exit 1
}
