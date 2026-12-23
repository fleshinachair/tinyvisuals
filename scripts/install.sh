#!/usr/bin/env bash
# Sideload TinyVisuals to a Move over SSH.
#
#   scripts/install.sh [--build]       MOVE_HOST (move.local), MOVE_USER (ableton)
#
# Files are staged next to the module and moved into place, so the loaded .so is replaced rather than
# overwritten under the running process. visuals.json (the TV's delay and the lead) is kept.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${MOVE_HOST:-move.local}"
USER_="${MOVE_USER:-ableton}"
DEST=/data/UserData/schwung/modules/overtake/tinyvisuals
STAGE=$DEST/.stage                          # not /tmp: that is the system disk, with little free

[ "${1:-}" = "--build" ] && bash "$ROOT/scripts/build.sh"
[ -f "$ROOT/build/TinyVisuals.tar.gz" ] || { echo "no build/TinyVisuals.tar.gz: run scripts/build.sh" >&2; exit 1; }

ssh "$USER_@$HOST" "set -e
mkdir -p $DEST $STAGE
rm -rf $STAGE/*
tar -C $STAGE -xzf -
for f in tinyvisuals.so tinyvisuals-svc module.json ui.js web_ui.html help.json LICENSE CREDITS.txt; do mv -f $STAGE/tinyvisuals/\$f $DEST/\$f; done
chmod 755 $DEST/tinyvisuals.so $DEST/tinyvisuals-svc
rm -rf $STAGE
echo installed to $DEST
# the service runs under schwung-manager (Schwung 1.10 or newer); a module copied in has to be switched on once
for a in enable restart; do
  wget -q -O /dev/null --post-data='' http://127.0.0.1:7700/api/services/tinyvisuals/\$a || { echo 'service not started (needs Schwung 1.10)'; break; }
done" < "$ROOT/build/TinyVisuals.tar.gz"
echo "Restart Schwung the first time (new module): ssh $USER_@$HOST 'nohup /data/UserData/schwung/restart-move.sh >/dev/null 2>&1 &'"
