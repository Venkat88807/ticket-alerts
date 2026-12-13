#!/data/data/com.termux/files/usr/bin/bash
# One-time setup on an Android phone, inside Termux (safe to run again: it updates and restarts):
#   curl -sL https://raw.githubusercontent.com/Venkat88807/ticket-alerts/main/setup-termux.sh | bash
echo "== Installing Node and Git (takes a minute)"
pkg update -y >/dev/null 2>&1
pkg install -y nodejs-lts git >/dev/null 2>&1 || pkg install -y nodejs git >/dev/null 2>&1

APP="$HOME/ticket-alerts"
DATA="$HOME/ticket-data"
if [ -d "$APP/.git" ]; then git -C "$APP" pull -q; else git clone -q https://github.com/Venkat88807/ticket-alerts.git "$APP"; fi
mkdir -p "$DATA"
chmod +x "$APP/run.sh"

ask_secrets() {
  echo
  echo "== Paste your bot token from BotFather (looks like 123456789:ABC...), then press Enter:"
  read -r TOKEN < /dev/tty
  echo "== Type your Telegram Id (from @userinfobot), then press Enter:"
  read -r CHAT < /dev/tty
  TOKEN=$(printf '%s' "$TOKEN" | tr -d '[:space:]'); CHAT=$(printf '%s' "$CHAT" | tr -d '[:space:]')
  printf 'TELEGRAM_BOT_TOKEN=%s\nTELEGRAM_CHAT_ID=%s\n' "$TOKEN" "$CHAT" > "$DATA/secrets.env"
  chmod 600 "$DATA/secrets.env"
}
[ -f "$DATA/secrets.env" ] || ask_secrets

echo
echo "== Testing District and Telegram"
for try in 1 2 3; do
  DATA_DIR="$DATA" SEND_TEST=1 node "$APP/check.mjs"
  code=$?
  [ $code -eq 0 ] && break
  if [ $code -eq 2 ] || [ $code -eq 4 ]; then
    ask_secrets
  elif [ $code -eq 3 ]; then
    echo "== Press START in your bot's Telegram chat, come back here and press Enter (or retype the Id below if it was wrong)."
    read -r _ < /dev/tty
    echo "== Your Telegram Id again (Enter to keep it):"
    read -r NEWCHAT < /dev/tty
    NEWCHAT=$(printf '%s' "$NEWCHAT" | tr -d '[:space:]')
    [ -n "$NEWCHAT" ] && sed -i "s/^TELEGRAM_CHAT_ID=.*/TELEGRAM_CHAT_ID=$NEWCHAT/" "$DATA/secrets.env"
  else
    break
  fi
done

# start again by itself after the phone restarts (needs the Termux:Boot app, optional)
mkdir -p "$HOME/.termux/boot"
printf '#!/data/data/com.termux/files/usr/bin/bash\nnohup %s/run.sh >/dev/null 2>&1 &\n' "$APP" > "$HOME/.termux/boot/ticket-alerts"
chmod +x "$HOME/.termux/boot/ticket-alerts"

pkill -f "ticket-alerts/run.sh" 2>/dev/null
pkill -f "ticket-alerts/check.mjs" 2>/dev/null
nohup "$APP/run.sh" >/dev/null 2>&1 &
echo
if [ "$code" = "0" ]; then
  echo "DONE. Check Telegram for the test message. Send the bot a movie name to watch it; it answers within seconds."
else
  echo "NOT WORKING YET: read the TELEGRAM line above and send it to Claude."
fi
