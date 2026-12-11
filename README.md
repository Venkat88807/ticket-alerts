# Ticket alerts

Sends a Telegram message when booking opens on District (district.in) for a movie you watch,
in one city (`config.json`). Runs on GitHub Actions every ~10 minutes; nothing runs on your PC.

BookMyShow is not covered: its movie pages sit behind a Cloudflare bot check, and this bot does not try to get past it.

## Use it (from Telegram)
- `/watch Movie Name` (or paste a District movie link)
- `/unwatch Movie Name`
- `/list`

Commands are read on the next run, so replies take up to ~10 minutes.
Each movie alerts once, when its first shows appear in the city.

## Setup
1. In Telegram, message @BotFather, `/newbot`, keep the token.
2. Message your new bot once (say `/start`). Get your chat id from @userinfobot.
3. Repo Settings → Secrets and variables → Actions → add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.
4. Actions → "check tickets" → Run workflow, tick "Send a test message".

## Test without Telegram
`DRY_RUN=1 node check.mjs` prints what it would send and changes nothing.
