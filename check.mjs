// Ticket alerts: tells you on Telegram when booking opens on District for a movie you watch.
// Runs on an Android phone in Termux every ~10 min (run.sh). No dependencies (Node 20+).
// District refuses cloud servers (403 from GitHub Actions), so it runs on a home/mobile connection.
//
// Env: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (or in $DATA_DIR/secrets.env)
//      DATA_DIR    where watchlist.json and state.json live (default: this folder)
//      DRY_RUN=1   print messages instead of sending them, read no Telegram commands
//      SEND_TEST=1 send one "bot is live" message and stop
//
// Telegram commands (only from TELEGRAM_CHAT_ID):
//   /watch <movie name or District link>   /unwatch <movie>   /list   /help

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE = fileURLToPath(new URL('.', import.meta.url));
const DATA = process.env.DATA_DIR || CODE;
mkdirSync(DATA, { recursive: true });
const readIn = (dir, f, d) => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { return d; } };
const write = (f, v) => writeFileSync(join(DATA, f), JSON.stringify(v, null, 2) + '\n');

// secrets.env: KEY=value lines, read only when the env var is not already set
try {
  for (const line of readFileSync(join(DATA, 'secrets.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}

const config = { city: 'vizag', cityName: 'Visakhapatnam', ...readIn(CODE, 'config.json', {}), ...readIn(DATA, 'config.json', {}) };
const read = (f, d) => readIn(DATA, f, d);
let watchlist = read('watchlist.json', []);
const state = read('state.json', {});
state.movies ??= {};
state.telegramOffset ??= 0;

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT = process.env.TELEGRAM_CHAT_ID;
const DRY = !!process.env.DRY_RUN;
const BASE = 'https://www.district.in';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const slugify = s => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const keyOf = title => slugify(title);
const pretty = slug => slug.split('-').map(w => w[0]?.toUpperCase() + w.slice(1)).join(' ');

// ---------- Telegram ----------
async function tg(method, body) {
  if (!TOKEN) throw new Error('TELEGRAM_BOT_TOKEN is not set');
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.description}`);
  return j.result;
}
// Messages are Telegram HTML: <b>, <code>, <a>. Anything from outside goes through esc().
const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
async function say(text) {
  if (DRY || !TOKEN || !CHAT) {
    const plain = text.replace(/<a href="([^"]*)">([^<]*)<\/a>/g, '$2 ($1)').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    console.log('--- message ---\n' + plain + '\n---------------'); return;
  }
  await tg('sendMessage', { chat_id: CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true });
}

// Reads new messages; waits up to `wait` seconds for one (long poll). Returns true when the list changed.
async function readCommands(wait = 0) {
  if (DRY || !TOKEN || !CHAT) return false;
  let changed = false;
  const updates = await tg('getUpdates', { offset: state.telegramOffset, timeout: wait, allowed_updates: ['message'] });
  for (const u of updates) {
    state.telegramOffset = u.update_id + 1;
    const m = u.message;
    if (!m?.text || String(m.chat.id) !== String(CHAT)) continue;
    // plain text without a slash = /watch
    const text = m.text.trim().startsWith('/') ? m.text.trim() : '/watch ' + m.text.trim();
    const [cmd, ...rest] = text.split(/\s+/);
    const arg = rest.join(' ').trim();
    const c = cmd.toLowerCase().replace(/@.*/, '');
    if (c === '/watch' && arg) {
      const k = keyOf(arg.replace(/^https?:\/\/\S*\/movies\/([a-z0-9-]+?)-movie-tickets.*$/i, '$1'));
      if (watchlist.some(w => keyOf(w.title ?? w) === k)) { await say(`Already watching <b>${esc(arg)}</b>.`); continue; }
      watchlist.push(/^https?:/.test(arg) ? { title: pretty(k), url: arg } : { title: arg });
      delete state.movies[k];
      changed = true;
      await say(`🔎 Looking for <b>${esc(watchlist.at(-1).title)}</b>…`);
    } else if (c === '/unwatch' && arg) {
      const k = keyOf(arg), before = watchlist.length;
      watchlist = watchlist.filter(w => keyOf(w.title ?? w) !== k && !keyOf(w.title ?? w).startsWith(k));
      changed = before !== watchlist.length;
      await say(before === watchlist.length ? `<b>${esc(arg)}</b> isn't on the list.` : `Stopped watching <b>${esc(arg)}</b>.`);
    } else if (c === '/list') {
      await say(listText());
    } else if (c === '/cinema') {
      const all = !arg || /^(all|any)$/i.test(arg);
      saveConfig({ cinema: all ? '' : arg });
      resetShows(); changed = true;
      await say(`✅ Now watching: ${esc(scopeText())}`);
    } else if (c === '/language') {
      const all = !arg || /^(all|any)$/i.test(arg);
      saveConfig({ language: all ? '' : arg[0].toUpperCase() + arg.slice(1).toLowerCase() });
      resetShows(); changed = true;
      await say(`✅ Now watching: ${esc(scopeText())}`);
    } else if (c === '/dates') {
      const dates = /^(all|any)?$/i.test(arg) ? [] : parseDates(arg);
      saveConfig({ dates });
      resetShows(); changed = true;
      await say(`✅ Now watching: ${esc(scopeText())}`);
    } else if (c === '/start' || c === '/help') {
      await say(`🎟️ <b>Ticket alerts</b>\n${esc(scopeText())}\n\n` +
        `Send a movie name to watch it\n` +
        `/list  shows right now\n` +
        `/unwatch <i>movie</i>\n` +
        `/cinema AAA  ·  /cinema all\n` +
        `/dates 18 19 20  ·  /dates all\n` +
        `/language English  ·  /language all`);
    }
  }
  return changed;
}

function scopeText() {
  const parts = [config.cinema || config.cityName];
  if (config.language) parts.push(config.language);
  if (config.dates?.length) parts.push(dateRange(config.dates));
  return parts.join(' · ');
}

// ["2026-12-18","2026-12-19","2026-12-20"] -> "18–20 Dec"; otherwise "18, 21 Dec"
function dateRange(dates) {
  const d = [...dates].sort(), mon = x => MONTHS[Number(x.slice(5, 7)) - 1], day = x => Number(x.slice(8, 10));
  const sameMonth = d.every(x => x.slice(0, 7) === d[0].slice(0, 7));
  const consecutive = d.every((x, i) => i === 0 || (Date.parse(x) - Date.parse(d[i - 1])) === 864e5);
  if (sameMonth && consecutive && d.length > 1) return `${day(d[0])}–${day(d.at(-1))} ${mon(d[0])}`;
  if (sameMonth) return `${d.map(day).join(', ')} ${mon(d[0])}`;
  return d.map(x => `${day(x)} ${mon(x)}`).join(', ');
}

function listText() {
  if (!watchlist.length) return 'Nothing on the list yet. Send a movie name.';
  return watchlist.map(w => {
    const t = w.title ?? w, s = state.movies[keyOf(t)];
    if (!s?.mv) return `🔎 <b>${esc(t)}</b>\nNot on District yet`;
    if (!s.shows) return `⏳ <b>${esc(s.name ?? t)}</b>\nChecking…`;
    return showsText(s);
  }).join('\n\n');
}

function saveConfig(patch) {
  Object.assign(config, patch);
  const own = readIn(DATA, 'config.json', {});
  write('config.json', { ...own, ...patch });
}
function resetShows() { for (const s of Object.values(state.movies)) { delete s.shows; delete s.avail; } }

// "18 19 20" or "18-20" or "2026-12-18": day numbers mean this month, or next month once the day has passed
function parseDates(text) {
  const now = new Date(Date.now() + 5.5 * 3600e3), out = new Set();
  const iso = d => d.toISOString().slice(0, 10);
  const dayToDate = n => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), n)); if (n < now.getUTCDate()) d.setUTCMonth(d.getUTCMonth() + 1); return iso(d); };
  for (const tok of text.split(/[\s,]+/).filter(Boolean)) {
    if (/^\d{4}-\d\d-\d\d$/.test(tok)) out.add(tok);
    else if (/^\d{1,2}-\d{1,2}$/.test(tok)) { const [a, b] = tok.split('-').map(Number); for (let n = a; n <= b; n++) out.add(dayToDate(n)); }
    else if (/^\d{1,2}$/.test(tok)) out.add(dayToDate(Number(tok)));
  }
  return [...out].sort();
}

