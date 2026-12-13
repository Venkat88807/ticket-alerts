# Ticket alerts

Sends a Telegram message when booking opens on District (district.in) for a movie you watch,
in one city (`config.json`, now Visakhapatnam). Runs on an Android phone in Termux, checking every 10 minutes.

Why a phone: District answers 403 to cloud servers (GitHub Actions was refused), but serves a normal home or mobile connection.
BookMyShow is not covered: its movie pages sit behind a Cloudflare bot check, and this bot does not try to get past it.

## Use it (from Telegram)
- Send a movie name (part of it is fine: "doomsday" finds Avengers: Doomsday), or a District movie link
- `/unwatch Movie Name`, `/list`
- `/cinema AAA` (or `/cinema all`), `/dates 18 19 20` (or `/dates all`)

It answers within seconds and checks District every 10 minutes. The first check sends the shows it sees now;
after that it messages on any change: a show added or gone at the chosen cinema on the chosen dates.

## Phone setup (once)
1. Install **Termux** from F-Droid (f-droid.org) or its GitHub releases. Optional: **Termux:Boot**, so it restarts after a reboot.
2. Open Termux and run:
   `curl -sL https://raw.githubusercontent.com/Venkat88807/ticket-alerts/main/setup-termux.sh | bash`
3. Paste the bot token and your Telegram Id when asked. A test message arrives on Telegram.
4. Android Settings → Apps → Termux → Battery → **Unrestricted**. Leave Termux running (its notification stays).

Your list, state and secrets live in `~/ticket-data` on the phone, never in this repo. Log: `~/ticket-data/log.txt`.

## Test without Telegram
`DRY_RUN=1 node check.mjs` prints what it would send and changes nothing.
