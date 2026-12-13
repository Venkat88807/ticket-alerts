#!/data/data/com.termux/files/usr/bin/bash
# One-time setup on an Android phone, inside Termux:
#   curl -sL https://raw.githubusercontent.com/Venkat88807/ticket-alerts/main/setup-termux.sh | bash
set -e
echo "== Installing Node and Git (takes a minute)"
pkg update -y >/dev/null 2>&1 || true
pkg install -y nodejs-lts git termux-api >/dev/null 2>&1 || pkg install -y nodejs git

APP="$HOME/ticket-alerts"
DATA="$HOME/ticket-data"
if [ -d "$APP/.git" ]; then git -C "$APP" pull -q; else git clone -q https://github.com/Venkat88807/ticket-alerts.git "$APP"; fi
mkdir -p "$DATA"
chmod +x "$APP/run.sh"

if [ ! -f "$DATA/secrets.env" ]; then
  echo
  echo "== Paste your bot token from BotFather, then press Enter:"
  read -r TOKEN < /dev/tty
  echo "== Type your Telegram Id (from @userinfobot), then press Enter:"
  read -r CHAT < /dev/tty
  printf 'TELEGRAM_BOT_TOKEN=%s\nTELEGRAM_CHAT_ID=%s\n' "$TOKEN" "$CHAT" > "$DATA/secrets.env"
  chmod 600 "$DATA/secrets.env"
fi

# start again by itself after the phone restarts (needs the Termux:Boot app, optional)
mkdir -p "$HOME/.termux/boot"
printf '#!/data/data/com.termux/files/usr/bin/bash\nnohup %s/run.sh >/dev/null 2>&1 &\n' "$APP" > "$HOME/.termux/boot/ticket-alerts"
chmod +x "$HOME/.termux/boot/ticket-alerts"

echo "== Testing District and Telegram"
DATA_DIR="$DATA" SEND_TEST=1 node "$APP/check.mjs" || true

pkill -f "$APP/run.sh" 2>/dev/null || true
nohup "$APP/run.sh" >/dev/null 2>&1 &
echo
echo "Done. It checks every 10 minutes while Termux runs. You should have a Telegram message now."
echo "Send the bot: /watch <movie name>"
