# Ticket watcher

A Telegram bot that watches cinemas on District (district.in) for the movies you pick. It starts with **AAA Cinemas, Vizag**
(on Screen 7, Q LUXON LED, and Screen 5, Barco Laser Atmos) and **Sangam**; `/cinemas` switches on any other Vizag cinema
District has. It runs on an Android phone in Termux.

It messages you when:
- **booking opens**: a new show of a watched movie on a watched screen (a new date, or a show added to a date)
- **seats are freed**: a class that was sold out or nearly so has seats again, or a block of seats comes back at once
  (the switch under the board makes it every single freed seat)

Each watched movie also has a **live board**: one message, edited in place, with the seats left in every upcoming show.

A watch covers every day, one day, or one show. A show is watched until its own start time and never after it;
a one-day or one-show watch ends by itself when its last show starts. Nothing is read from District while nothing is watched.

## Use it (from Telegram)
- Send a movie name ("dada", "avengers"), or `/movies` to pick from what is booking now
- It asks where (when the movie is at more than one of your cinemas), which language (when there are two) and which day, then starts: one watch and one board per cinema. A movie the cinema does not have yet: it finds the title on District and waits for its booking to open
- Buttons under a board: Screen 7 only · 7 + 5 · all screens · one day · one show · every freed seat · stop. Every alert has a stop button too
- `/list` the boards again, `/cinemas` which theatres a movie name is looked for in, `/stop` (or just "stop") to stop watching

## What the numbers are
Seats left per class come from the cinema's show list on District, read once a minute per watched date.
This is not the live seat map. District refreshes these counts in batches: measured on 2026-12-23, many shows changed in the
same moment, 2 and then 11 minutes apart, and nothing moved in between. The list trails the seat map: it read 165 while the map
had 160, and reached 159 two batches later. On 2026-12-17 it showed 3 recliners when the map had none. So an alert can come
up to about 10 minutes after the seats really moved, and "seats freed" means District's list says so: open the seat map to see what is there.
Exact seat numbers (which seat was freed) are not available: the seat map needs a key District only gives its own pages.
Before any alert the page is read a second time, and only what both reads agree on counts.

BookMyShow is not covered: its movie and theatre pages sit behind a bot check this does not try to pass. So a theatre that sells
only there cannot be watched. Checked on 2026-12-23: Sarat and Jagadamba are on BookMyShow only, Melody is on neither list,
Sangam is on both and is watched through District. AAA Cinemas, Vizag is on District only.

## Why a phone
District answers 403 to cloud servers, but serves a normal home or mobile connection. One read is about 40 KB:
a one-day or one-show watch is one read a minute (about 60 MB a day); an every-day watch reads each open date once a minute
(five dates: about 300 MB a day). Reads are at least 5 seconds apart whatever is watched, so the ceiling is about 600 MB a day. `hotEvery` in config.json is the seconds between reads of a watched date.

## Phone setup (once)
1. Install **Termux** from F-Droid (f-droid.org) or its GitHub releases. Optional: **Termux:Boot**, so it restarts after a reboot.
2. Open Termux and run:
   `curl -sL https://raw.githubusercontent.com/Venkat88807/ticket-alerts/main/setup-termux.sh | bash`
3. Paste the bot token and your Telegram Id when asked. A test message arrives on Telegram.
4. Android Settings → Apps → Termux → Battery → **Unrestricted**. Leave Termux running (its notification stays).

State and secrets live in `~/ticket-data` on the phone, never in this repo. Log: `~/ticket-data/log.txt`.
A push to this repo reaches the phone within 5 minutes by itself.

## Settings (`config.json`)
`cinemas`: each with its page on District (`path`), a `name`, `on` (searched from the start), and for a multiplex `prefer`
(the screens a new watch starts on) and `star` (the favourite). A cinema without `prefer` is watched whole.

## Test
- `node test.mjs`: made-up District pages and a faked clock, no network
- `DRY_RUN=1 node check.mjs`: prints what it would send and changes nothing