// ---------- District ----------
async function get(path) {
  const r = await fetch(BASE + path, { headers: { 'user-agent': UA, 'accept-language': 'en-IN,en;q=0.9' } });
  if (!r.ok) throw new Error(`District ${path} answered ${r.status}`);
  return r.text();
}

// slug -> MV id, from the now-showing and upcoming lists
async function catalogue() {
  const map = new Map();
  for (const p of ['/movies/', '/movies/upcoming-movies']) {
    const html = await get(p);
    for (const [, slug, id] of html.matchAll(/\/movies\/([a-z0-9-]+?)-movie-tickets(?:-in-[a-z0-9-]+)?-(MV\d+)/g)) map.set(slug, id);
  }
  return map;
}

function findMovie(entry, cat) {
  if (entry.url) {
    const m = entry.url.match(/\/movies\/([a-z0-9-]+?)-movie-tickets(?:-in-[a-z0-9-]+)?-(MV\d+)/);
    if (m) return { slug: m[1], mv: m[2] };
  }
  const want = keyOf(entry.title ?? entry), words = want.split('-');
  if (cat.has(want)) return { slug: want, mv: cat.get(want) };
  const hits = [...cat.keys()].filter(s => s.startsWith(want + '-') || words.every(w => s.split('-').includes(w)));
  if (!hits.length) return null;
  hits.sort((a, b) => a.length - b.length);
  return { slug: hits[0], mv: cat.get(hits[0]) };
}

