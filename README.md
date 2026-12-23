# Ticket watcher

A Telegram bot that watches one cinema on District (district.in) for the movies you pick: **AAA Cinemas, Vizag**,
starting on Screen 7 (Q LUXON LED) and Screen 5 (Barco Laser Atmos). It runs on an Android phone in Termux.

It messages you when:
- **booking opens**: a new show of a watched movie on a watched screen (a new date, or a show added to a date)
- **seats are freed**: a class that was sold out or nearly so has seats again, or a block of seats comes back at once
  (the switch under the board makes it every single freed seat)

Each watched movie also has a **live board**: one message, edited in place, with the seats left in every upcoming show.
A show is watched until its own start time and never after it. Nothing is read from District while nothing is watched.

## Use it (from Telegram)
- Send a movie name ("dada", "avengers"), or `/movies` to pick from what is booking now
- A movie in more than one language: it asks which. A movie the cinema does not have yet: it finds the title on District and waits for its booking to open
- Buttons under a board: Screen 7 only · 7 + 5 · all screens · every freed seat · stop
- `/list` the boards again, `/stop` (or just "stop") to stop watching

## What the numbers are
Seats left per class come from the cinema's show list on District, read about every 30 seconds per date.
District refreshes those counts in batches (minutes apart, not live), and they can read a few seats above the seat map,
because seats sitting in someone's checkout still count. A sold-out class reads 0 in both.
Exact seat numbers (which seat was freed) are not available: the seat map needs a key District only gives its own pages.

BookMyShow is not covered. AAA Cinemas, Vizag is not listed there, and BookMyShow's movie pages sit behind a bot check this does not try to pass.

## Why a phone
District answers 403 to cloud servers, but serves a normal home or mobile connection. One page is about 40 KB;
a watched movie costs roughly 0.2-0.4 MB a minute.

## Phone setup (once)
1. Install **Termux** from F-Droid (f-droid.org) or its GitHub releases. Optional: **Termux:Boot**, so it restarts after a reboot.
2. Open Termux and run:
   `curl -sL https://raw.githubusercontent.com/Venkat88807/ticket-alerts/main/setup-termux.sh | bash`
3. Paste the bot token and your Telegram Id when asked. A test message arrives on Telegram.
4. Android Settings → Apps → Termux → Battery → **Unrestricted**. Leave Termux running (its notification stays).

State and secrets live in `~/ticket-data` on the phone, never in this repo. Log: `~/ticket-data/log.txt`.
A push to this repo reaches the phone within 5 minutes by itself.

## Settings (`config.json`)
`cinemaPath` and `cinemaName` (the cinema's page on District), `prefer` (the screens a new watch starts on), `star` (the favourite).

## Test
- `node test.mjs`: made-up District pages and a faked clock, no network
- `DRY_RUN=1 node check.mjs`: prints what it would send and changes nothing
