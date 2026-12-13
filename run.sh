#!/data/data/com.termux/files/usr/bin/bash
# Keeps the bot running: answers Telegram within seconds, checks District every 10 minutes.
# Started by setup-termux.sh and by Termux:Boot. Restarts itself if it stops.
cd "$(dirname "$0")"
export DATA_DIR="$HOME/ticket-data"
command -v termux-wake-lock >/dev/null && termux-wake-lock
while true; do
  git pull -q --ff-only 2>/dev/null   # picks up code fixes; your list and state live in ~/ticket-data
  [ -f "$DATA_DIR/log.txt" ] && tail -n 300 "$DATA_DIR/log.txt" > "$DATA_DIR/log.tmp" && mv "$DATA_DIR/log.tmp" "$DATA_DIR/log.txt"
  LOOP=1 node check.mjs >> "$DATA_DIR/log.txt" 2>&1
  sleep 30
done