// A movie's languages, each with its own show list: [{ lang, id }]
function languageGroups(html) {
  const t = html.replace(/\\"/g, '"');
  const m = t.match(/"languageFormatGroups":(\[[^\]]*\])/);
  if (!m) return [];
  try { return JSON.parse(m[1]).map(g => ({ lang: g.lang ?? g.language, id: String(g.fmtGrpId ?? g.format).toLowerCase() })); } catch { return []; }
}

// Every show on a District movie page is a schema.org ScreeningEvent: cinema, start time, format, availability
function screenings(html) {
  const out = [];
  for (const [, j] of html.matchAll(/<script type="application\/ld\+json"[^>]*>(\{"@context":"https:\/\/schema.org","@type":"ScreeningEvent".*?)<\/script>/g)) {
    try {
      const e = JSON.parse(j);
      out.push({ start: e.startDate.slice(0, 16), cinema: e.location?.name ?? '', format: e.videoFormat ?? '', movie: e.workPresented?.name ?? '',
        avail: String(e.offers?.availability ?? '').split('/').pop(),
        fmt: (String(e.offers?.url ?? '').match(/seat-layout\/([^?]+)/)?.[1] ?? '').toLowerCase() });
    } catch {}
  }
  return out;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmtTime = t => { let [h, m] = t.slice(11, 16).split(':').map(Number); const ap = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12; return `${h}:${String(m).padStart(2, '0')} ${ap}`; };
// District's seat status per show: SoldOut < LimitedAvailability ("filling fast") < InStock
const LEVEL = { SoldOut: 0, LimitedAvailability: 1, InStock: 2 };
const DOT = ['🔴', '🟡', '🟢'];
const LEGEND = '🟢 open  🟡 filling fast  🔴 sold out';
const dot = lvl => DOT[lvl] ?? '⚪';
// "MS INFINITY VISION" -> "MS Infinity Vision", "2D" stays
const fmtFormat = f => f.split(/\s+/).map(w => /^(\d+D|MS|IMAX|4DX|ICE|DOLBY|RPX|EPIQ|SCREENX)$/i.test(w) ? w.toUpperCase() : w[0] + w.slice(1).toLowerCase()).join(' ');
const cinemaShort = c => c.replace(/, [^,]*$/, '');
const showKey = x => `${x.start}|${x.format}|${x.cinema}|${x.lang ?? ''}`;
// one show on one line: "🟡 <code> 9:15 AM</code>  2D"
const showLine = (k, lvl) => {
  const [start, format, cinema, lang] = k.split('|');
  const extra = [lang, config.cinema ? '' : cinemaShort(cinema)].filter(Boolean).map(esc).join(' · ');
  return `${dot(lvl)} <code>${fmtTime(start).padStart(8, ' ')}</code>  ${esc(fmtFormat(format))}${extra ? ' · ' + extra : ''}`;
};

// the full schedule for a movie, grouped by day
function showsText(s) {
  const days = Object.keys(s.shows ?? {}).sort();
  const head = `🎬 <b>${esc(s.name)}</b>\n${esc(scopeText())}`;
  if (!days.length) return `${head}\n\nNo shows yet. I'll tell you the moment one appears.`;
  const body = days.map(d => `<b>${fmtDate(d)}</b>\n` + s.shows[d].map(k => showLine(k, s.avail?.[k])).join('\n')).join('\n\n');
  return `${head}\n\n${body}\n\n${LEGEND}\n<a href="${s.link}">Book on District</a>`;
}

const fmtDate = d => { const x = new Date(d + 'T00:00:00Z'); return `${DAYS[x.getUTCDay()]} ${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}`; };

// ---------- one show, every seat count ----------
// Watches ONE show and messages on every change in the seats left, per class (a seat booked or freed).
// The show is found by movie page + language + screen label + time window, not by a fixed session id.
const SEAT_WATCH = {
  key: 'avengers-luxon-2026-12-18-10am',
  title: 'Avengers: Doomsday (English)',
  page: '/movies/avengers-doomsday-movie-tickets-in-vizag-MV176735',
  frmtid: 'mm5dpqtqjz',             // English
  date: '2026-12-18',
  label: 'Q LUXON LED',
  cinema: 'AAA Cinemas',
  when: '10 AM show',
  from: '09:30', to: '10:59',       // the 10 AM show
};
// One-time clean-up: every earlier alert (watchlist + their saved shows) is removed when this lands on the phone.
const RESET_MARK = 'only-luxon-10am-2026-12-18';

// every show session on a District movie page, with its seat counts per class
function sessions(html) {
  const t = html.replace(/\\"/g, '"'), out = new Map();
  for (const [j] of t.matchAll(/\{"sid":"[^"]+","pid".*?"encSessionId":"[^"]+"\}/g)) {
    try { const s = JSON.parse(j); out.set(s.sid, s); } catch {}
  }
  return [...out.values()];
}

const seatLines = (areas, before) => areas.map(a => {
  const was = before?.[a.label]?.left, d = was === undefined ? 0 : a.left - was;
  const delta = d < 0 ? `  <b>${was} → ${a.left}</b> (${-d} booked)` : d > 0 ? `  <b>${was} → ${a.left}</b> (${d} freed)` : '';
  return `${a.left === 0 ? '🔴' : a.left <= 5 ? '🟡' : '🟢'} ${esc(a.name)} ₹${a.price}: <b>${a.left}</b>/${a.total} left${delta}`;
}).join('\n');

async function checkSeats() {
  const W = SEAT_WATCH, st = (state.seat ??= {});
  if (st.key !== W.key) { state.seat = { key: W.key, reset: st.reset }; return checkSeats(); }
  if (st.done) return;
  const nowIst = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 16);
  const link = `${BASE}${W.page}?fromdate=${W.date}&frmtid=${W.frmtid}`;
  const head = `🎬 <b>${esc(W.title)}</b>\n${esc(W.cinema)} · ${esc(W.label)} · ${fmtDate(W.date)} · ${esc(W.when)}`;
  if (nowIst > `${W.date}T${W.to}`) {
    st.done = true;
    await say(`${head}\n\n🏁 Showtime has passed. Seat alerts for this show have stopped.`);
    return;
  }
  let list;
  try { list = sessions(await get(`${W.page}?fromdate=${W.date}&frmtid=${W.frmtid}`)); }
  catch (e) {
    console.error('seats:', e.message);
    const hour = nowIst.slice(0, 13);
    if (st.errHour !== hour) { st.errHour = hour; await say(`⚠️ Couldn't read District for the ${esc(W.label)} show (${esc(e.message)}). Still trying every 10 seconds.`); }
    return;
  }
  const hit = list.find(s => s.showDate === W.date && (s.premiumLabel || '').toUpperCase() === W.label
    && s.showTimeLocal.slice(11, 16) >= W.from && s.showTimeLocal.slice(11, 16) <= W.to);
  if (!hit) {
    console.log(`seats: no ${W.label} show ${W.from}-${W.to} on ${W.date} (${list.length} sessions on the page)`);
    if (list.length && st.seen !== false) { st.seen = false; await say(`${head}\n\n${st.areas ? '❌ The show is no longer listed on District.' : "🔎 The show isn't listed on District yet. I'll tell you when it appears."}`); }
    return;
  }
  const areas = (hit.areas || []).map(a => ({ name: a.label[0] + a.label.slice(1).toLowerCase(), label: a.label, left: a.sAvail, total: a.sTotal, price: a.price }));
  const now = Object.fromEntries(areas.map(a => [a.label, { left: a.left }]));
  const left = areas.reduce((n, a) => n + a.left, 0);
  const seatLink = `<a href="${BASE}/movies/seat-layout/${hit.fid.toLowerCase()}?encsessionid=${hit.encSessionId}&amp;fromdate=${W.date}&amp;freeseating=false&amp;fromsessions=true&amp;type=MOVIES">Open seats on District</a>`;
  const show = `${head}\n<b>${fmtTime(hit.showTimeLocal)}</b> · ${esc(hit.audi || '')} · ${esc(hit.scrnFmt || '')}`;
  const before = st.areas, wasLeft = st.left;
  console.log(`seats: ${hit.showTimeLocal} ${areas.map(a => `${a.label} ${a.left}/${a.total}`).join(', ')}`);
  if (!before || st.seen === false) await say(`${st.reset ? st.reset + '\n\n' : ''}🪑 <b>Now watching every seat change</b>\n${show}\n\n${seatLines(areas)}\nTotal left: <b>${left}</b>\n\nChecked every 10 seconds until showtime.\n${seatLink}`);
  else if (areas.some(a => before[a.label]?.left !== a.left)) {
    const d = left - wasLeft;
    await say(`🔔 <b>Seats changed</b> ${d < 0 ? `(${-d} booked)` : d > 0 ? `(${d} freed)` : ''}\n${show}\n\n${seatLines(areas, before)}\nTotal left: <b>${wasLeft} → ${left}</b>\n${seatLink}`);
  }
  delete st.reset;
  st.seen = true; st.areas = now; st.left = left;
}

// removes every earlier alert once (the watchlist and what it had sent)
function resetOnce() {
  if (state.resetMark === RESET_MARK) return;
  const n = watchlist.length;
  watchlist = []; state.movies = {};
  state.resetMark = RESET_MARK;
  (state.seat ??= {}).reset = `🧹 Removed all earlier alerts${n ? ` (${n} movie${n > 1 ? 's' : ''})` : ''}.`;
  console.log('reset: watchlist cleared');
}

// ---------- stopped ----------
// Everything is off (his word, 2026-12-23): no District checks, no seat watch, nothing on the list.
// The bot stays up only to say so, and to pick up the next version when it is pushed.
const STOPPED = true;
const STOP_MARK = 'stopped-2026-12-23';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function stopped() {
  watchlist = []; state.movies = {};
  state.seat = { key: SEAT_WATCH.key, done: true };
  if (state.stoppedSaid !== STOP_MARK) {
    await say('⏹ <b>All watching is stopped.</b>\nNo shows, no seats, nothing on the list. No more alerts until the new watcher is set up.');
    state.stoppedSaid = STOP_MARK;
  }
  save();
  if (!process.env.LOOP) return;
  console.log(new Date().toISOString(), 'stopped: watching nothing');
  const started = Date.now();
  while (Date.now() - started < 5 * 60e3) { // then run.sh pulls the code and starts again
    if (!TOKEN || !CHAT || DRY) { await sleep(10e3); continue; }
    try {
      const updates = await tg('getUpdates', { offset: state.telegramOffset, timeout: 8, allowed_updates: ['message'] });
      for (const u of updates) {
        state.telegramOffset = u.update_id + 1;
        if (u.message?.text && String(u.message.chat.id) === String(CHAT)) await say('⏹ Nothing is being watched. The watcher is stopped.');
      }
      save();
    } catch (e) { console.error('Telegram:', e.message); await sleep(15e3); }
  }
  save();
}

// ---------- main ----------
async function main() {
  if (process.env.SEND_TEST) {
    // exit 2 = token wrong, 3 = bot can't message you yet, 4 = no secrets
    let reach;
    try { reach = `District reachable ✓ (${(await catalogue()).size} movies listed)`; } catch (e) { reach = `⚠️ District not reachable from here: ${e.message}`; }
    console.log(reach);
    if (!TOKEN || !CHAT) { console.log('TELEGRAM: no token or Id saved'); process.exitCode = 4; return; }
    let me;
    try { me = await tg('getMe', {}); } catch (e) { console.log(`TELEGRAM: the token was refused (${e.message}). It must look like 123456789:ABC... copied whole from BotFather.`); process.exitCode = 2; return; }
    try {
      await say(`✅ <b>Ticket alerts is live</b>\n${esc(reach)}\nWatching: ${esc(scopeText())}\n\nSend a movie name to watch it.`);
      console.log(`TELEGRAM: test message sent by @${me.username} ✓`);
    } catch (e) {
      console.log(`TELEGRAM: @${me.username} can't message you yet (${e.message}). Open @${me.username} in Telegram, press START, and check the Id is ${CHAT}.`);
      process.exitCode = 3;
    }
    return;
  }

  if (STOPPED) return stopped();
  resetOnce();
  if (process.env.LOOP) return loop();
  try { await readCommands(); } catch (e) { console.error('Telegram commands:', e.message); }
  await checkDistrict();
  await checkSeats();
  save();
}

function save() {
  if (DRY) return; // a dry run never changes what has been alerted
  write('state.json', state);
  write('watchlist.json', watchlist);
}

// Runs forever: answers Telegram within seconds, checks District every 10 minutes and right after a /watch.
async function loop() {
  const EVERY = 10 * 60 * 1000, SEATS_EVERY = 10 * 1000;
  let last = 0, lastSeats = 0;
  console.log(new Date().toISOString(), 'bot running');
  const started = Date.now();
  for (;;) {
    if (Date.now() - started > 5 * 60e3) { save(); process.exit(0); } // run.sh pulls code fixes and starts again
    if (Date.now() - last >= EVERY) {
      try { await checkDistrict(); } catch (e) { console.error('check:', e.message); }
      last = Date.now();
      save();
    }
    if (Date.now() - lastSeats >= SEATS_EVERY) {
      try { await checkSeats(); } catch (e) { console.error('seats:', e.message); }
      lastSeats = Date.now();
      save();
    }
    if (!TOKEN || !CHAT || DRY) { await new Promise(r => setTimeout(r, SEATS_EVERY)); continue; }
    try {
      if (await readCommands(8)) last = 0; // a new movie: check it now
      save();
    } catch (e) {
      console.error('Telegram:', e.message);
      await new Promise(r => setTimeout(r, 15000));
    }
  }
}

async function checkDistrict() {
  if (!watchlist.length) return;
  // a new cinema / dates / language (or a new show format) starts from a fresh list instead of a flood of "changes"
  const scope = JSON.stringify(['v2', config.cinema, config.dates, config.language]);
  if (state.scope !== scope) { resetShows(); state.scope = scope; }
  let cat;
  try {
    cat = await catalogue();
    state.lastError = null;
  } catch (e) {
    console.error(e.message);
    const today = new Date().toISOString().slice(0, 10);
    if (state.lastErrorDay !== today) { state.lastErrorDay = today; await say(`⚠️ Couldn't reach District (${esc(e.message)}). I'll keep trying.`); }
  }
  if (cat) for (const entry of watchlist) {
    const title = entry.title ?? entry, k = keyOf(title);
    const s = (state.movies[k] ??= {});
    const found = findMovie(entry, cat);
    if (!found) {
      console.log(`${title}: not on District yet`);
      if (!s.notFoundSaid) { s.notFoundSaid = true; await say(`🔎 <b>${esc(title)}</b> isn't on District yet. I'll tell you when it appears.`); }
      continue;
    }
    Object.assign(s, found);
    const path = `/movies/${found.slug}-movie-tickets-in-${config.city}-${found.mv}`;
    const dates = config.dates?.length ? config.dates : [null];
    const now = {}, availNow = {}; let failed = false;
    let groups;
    try { groups = languageGroups(await get(path)); } catch (e) { console.error(`${title}: ${e.message}`); continue; }
    const wantLang = (config.language || '').toLowerCase();
    let picked = wantLang ? groups.filter(g => g.lang?.toLowerCase() === wantLang) : groups;
    if (!groups.length) picked = [{ lang: '', id: '' }]; // page without language groups: take what it shows
    s.langs = groups.map(g => g.lang);
    for (const g of picked) for (const d of dates) {
      const q = [d && `fromdate=${d}`, g.id && `frmtid=${g.id}`].filter(Boolean).join('&');
      let list;
      try { list = screenings(await get(q ? `${path}?${q}` : path)); } catch (e) { console.error(`${title} ${g.lang} ${d}: ${e.message}`); failed = true; break; }
      if (!s.name && list[0]?.movie) s.name = list[0].movie;
      for (const x of list) {
        if (g.id && x.fmt && x.fmt !== g.id) continue; // another language
        if (d && !x.start.startsWith(d)) continue; // District falls back to another date when this one has none
        if (config.cinema && !x.cinema.toLowerCase().includes(config.cinema.toLowerCase())) continue;
        x.lang = picked.length > 1 ? g.lang : '';
        (now[x.start.slice(0, 10)] ??= new Set()).add(showKey(x));
        if (x.avail in LEVEL) availNow[showKey(x)] = LEVEL[x.avail];
      }
      if (failed) break;
    }
    if (failed) continue;
    s.name ??= pretty(found.slug);

    const before = s.shows ?? null, after = Object.fromEntries(Object.entries(now).map(([d, v]) => [d, [...v].sort()]));
    const q0 = [config.dates?.length && `fromdate=${config.dates[0]}`, picked.length === 1 && picked[0].id && `frmtid=${picked[0].id}`].filter(Boolean).join('&');
    s.link = `${BASE}${path}${q0 ? '?' + q0 : ''}`;
    if (wantLang && groups.length && !picked.length) console.log(`${title}: no ${config.language} shows listed (has ${s.langs.join(', ')})`);

    // what changed, grouped by day
    const sections = { added: {}, removed: {}, opened: {} };
    const put = (kind, d, line) => (sections[kind][d] ??= []).push(line);
    if (before) for (const d of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      const b = new Set(before[d] ?? []), a = new Set(after[d] ?? []);
      for (const k of a) if (!b.has(k)) put('added', d, showLine(k, availNow[k]));
      for (const k of b) if (!a.has(k)) put('removed', d, showLine(k, s.avail?.[k]).replace(/^\S+/, '✖️'));
    }
    // seats opening in a show that was already there: sold out -> filling fast / open, filling fast -> open
    if (before) for (const [k, lvl] of Object.entries(availNow)) {
      const was = s.avail?.[k];
      if (was !== undefined && lvl > was && before[k.slice(0, 10)]?.includes(k)) put('opened', k.slice(0, 10), showLine(k, lvl) + `  ${dot(was)}→${dot(lvl)}`);
    }
    const block = (title, obj) => Object.keys(obj).length
      ? `${title}\n` + Object.keys(obj).sort().map(d => `<b>${fmtDate(d)}</b>\n${obj[d].join('\n')}`).join('\n') : '';
    const changes = [block('🪑 <b>Seats opened</b>', sections.opened), block('🆕 <b>New shows</b>', sections.added), block('❌ <b>Shows removed</b>', sections.removed)].filter(Boolean);

    const count = Object.values(after).flat().length;
    console.log(`${title}: ${found.mv} -> ${count} shows in scope, ${changes.length} change group(s)`);
    s.shows = after; s.avail = availNow;
    if (before === null) await say(showsText(s) + `\n\nI'll ping you on any change.`);
    else if (changes.length) await say(`🔔 <b>${esc(s.name)}</b>\n${esc(scopeText())}\n\n${changes.join('\n\n')}\n\n<a href="${s.link}">Book on District</a>  ·  /list for all shows`);

  }
}

main().catch(async e => { console.error(e); process.exitCode = 1; });
