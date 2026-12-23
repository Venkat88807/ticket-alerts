// Ticket watcher: the cinemas you choose (config.json), the movies you pick, the screens you prefer.
// Two sources, both read as any visitor's browser reads them: District (district.in) and Justickets (justickets.in),
// whose open data carries seats per class for every show and the exact free seats of one show.
// BookMyShow is not a source: its pages sit behind a bot check, and this never tries to pass one.
// A Telegram bot that runs on an Android phone in Termux (run.sh). No dependencies (Node 20+).
// District refuses cloud servers, so it runs on a home or mobile connection.
//
// What it tells you:
//   - booking opened: a new show of a watched movie on a watched screen (a new date, or a show added to a date)
//   - seats freed: a class of a watched show has more seats than before (sold out -> open, a few left -> more, a block released)
//   - a live board per movie, edited in place, with the seats left in every upcoming show
// A show is watched until its own start time, never after it. Nothing is read from District while nothing is watched.
//
// A watch covers every day, one day, or one show; a one-day or one-show watch ends by itself when its last show starts.
//
// Where the numbers come from: the cinema's show list on District (seats left per class, per show), not the live seat map.
// District refreshes those counts in batches minutes apart, and they have read a few seats above the seat map (README).
//
// Env: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (or in $DATA_DIR/secrets.env)
//      DATA_DIR    where state.json lives (default: this folder)
//      DRY_RUN=1   print messages instead of sending them, read no Telegram messages
//      SEND_TEST=1 send one "bot is live" message and stop
//      LOOP=1      run forever (run.sh)

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const CODE = fileURLToPath(new URL('.', import.meta.url));
const DATA = process.env.DATA_DIR || CODE;
mkdirSync(DATA, { recursive: true });
const readIn = (dir, f, d) => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { return d; } };

// secrets.env: KEY=value lines, read only when the env var is not already set
try {
  for (const line of readFileSync(join(DATA, 'secrets.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}

export const config = {
  // prefer = the screens a new watch starts on there, star = the one he likes most; a cinema without them is watched whole.
  // on = searched when he sends a movie name (he switches the others on with /cinemas)
  cinemas: [{ id: 'aaa', on: true, name: 'AAA Cinemas', path: '/movies/aaa-cinemas-vizag-CD1102411', prefer: ['SCREEN 7', 'SCREEN 5'], star: 'SCREEN 7' }],
  hotEvery: 60,                       // seconds between reads of a date that has watched shows
  coldEvery: 180,                     // seconds between reads of a date that has none (a new show can still appear there)
  gap: 5,                             // at least this many seconds between two requests to District
  few: 10,                            // "a few left": any seat freed in a class this low is an alert
  jump: 8,                            // this many seats freed at once is an alert whatever was left
  ...readIn(CODE, 'config.json', {}), ...readIn(DATA, 'config.json', {}),
};

export const state = readIn(DATA, 'state.json', {});
for (const k of ['movies', 'seat', 'scope', 'resetMark', 'stoppedSaid', 'lastError', 'lastErrorDay']) delete state[k]; // the old bot's
state.telegramOffset ??= 0;
state.watches ??= [];
state.dates ??= {};
state.on ??= {};
if (Array.isArray(state.dates)) state.dates = { [config.cinemas[0].id]: state.dates };   // from before there was more than one cinema
for (const w of state.watches) w.cinema ??= config.cinemas[0].id;
export const cin = id => config.cinemas.find(c => c.id === id) ?? config.cinemas[0];
const isJT = c => c.source === 'justickets';
const srcName = c => isJT(c) ? 'Justickets' : 'District';
// a cinema that moved to another source (Sangam: District's counts there were not live): its watches start again, quietly
for (const w of state.watches) {
  const src = cin(w.cinema).source ?? 'district';
  if ((w.src ?? 'district') !== src) { w.src = src; w.exact = false; w.resync = true; }
}
const isOn = c => state.on[c.id] ?? !!c.on;
const active = () => config.cinemas.filter(isOn);
state.menus ??= {};
state.n ??= 0;

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT = process.env.TELEGRAM_CHAT_ID;
const DRY = !!process.env.DRY_RUN;
const BASE = 'https://www.district.in';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

// Everything that touches the outside world goes through here, so tests can replace it.
export const io = {
  now: () => Date.now(),
  async page(path) {
    const r = await fetch(BASE + path, { headers: { 'user-agent': UA, 'accept-language': 'en-IN,en;q=0.9' } });
    if (!r.ok) { const e = new Error(`District answered ${r.status}`); e.status = r.status; throw e; }
    return r.text();
  },
  async tg(method, body) {
    if (!TOKEN) throw new Error('TELEGRAM_BOT_TOKEN is not set');
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!j.ok) throw new Error(`Telegram ${method}: ${j.description}`);
    return j.result;
  },
  async json(url) {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' } });
    if (!r.ok) { const e = new Error(`Justickets answered ${r.status}`); e.status = r.status; throw e; }
    return r.json();
  },
  sleep: ms => new Promise(r => setTimeout(r, ms)),
  log: (...a) => console.log(...a),
};

// ---------- small helpers ----------
const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const slug = s => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const pretty = s => s.split('-').map(w => w[0]?.toUpperCase() + w.slice(1)).join(' ');
const nice = label => label.toLowerCase().replace(/(^|[\s(-])[a-z]/g, c => c.toUpperCase()).replace(/\b\w*\d\w*\b/g, m => m.toUpperCase());   // "4K", "3D" stay as they are
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const IST = 5.5 * 3600e3;
const istDay = (ms = io.now()) => new Date(ms + IST).toISOString().slice(0, 10);
const fmtDate = d => { const x = new Date(d + 'T00:00:00Z'); return `${DAYS[x.getUTCDay()]} ${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}`; };
const fmtTime = hhmm => { let [h, m] = hhmm.split(':').map(Number); const ap = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12; return `${h}:${String(m).padStart(2, '0')} ${ap}`; };
const clock = (ms = io.now()) => fmtTime(new Date(ms + IST).toISOString().slice(11, 16));
const screenName = audi => /^SCREEN \d+$/.test(audi) ? 'Screen ' + audi.slice(7) : nice(audi);
const screenShort = audi => /^SCREEN \d+$/.test(audi) ? 'S' + audi.slice(7) : nice(audi);
const cinemaLink = (c, date) => isJT(c) ? `https://www.justickets.in/${c.city}/${c.theatre}` : `${BASE}${c.path}?fromdate=${date}`;

// ---------- Telegram ----------
// Messages are Telegram HTML: <b>, <code>, <a>. Anything from outside goes through esc().
const plain = t => t.replace(/<a href="([^"]*)">([^<]*)<\/a>/g, '$2 ($1)').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const markup = buttons => buttons?.length ? { inline_keyboard: buttons.map(row => row.map(([text, data]) => ({ text, callback_data: data }))) } : undefined;
// quiet = no sound on his phone (boards, answers to his own taps); alerts are never quiet
export async function send(text, { quiet = false, buttons } = {}) {
  if (DRY || !TOKEN || !CHAT) {
    io.log(`--- message${quiet ? ' (quiet)' : ''} ---\n${plain(text)}${buttons ? '\n' + buttons.map(r => r.map(b => `[${b[0]}]`).join(' ')).join('\n') : ''}\n---------------`);
    return 0;
  }
  const m = await io.tg('sendMessage', { chat_id: CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true, disable_notification: quiet, reply_markup: markup(buttons) });
  return m.message_id;
}
async function edit(id, text, buttons) {
  if (DRY || !TOKEN || !CHAT) { io.log(`--- board edit ---\n${plain(text)}\n---------------`); return true; }
  try {
    await io.tg('editMessageText', { chat_id: CHAT, message_id: id, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: markup(buttons) });
    return true;
  } catch (e) {
    if (/not modified/i.test(e.message)) return true;
    if (/not found|can't be edited|MESSAGE_ID_INVALID/i.test(e.message)) return false; // he deleted it: a new one is sent
    throw e;
  }
}

// ---------- District: the cinema's page for one date ----------
// One request carries every show of that date at the cinema: movie, language, screen, start time, seats left per class.
export function parseCinema(html) {
  const t = html.replace(/\\"/g, '"');
  const dm = t.match(/"sessionDates":\[([^\]]*)\]/);
  if (!dm) throw new Error("District's page had no show data");
  const dates = [...dm[1].matchAll(/"(\d{4}-\d\d-\d\d)"/g)].map(m => m[1]);
  const movies = new Map();
  for (const [j] of t.matchAll(/\{"id":"[A-Za-z0-9]+","frmtId":"[^"]*","label":"[^{}]*?"contentId":\d+\}/g)) {
    try { const m = JSON.parse(j); movies.set(m.id, { name: m.name || m.label, lang: m.lang || '', fmt: m.scrnFmt || '' }); } catch {}
  }
  const shows = new Map();
  for (const [j] of t.matchAll(/\{"sid":"[^"]+","pid".*?"encSessionId":"[^"]+"\}/g)) {
    let s; try { s = JSON.parse(j); } catch { continue; }
    const mv = movies.get(s.mid); const at = Date.parse(s.showTimeISO);
    if (!mv || !s.showDate || !Number.isFinite(at)) continue;
    shows.set(s.sid, {
      sid: s.sid, date: s.showDate, at, time: s.showTimeLocal.slice(11, 16),
      audi: s.audi || '', label: s.premiumLabel || '', fmt: s.scrnFmt || mv.fmt, lang: s.lang || mv.lang,
      name: mv.name, key: slug(mv.name),
      areas: (s.areas || []).map(a => ({ label: a.label, left: a.sAvail, total: a.sTotal, price: a.price })),
    });
  }
  return { dates, shows: [...shows.values()].sort((a, b) => a.at - b.at) };
}

const pages = {};    // cinema id -> date -> { at, shows } : the latest read of each date
const lastRead = {}; // "cinema|date" -> ms
const sweptAt = {};  // cinema id -> ms

// Would this read make a sound on his phone (a new show, or seats freed that matter)?
function wouldAlert(c, date, shows) {
  const now = io.now();
  return state.watches.some(w => w.cinema === c.id && !isQuiet(w, date, now) && shows.some(s => {
    if (s.at <= now || !isMovie(w, s) || (w.lang && s.lang !== w.lang) || !onScreen(w, s) || !inScope(w, s)) return false;
    const old = w.shows[s.sid];
    if (!old) return true;
    return s.areas.some(a => { const b = old.areas.find(x => x.label === a.label); return b && a.left > b.left && isLoud(w, b.left, a.left); });
  }));
}

// ---------- Justickets: one open file per city, one per movie ----------
// The city file says which movies play at which theatre; a movie's file carries every show of it in the city with the seats
// left per class. Both are plain public files, refreshed about every two minutes. A read covers every date of the theatre at once.
const JT = 'https://data.justickets.co/datapax';
const jtCache = new Map();   // url -> { at, data }: two theatres read in the same minute share the files
async function jtGet(file) {
  const url = `${JT}/${file}`, hit = jtCache.get(url);
  if (hit && io.now() - hit.at < 50e3) return hit.data;
  const data = await io.json(url);
  jtCache.set(url, { at: io.now(), data });
  return data;
}
async function jtShows(c) {
  const city = await jtGet(`JUSTICKETS.${c.city}.v1.json`);
  const th = (city.theatres ?? []).find(t => t.url === c.theatre);
  if (!th) return [];   // not listed right now: nothing is on sale there
  const playing = new Set((city.filters ?? []).filter(f => f.theatre === th.id).map(f => f.movie));
  const shows = new Map();
  for (const m of (city.movies ?? []).filter(m => playing.has(m.id))) {
    let file; try { file = await jtGet(`JUSTICKETS.${c.city}.${m.url}.v1.json`); } catch (e) { io.log('justickets', m.url, e.message); continue; }
    for (const x of file.sessions ?? []) {
      const at = Date.parse(x.time);
      if (x.screen?.theatre?.url !== c.theatre || !Number.isFinite(at)) continue;
      shows.set(x.id, {
        sid: x.id, date: x.time.slice(0, 10), at, time: x.time.slice(11, 16),
        audi: x.screen.name || '', label: '', fmt: x.experiences?.find(e => /^(\dD|IMAX|4DX)/i.test(e)) || '', lang: x.language || m.language || '',
        name: m.name, key: slug(m.name),
        areas: (x.classes ?? []).map(a => ({ label: a.name, left: a.availability, total: a.total_seats, price: a.price })).sort((p, q) => p.label.localeCompare(q.label)),   // the file lists them in no fixed order
      });
    }
  }
  return [...shows.values()].sort((a, b) => a.at - b.at);
}
// the free seats of one show right now, by class: { Premium: ['H4', 'H6'] }
async function jtSeats(sid) {
  const a = await io.json(`https://pm.justickets.co/availability?session_id=${sid}&channel=JUSTICKETS-WEB&platform=WEB`);
  const out = {};
  for (const id of a.availableSeats ?? []) { const i = id.lastIndexOf('_'); (out[id.slice(0, i)] ??= []).push(id.slice(i + 1)); }
  const order = x => [x.replace(/\d+$/, ''), Number(x.match(/\d+$/)?.[0] ?? 0)];
  for (const k of Object.keys(out)) out[k].sort((p, q) => { const [a1, a2] = order(p), [b1, b2] = order(q); return a1.localeCompare(b1) || a2 - b2; });
  return out;
}
async function readJT(c) {
  const shows = await jtShows(c), now = io.now(), today = istDay();
  const byDay = {};
  for (const s of shows) if (s.date >= today) (byDay[s.date] ??= []).push(s);
  // every date it has shows on, plus the dates a watch still holds shows for (so a pulled show is noticed)
  const held = state.watches.filter(w => w.cinema === c.id).flatMap(w => Object.values(w.shows).map(x => x.date));
  const dates = [...new Set([...Object.keys(pages[c.id] ?? {}), ...Object.keys(byDay), ...held])].filter(d => d >= today).sort();
  lastRead[`${c.id}|*`] = now;
  pages[c.id] = {};
  state.dates[c.id] = Object.keys(byDay).sort();
  io.log(new Date().toISOString(), `read ${c.id}: ${shows.length} shows on ${Object.keys(byDay).length} dates`);
  for (const d of dates) { pages[c.id][d] = { at: now, shows: byDay[d] ?? [] }; await processPage(c, d, byDay[d] ?? []); }
}

async function readDate(c, date) {
  if (isJT(c)) return readJT(c);
  const get = async () => { const p = parseCinema(await io.page(`${c.path}?fromdate=${date}`)); p.shows = p.shows.filter(s => s.date === date); return p; }; // District shows another date when this one has no shows
  let p = await get();
  // District's counts flicker between reads. Before an alert, read once more: only what both reads agree on counts
  // (a show in both, and the lower of the two seat counts).
  if (wouldAlert(c, date, p.shows)) {
    await io.sleep(2500);
    const again = await get(), first = new Map(p.shows.map(s => [s.sid, s]));
    again.shows = again.shows.filter(s => first.has(s.sid) || state.watches.some(w => w.shows[s.sid]));
    for (const s of again.shows) for (const a of s.areas) {
      const b = first.get(s.sid)?.areas.find(x => x.label === a.label);
      if (b && b.left < a.left) a.left = b.left;
    }
    p = again;
  }
  lastRead[`${c.id}|${date}`] = io.now();
  (pages[c.id] ??= {})[date] = { at: io.now(), shows: p.shows };
  io.log(new Date().toISOString(), `read ${c.id} ${date}: ${p.shows.length} shows`);
  const today = istDay();
  if (p.dates.length) state.dates[c.id] = [...new Set(p.dates)].filter(d => d >= today).sort();
  for (const d of Object.keys(pages[c.id])) if (d < today) { delete pages[c.id][d]; delete lastRead[`${c.id}|${d}`]; }
  await processPage(c, date, p.shows);
  return p;
}

// every open date of one cinema, read once (when he picks a movie, and for /movies); the regular loop reads one date at a time
async function sweep(c) {
  if (io.now() - (sweptAt[c.id] ?? 0) < 60e3) return;
  if (isJT(c)) { await readJT(c); sweptAt[c.id] = io.now(); return; }
  const today = istDay();
  await readDate(c, today);
  for (const d of state.dates[c.id] ?? []) if (d !== today) { await io.sleep(300); try { await readDate(c, d); } catch (e) { io.log('sweep', c.id, d, e.message); } }
  sweptAt[c.id] = io.now();
}
// the cinemas he searches (and any others named), side by side; fails only when none could be read
async function sweepAll(ids = []) {
  const list = [...new Set([...active(), ...ids.map(cin)])];
  const done = await Promise.allSettled(list.map(sweep));
  for (const [i, r] of done.entries()) if (r.status === 'rejected') io.log('sweep', list[i].id, r.reason?.message);
  if (done.length && done.every(r => r.status === 'rejected')) throw done[0].reason;
}
const cachedShows = cid => Object.values(pages[cid] ?? {}).flatMap(p => p.shows).filter(s => s.at > io.now());

// the movies booking now at the cinemas he searches: key -> { name, key, langs, at: [cinema ids], star }
function allMovies(ids = active().map(c => c.id)) {
  const out = new Map();
  for (const id of ids) for (const s of cachedShows(id)) {
    const m = out.get(s.key) ?? out.set(s.key, { name: s.name, key: s.key, langs: new Set(), at: [], star: false }).get(s.key);
    if (s.lang) m.langs.add(s.lang);
    if (!m.at.includes(id)) m.at.push(id);
    if (cin(id).prefer?.includes(s.audi)) m.star = true;
  }
  return out;
}

// District's own list of movies, now showing and upcoming, for a movie the cinema does not have yet
async function catalogue() {
  const map = new Map();
  for (const p of ['/movies/', '/movies/upcoming-movies']) {
    try {
      const html = await io.page(p);
      for (const [, s] of html.matchAll(/\/movies\/([a-z0-9-]+?)-movie-tickets(?:-in-[a-z0-9-]+)?-MV\d+/g)) map.set(s, pretty(s));
    } catch (e) { io.log('catalogue', p, e.message); }
  }
  return map;
}

// ---------- watches ----------
const wordsMatch = (q, key) => { const have = key.split('-'); return q.split('-').every(w => have.some(k => k.startsWith(w))); };
const isMovie = (w, s) => w.exact ? s.key === w.key : (s.key === w.key || wordsMatch(w.key, s.key));
const onScreen = (w, s) => !w.screens || w.screens.includes(s.audi);
// What a watch covers: every day, one day, or one show (his pick). A day or a show watch ends by itself.
const inScope = (w, s) => (!w.date || s.date === w.date) && (!w.only || s.sid === w.only);
const scopeText = w => w.only ? `only the ${fmtTime(w.onlyTime)} show, ${fmtDate(w.date)}` : w.date ? `${fmtDate(w.date)} only` : 'every day';
const keyAt = (m, id) => m.keys?.[id] ?? m.key;
const title = w => `${esc(w.name)}${w.lang ? ' · ' + esc(w.lang) : ''}`;
const screensText = w => !w.screens ? 'all screens' : w.screens.map(a => (a === cin(w.cinema).star ? '⭐ ' : '') + screenName(a)).join(' + ');
const mark = (c, s) => c.star && s.audi === c.star ? '⭐' : '▫️';
// A date's first read is the starting point, not news, when the date was already open as the watch began
// (or, when District could not be read as the watch began, for its first ten minutes). A date that opens later is news.
const isQuiet = (w, date, now) => !w.read?.[date] && (!!w.quiet?.[date] || (!!w.blind && now - (w.since ?? 0) < 10 * 60e3));
// A freed seat is worth a sound when the class was sold out or nearly so, or when a block comes back at once.
const isLoud = (w, from, to) => w.every || from <= config.few || to - from >= config.jump;
const fmtName = f => f.split(/\s+/).map(x => /^(\d+D|MS|IMAX|4DX|ICE|RPX|EPIQ)$/i.test(x) ? x.toUpperCase() : nice(x)).join(' ');
const pack = s => ({ date: s.date, at: s.at, time: s.time, audi: s.audi, label: s.label, fmt: s.fmt, lang: s.lang, areas: s.areas.map(a => ({ ...a })) });

const seatsText = (areas, changes) => areas.map(a => {
  const c = changes?.find(x => x.label === a.label);
  return c ? `${esc(nice(a.label))} <b>${c.from} → ${c.to}</b>/${a.total}` : `${esc(nice(a.label))} <b>${a.left}</b>/${a.total}`;
}).join(' · ');
// two lines per show, for alerts
const showBlock = (c, s, changes) => `${mark(c, s)} <b>${fmtTime(s.time)}</b> · ${esc(screenName(s.audi))}${s.label ? ' · ' + esc(s.label) : ''}${s.fmt ? ' · ' + esc(fmtName(s.fmt)) : ''}${s.lang ? ' · ' + esc(s.lang) : ''}\n     ${seatsText(s.areas, changes)}`;
const byDate = (list, line) => {
  const days = {};
  for (const x of list) (days[x.date] ??= []).push(x);
  return Object.keys(days).sort().map(d => `<b>${fmtDate(d)}</b>\n${days[d].sort((a, b) => a.at - b.at).map(line).join('\n')}`).join('\n\n');
};

// One date's shows, against every watch (or one). Sends the alerts and marks the boards that changed.
export async function processPage(c, date, shows, only) {
  const now = io.now();
  for (const w of only ? [only] : state.watches.filter(w => w.cinema === c.id)) {
    if (w.date && w.date !== date) continue;   // a one-day watch has nothing to do with other days
    const quiet = isQuiet(w, date, now);
    (w.read ??= {})[date] = true;
    if (w.quiet) delete w.quiet[date];
    const any = shows.filter(s => isMovie(w, s) && s.at > now);
    if (any.length) {
      w.seenAt = now;
      if (!w.exact) { w.exact = true; w.key = any[0].key; w.name = any[0].name; w.due = true; } // a typed name found its movie
    }
    const mine = any.filter(s => (!w.lang || s.lang === w.lang) && inScope(w, s));
    const added = [], freed = [], removed = [], live = new Set();
    for (const s of mine.filter(s => onScreen(w, s))) {
      live.add(s.sid);
      const old = w.shows[s.sid];
      w.lastAt = Math.max(w.lastAt ?? 0, s.at);
      if (!old) { w.shows[s.sid] = pack(s); w.due = true; if (!quiet) added.push(s); continue; }
      const changes = [];
      for (const a of s.areas) {
        const b = old.areas.find(x => x.label === a.label);
        if (b && a.left > b.left) changes.push({ label: a.label, from: b.left, to: a.left });
      }
      if (JSON.stringify(old.areas) !== JSON.stringify(s.areas) || old.miss) { w.shows[s.sid] = pack(s); w.due = true; }
      if (!quiet && changes.some(c => isLoud(w, c.from, c.to))) freed.push({ s, changes });
    }
    for (const [sid, old] of Object.entries(w.shows)) {
      if (old.date !== date || live.has(sid)) continue;
      if (old.at <= now) { delete w.shows[sid]; w.due = true; continue; }   // it has started: dropped without a word
      if (!old.miss) { old.miss = 1; continue; }                            // gone from one read: wait for the next before saying so
      delete w.shows[sid]; w.due = true;
      if (!quiet) removed.push({ ...old, sid });
    }
    // the movie has shows that day, but none on his screens: said once per date
    const others = mine.filter(s => !onScreen(w, s));
    w.other ??= {};
    let elsewhere = '';
    if (w.screens && !w.only && others.length && !live.size && !w.other[date]) {
      w.other[date] = true;
      if (!quiet) elsewhere = `🎟 <b>${fmtDate(date)}</b>: booking is open, but not on ${screensText(w)} yet.\nNow on ${[...new Set(others.map(s => esc(screenName(s.audi))))].join(', ')}. I'll tell you when your screen opens.`;
    }
    if (live.size) delete w.other[date];

    // Justickets can say which seats: the free ones in each class that just gained seats, when they are few enough to read
    if (isJT(c)) for (const f of freed.slice(0, 4)) {
      try {
        const free = await jtSeats(f.s.sid);
        const lines = f.changes.flatMap(ch => { const l = free[ch.label]; return l?.length && l.length <= 16 ? [`${esc(nice(ch.label))}: ${l.join(', ')}`] : []; });
        if (lines.length) f.s = { ...f.s, seats: `\n     Free now: ${lines.join(' · ')}` };
      } catch (e) { io.log('seats', e.message); }
    }
    const parts = [];
    if (added.length) parts.push(`🎟 <b>Booking opened</b>\n${byDate(added, s => showBlock(c, s))}`);
    if (freed.length) parts.push(`🪑 <b>Seats freed</b>\n${byDate(freed.map(f => ({ ...f.s, changes: f.changes })), s => showBlock(c, s, s.changes) + (s.seats ?? ''))}`);
    if (removed.length) parts.push(`❌ <b>Show removed</b>\n${byDate(removed, s => showBlock(c, s))}`);
    if (elsewhere) parts.push(elsewhere);
    if (parts.length) await send(`🎬 <b>${title(w)}</b>\n${esc(c.name)}\n\n${parts.join('\n\n')}\n\n<a href="${cinemaLink(c, date)}">Open ${isJT(c) ? esc(c.name) : fmtDate(date)} on ${srcName(c)}</a>`, { buttons: [[['⏹ Stop this watch', `x:${w.id}`]]] });
  }
}

// Shows that have started leave every watch; a movie that has left the cinema ends its watch.
export async function expire() {
  const now = io.now();
  for (const w of [...state.watches]) {
    for (const [sid, s] of Object.entries(w.shows)) if (s.at <= now) { delete w.shows[sid]; w.due = true; }
    const today = istDay(now);
    for (const k of ['read', 'other', 'quiet']) for (const d of Object.keys(w[k] ?? {})) if (d < today) delete w[k][d];
    const none = !Object.keys(w.shows).length;
    const why = w.only && now >= w.onlyAt ? `The ${fmtTime(w.onlyTime)} show on ${fmtDate(w.date)} at ${esc(cin(w.cinema).name)} has started.`
      : w.date && (w.date < today || (none && w.lastAt && now >= w.lastAt)) ? `The last show on ${fmtDate(w.date)} at ${esc(cin(w.cinema).name)} has started.`
      : !w.date && none && w.seenAt && now - w.seenAt > 36 * 3600e3 ? `No shows left at ${esc(cin(w.cinema).name)}.` : '';
    if (why) {
      state.watches = state.watches.filter(x => x !== w);
      if (w.board?.id) await edit(w.board.id, `🏁 <b>${title(w)}</b>\n${why} This watch has ended.`).catch(() => {});
      await send(`🏁 <b>${title(w)}</b>\n${why} This watch has ended.`, { quiet: true });
    }
  }
}

// ---------- the live board: one message per watch, edited in place ----------
function boardText(w) {
  const c = cin(w.cinema), shows = Object.values(w.shows).sort((a, b) => a.at - b.at);
  const head = `👁 <b>${title(w)}</b>\n${esc(c.name)} · ${c.prefer ? screensText(w) + ' · ' : ''}${scopeText(w)}`;
  if (!shows.length) {
    const why = !w.seenAt ? "Not at this cinema yet. I'll tell you the moment booking opens."
      : `No upcoming shows${c.prefer ? ' on ' + screensText(w) : ''}${w.date ? ' on ' + fmtDate(w.date) : ''} right now. I'll tell you when one opens.`;
    return `${head}\n\n${why}`;
  }
  const manyLangs = new Set(shows.map(s => s.lang)).size > 1;
  const oneScreen = !c.prefer && new Set(shows.map(s => s.audi)).size === 1;   // a single-screen theatre: no need to name it on every line
  const line = s => `${mark(c, s)} <code>${fmtTime(s.time).padStart(8, ' ')}</code>${oneScreen ? '' : ' ' + esc(screenShort(s.audi))}${s.fmt && s.fmt !== '2D' ? ' ' + esc(fmtName(s.fmt)) : ''}${manyLangs && s.lang ? ' ' + esc(s.lang) : ''} · ${seatsText(s.areas)}`;
  const days = {};
  for (const s of shows) (days[s.date] ??= []).push(s);
  let body = '', left = shows.length;
  for (const d of Object.keys(days).sort()) {
    const block = `\n\n<b>${fmtDate(d)}</b>\n${days[d].map(line).join('\n')}`;
    if (body.length + block.length > 3300) { body += `\n\n…and ${left} more show${left > 1 ? 's' : ''} on later dates`; break; }
    body += block; left -= days[d].length;
  }
  const legend = oneScreen ? screenName(shows[0].audi) : [...new Map(shows.map(s => [s.audi, s.label])).entries()].map(([a, l]) => `${a === c.star ? '⭐ ' : ''}${screenShort(a)} = ${screenName(a)}${l && nice(l) !== nice(a) ? ' ' + l : ''}`).join(' · ');
  return `${head}${body}\n\n${esc(legend)}\nSeats left / total, from ${srcName(c)} · ${clock()}`;
}
function boardButtons(w) {
  const tick = (on, t) => (on ? '✓ ' : '') + t;
  const c = cin(w.cinema);
  const is = list => JSON.stringify(w.screens) === JSON.stringify(list);
  return [
    ...(c.prefer ? [[[tick(is([c.prefer[0]]), `⭐ ${screenName(c.prefer[0])} only`), `s:${w.id}:a`], [tick(is(c.prefer), c.prefer.map(x => x.replace(/^SCREEN /, '')).join(' + ')), `s:${w.id}:b`], [tick(!w.screens, 'All screens'), `s:${w.id}:c`]]] : []),
    [[(w.date && !w.only ? '✓ ' : '') + '📅 One day', `d:${w.id}`], [(w.only ? '✓ ' : '') + '🎯 One show', `o:${w.id}`]],
    [[w.every ? '🔔 Every freed seat' : '🔔 Only when it matters', `e:${w.id}`], ['⏹ Stop', `x:${w.id}`]],
  ];
}
async function showBoard(w, fresh = false) {
  const text = boardText(w), buttons = boardButtons(w);
  if (!fresh && w.board?.id && await edit(w.board.id, text, buttons)) w.board.at = io.now();
  else w.board = { id: await send(text, { quiet: true, buttons }), at: io.now() };
  w.due = false;
}
async function flushBoards() {
  for (const w of state.watches) if (w.due && io.now() - (w.board?.at ?? 0) >= 15e3) await showBoard(w);
}

// ---------- his messages ----------
function menu(items) { const id = String(++state.n); state.menus[id] = items; for (const k of Object.keys(state.menus).slice(0, -6)) delete state.menus[k]; return id; }

async function startWatch({ name: anyName, key: anyKey, keys, exact, lang, date, cins }) {
  try { await sweepAll(cins); } catch (e) { io.log('start', e.message); }
  for (const id of cins) {
    const c = cin(id), open = state.dates[c.id] ?? [];
    const key = keys?.[id] ?? anyKey, name = cachedShows(id).find(s => s.key === key)?.name ?? anyName;
    const dup = state.watches.find(w => w.cinema === c.id && w.key === key && (w.lang || '') === (lang || '') && (w.date || '') === (date || '') && !w.only);
    if (dup) { await send(`Already watching <b>${title(dup)}</b> at ${esc(c.name)}.`, { quiet: true }); await showBoard(dup, true); continue; }
    const w = { id: 'w' + (++state.n), cinema: c.id, src: c.source ?? 'district', name, key, exact, lang: lang || '', date: date || '', screens: c.prefer ? [...c.prefer] : null, every: false, shows: {}, other: {}, read: {}, since: io.now(),
      quiet: Object.fromEntries(open.map(d => [d, true])), blind: !open.length };
    state.watches.push(w);
    for (const [d, p] of Object.entries(pages[c.id] ?? {})) await processPage(c, d, p.shows, w);   // what is open now is the starting point, not news
    await showBoard(w, true);
  }
}
async function rebase(w) {   // his screens, day or show changed (or its cinema moved to another site): start again from what is open now
  const c = cin(w.cinema);
  // emptied first, and quiet for its first ten minutes: the read below must not announce what is already open as news
  w.shows = {}; w.other = {}; w.read = {}; w.quiet = {}; w.lastAt = 0; w.since = io.now(); w.blind = true;
  try { await sweep(c); } catch (e) { io.log('rebase', e.message); }
  for (const [d, p] of Object.entries(pages[c.id] ?? {})) await processPage(c, d, p.shows, w);
  await showBoard(w);
}

const names = ids => { const n = ids.map(id => cin(id).name); return n.length <= 2 ? n.join(' and ') : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`; };

// A movie that is at more than one of his cinemas: where?
async function chooseWhere(m) {
  if (m.at.length <= 1) return pickMovie(m, m.at);
  const id = menu(m.at.map(c => ({ t: 'where', name: m.name, key: m.key, keys: m.keys, cins: [c] })).concat({ t: 'where', name: m.name, key: m.key, keys: m.keys, cins: m.at }));
  await send(`<b>${esc(m.name)}</b> is at ${esc(names(m.at))}. Where?`,
    { quiet: true, buttons: [...m.at.map((c, i) => [[cin(c).name, `p:${id}:${i}`]]), [[m.at.length === 2 ? 'Both' : `All ${m.at.length}`, `p:${id}:${m.at.length}`]]] });
}
// More than one language there: which?
async function pickMovie(m, cins) {
  const langs = [...new Set(cins.flatMap(id => cachedShows(id).filter(s => s.key === keyAt(m, id) && s.lang)).map(s => s.lang))].sort();
  if (langs.length <= 1) return askDay(m, '', cins);
  const id = menu(langs.map(l => ({ t: 'lang', name: m.name, key: m.key, keys: m.keys, lang: l, cins })).concat({ t: 'lang', name: m.name, key: m.key, keys: m.keys, lang: '', cins }));
  await send(`<b>${esc(m.name)}</b> is at ${esc(names(cins))} in ${langs.map(esc).join(' and ')}. Which one?`,
    { quiet: true, buttons: [...langs.map((l, i) => [[l, `p:${id}:${i}`]]), [['All languages', `p:${id}:${langs.length}`]]] });
}

// Which day? One tap, so the watch is about the show he means and ends when it has played.
const dayLabel = (cins, d, shows) => {
  const c = cins.length === 1 ? cin(cins[0]) : null;
  if (!c?.prefer) return `${fmtDate(d)} · ${shows.length} show${shows.length > 1 ? 's' : ''}`;
  const n = shows.filter(s => c.prefer.includes(s.audi)).length;
  return `${fmtDate(d)} · ${n ? `${n} show${n > 1 ? 's' : ''} on ${c.prefer.map(a => a.replace(/^SCREEN /, '')).join('/')}` : 'other screens only'}`;
};
function movieDays(cins, m, lang) {
  const days = {};
  for (const id of cins) for (const s of cachedShows(id)) if (s.key === keyAt(m, id) && (!lang || s.lang === lang)) (days[s.date] ??= []).push(s);
  return days;
}
async function askDay(m, lang, cins) {
  try { await sweepAll(cins); } catch (e) { io.log('day', e.message); }
  const days = movieDays(cins, m, lang), dates = Object.keys(days).sort();
  if (!dates.length) return startWatch({ name: m.name, key: m.key, keys: m.keys, exact: true, lang, cins });
  const id = menu(dates.map(d => ({ t: 'go', name: m.name, key: m.key, keys: m.keys, lang, date: d, cins })).concat({ t: 'go', name: m.name, key: m.key, keys: m.keys, lang, date: '', cins }));
  await send(`<b>${esc(m.name)}</b>${lang ? ' · ' + esc(lang) : ''} at ${esc(names(cins))}. Which day?`,
    { quiet: true, buttons: [...dates.map((d, i) => [[dayLabel(cins, d, days[d]), `p:${id}:${i}`]]), [['Every day, and new dates as they open', `p:${id}:${dates.length}`]]] });
}
// under a board: narrow the watch to one day or one show, or widen it again
async function askScope(w, kind) {
  const c = cin(w.cinema);
  if (kind === 'o') {
    const shows = Object.entries(w.shows).sort((a, b) => a[1].at - b[1].at).slice(0, 40);
    if (!shows.length) return send('There is no show to pick yet.', { quiet: true });
    const id = menu(shows.map(([sid, s]) => ({ t: 'show', wid: w.id, sid, at: s.at, time: s.time, date: s.date })));
    return send(`<b>${title(w)}</b> at ${esc(c.name)}: which show?`, { quiet: true, buttons: shows.map(([, s], i) => [[`${c.star && s.audi === c.star ? '⭐ ' : ''}${fmtDate(s.date)} · ${fmtTime(s.time)}${c.prefer ? ' · ' + screenShort(s.audi) : ''}`, `p:${id}:${i}`]]) });
  }
  try { await sweep(c); } catch (e) { io.log('scope', e.message); }
  const days = movieDays([c.id], w, w.lang), dates = Object.keys(days).sort();
  const id = menu(dates.map(d => ({ t: 'day', wid: w.id, date: d })).concat({ t: 'day', wid: w.id, date: '' }));
  await send(`<b>${title(w)}</b> at ${esc(c.name)}: which day?`, { quiet: true, buttons: [...dates.map((d, i) => [[dayLabel([c.id], d, days[d]), `p:${id}:${i}`]]), [['Every day, and new dates as they open', `p:${id}:${dates.length}`]]] });
}
// A movie none of his cinemas has yet: where should it be waited for?
async function chooseWait(it) {
  const on = active().map(c => c.id);
  if (on.length <= 1) return startWatch({ name: it.name, key: it.key, exact: false, lang: '', date: '', cins: on });
  const id = menu(on.map(c => ({ t: 'go', name: it.name, key: it.key, exact: false, cins: [c] })).concat({ t: 'go', name: it.name, key: it.key, exact: false, cins: on }));
  await send(`Wait for <b>${esc(it.name)}</b> where?`, { quiet: true, buttons: [...on.map((c, i) => [[cin(c).name, `p:${id}:${i}`]]), [[on.length === 2 ? 'Both' : `All ${on.length}`, `p:${id}:${on.length}`]]] });
}

async function search(text) {
  const q = slug(text);
  if (!q) return;
  if (!active().length) return send('No cinema is switched on. /cinemas', { quiet: true });
  try { await sweepAll(); } catch (e) { return send(`⚠️ Couldn't read the ticket sites just now (${esc(e.message)}). Send the name again in a minute.`, { quiet: true }); }
  const here = [...allMovies().values()].filter(m => m.key === q || wordsMatch(q, m.key));
  if (here.length === 1) return chooseWhere(here[0]);
  if (here.length > 1) {
    // District and Justickets spell titles their own way ("Dada", "NBK Dada"): the last button says they are one movie
    const keys = {}, at = [];
    for (const m of here) for (const c of m.at) if (!(c in keys)) { keys[c] = m.key; at.push(c); }
    const one = { t: 'same', name: [...here].sort((a, b) => a.name.length - b.name.length)[0].name, key: here[0].key, keys, at };
    const id = menu(here.map(m => ({ t: 'movie', name: m.name, key: m.key })).concat(one));
    return send(`“${esc(text)}” matches more than one title. Which one?`, { quiet: true,
      buttons: [...here.map((m, i) => [[`${m.name} · ${names(m.at)}`.slice(0, 60), `p:${id}:${i}`]]), [['They are the same movie: all of these', `p:${id}:${here.length}`]]] });
  }
  // at none of his cinemas: find the exact title on District so the watch waits for the right movie
  const where = names(active().map(c => c.id));
  const cat = await catalogue();
  const hits = [...cat].filter(([s]) => s === q || wordsMatch(q, s)).sort((a, b) => a[0].length - b[0].length).slice(0, 6);
  const items = hits.map(([s, t]) => ({ t: 'wait', name: t, key: s })).concat({ t: 'wait', name: text, key: q });
  const id = menu(items);
  const buttons = [...hits.map(([, t], i) => [[`🔜 ${t}`, `p:${id}:${i}`]]), [[`Watch for “${text.slice(0, 30)}” as typed`, `p:${id}:${hits.length}`]]];
  await send(hits.length
    ? `“${esc(text)}” isn't showing at ${esc(where)} yet. Which movie do you mean? I'll watch for the moment its booking opens.`
    : `I can't find “${esc(text)}” at ${esc(where)} or in District's movie list. Check the spelling, or watch for it as typed.`, { quiet: true, buttons });
}

async function listMovies() {
  if (!active().length) return send('No cinema is switched on. /cinemas', { quiet: true });
  try { await sweepAll(); } catch (e) { return send(`⚠️ Couldn't read the ticket sites just now (${esc(e.message)}).`, { quiet: true }); }
  const all = [...allMovies().values()].sort((a, b) => a.name.localeCompare(b.name));
  const where = names(active().map(c => c.id));
  if (!all.length) return send(`No shows are listed at ${esc(where)} right now.`, { quiet: true });
  const id = menu(all.map(m => ({ t: 'movie', name: m.name, key: m.key })));
  const many = active().length > 1;
  const tag = m => `${m.star ? '⭐ ' : ''}${m.name}${m.langs.size ? ` (${[...m.langs].sort().join(', ')})` : ''}${many ? ' · ' + names(m.at) : ''}`;
  const star = active().find(c => c.prefer);
  await send(`🎬 <b>Now booking at ${esc(where)}</b>${star ? `\n⭐ = has shows on ${star.prefer.map(screenName).join(' or ')} at ${esc(star.name)}` : ''}\n\nTap one to watch it. For a movie that isn't here yet, send its name. Other theatres: /cinemas`,
    { quiet: true, buttons: all.slice(0, 40).map((m, i) => [[tag(m).slice(0, 60), `p:${id}:${i}`]]) });
}

// The cinemas District has, and which ones a movie name is looked for in.
async function listCinemas() {
  await send(`🏛 <b>Cinemas</b>\n✓ = searched when you send a movie name. Tap to switch one on or off.`,
    { quiet: true, buttons: config.cinemas.map(c => [[`${isOn(c) ? '✓ ' : ''}${c.name}${isJT(c) ? ' · Justickets' : ''}`, `c:${c.id}`]]) });
}

async function stopWatch(w) {
  state.watches = state.watches.filter(x => x !== w);
  if (w.board?.id) await edit(w.board.id, `⏹ <b>${title(w)}</b>\nStopped. No more alerts for this movie.`).catch(() => {});
  await send(`⏹ Stopped watching <b>${title(w)}</b> at ${esc(cin(w.cinema).name)}.${state.watches.length ? '' : ' Nothing is being watched now.'}`, { quiet: true });
}
async function stopCommand(all) {
  if (!state.watches.length) return send('Nothing is being watched.', { quiet: true });
  if (all || state.watches.length === 1) { for (const w of [...state.watches]) await stopWatch(w); return; }
  await send('Stop which one?', { quiet: true, buttons: [...state.watches.map(w => [[`⏹ ${w.name}${w.lang ? ' · ' + w.lang : ''} · ${cin(w.cinema).name}${w.date ? ' · ' + fmtDate(w.date) : ''}`.slice(0, 60), `x:${w.id}`]]), [['⏹ Stop all', 'xa']]] });
}

const HELP = () => `🎟 <b>Ticket watcher</b> · ${esc(names(active().map(c => c.id)))}\n\n` +
  `Send a movie name to watch it, or /movies to pick from what's booking now.\n` +
  `${config.cinemas.filter(c => c.prefer).map(c => `At ${esc(c.name)} a watch starts on ${c.prefer.map(a => (a === c.star ? '⭐ ' : '') + screenName(a)).join(' + ')}; the buttons under its board change that.`).join('\n')}\n\n` +
  `I message you when booking opens for it and when seats are freed. The board shows the seats left in every show and updates by itself.\n\n` +
  `/list  the boards again\n/cinemas  which theatres are searched\n/stop  stop watching`;

async function onText(raw) {
  const text = raw.trim(), low = text.toLowerCase().replace(/@\S+/, '');
  if (/^\/?(start|help)$/.test(low)) return send(HELP(), { quiet: true });
  if (/^\/?(stop|unwatch|cancel|pause|off)( all| everything)?$/.test(low) || low === '/stopall') return stopCommand(/all|everything/.test(low));
  if (/^\/?(list|status|board|boards)$/.test(low)) {
    if (!state.watches.length) return send('Nothing is being watched. Send a movie name, or /movies.', { quiet: true });
    for (const w of state.watches) await showBoard(w, true);
    return;
  }
  if (/^\/?(movies|watch|now)$/.test(low)) return listMovies();
  if (/^\/?(cinemas|cinema|theatres|theaters|theatre)$/.test(low)) return listCinemas();
  if (text.startsWith('/') && !/^\/watch\s/i.test(text)) return send(HELP(), { quiet: true });
  return search(text.replace(/^\/watch\s+/i, ''));
}

async function onTap(data) {
  const [kind, a, b] = data.split(':');
  const w = state.watches.find(x => x.id === a);
  if (kind === 'p') {
    const it = state.menus[a]?.[Number(b)];
    if (!it) return send('That list is old. Send the movie name again.', { quiet: true });
    if (it.t === 'movie') { const m = allMovies().get(it.key); return m ? chooseWhere(m) : search(it.name); }
    if (it.t === 'same') return chooseWhere({ name: it.name, key: it.key, keys: it.keys, at: it.at });
    if (it.t === 'where') return pickMovie({ name: it.name, key: it.key, keys: it.keys }, it.cins);
    if (it.t === 'lang') return askDay({ name: it.name, key: it.key, keys: it.keys }, it.lang, it.cins);
    if (it.t === 'wait') return chooseWait(it);
    if (it.t === 'go') return startWatch({ name: it.name, key: it.key, keys: it.keys, exact: it.exact ?? true, lang: it.lang || '', date: it.date || '', cins: it.cins });
    const sw = state.watches.find(x => x.id === it.wid);
    if (!sw) return send('That watch has already ended.', { quiet: true });
    if (it.t === 'show') { sw.only = it.sid; sw.onlyAt = it.at; sw.onlyTime = it.time; sw.date = it.date; return rebase(sw); }
    if (it.t === 'day') { sw.date = it.date; delete sw.only; delete sw.onlyAt; delete sw.onlyTime; return rebase(sw); }
    return;
  }
  if (kind === 'xa') return stopCommand(true);
  if (kind === 'c') { const c = config.cinemas.find(x => x.id === a); if (c) state.on[c.id] = !isOn(c); return listCinemas(); }
  if (!w) return send('That watch has already ended.', { quiet: true });
  if (kind === 'x') return stopWatch(w);
  if (kind === 'e') { w.every = !w.every; return showBoard(w); }
  if (kind === 'd' || kind === 'o') return askScope(w, kind);
  if (kind === 's') { const p = cin(w.cinema).prefer; w.screens = p && b === 'a' ? [p[0]] : p && b === 'b' ? [...p] : null; return rebase(w); }
}

// Reads new messages and taps; waits up to `wait` seconds for one (long poll).
async function readTelegram(wait = 0) {
  if (DRY || !TOKEN || !CHAT) return io.sleep(Math.min(wait, 3) * 1000);
  const updates = await io.tg('getUpdates', { offset: state.telegramOffset, timeout: wait, allowed_updates: ['message', 'callback_query'] });
  for (const u of updates) {
    state.telegramOffset = u.update_id + 1;
    try {
      const cb = u.callback_query;
      if (cb) {
        await io.tg('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {});
        if (String(cb.message?.chat?.id) === String(CHAT) && cb.data) await onTap(cb.data);
      } else if (u.message?.text && String(u.message.chat.id) === String(CHAT)) await onText(u.message.text);
    } catch (e) { console.error('message:', e.message); }
    save();
  }
}

// ---------- the loop ----------
let saved = '';
export function save() {
  if (DRY) return; // a dry run never changes what has been alerted
  const j = JSON.stringify(state, null, 1);
  if (j !== saved) { writeFileSync(join(DATA, 'state.json'), j + '\n'); saved = j; }
}

// the cinema and date most overdue for a read: dates with watched shows often, the others now and then
function dueDate() {
  const now = io.now(), today = istDay();
  let best = null, most = -1;
  for (const c of config.cinemas) {
    const mine = state.watches.filter(w => w.cinema === c.id);
    if (!mine.length) continue;
    if (isJT(c)) {
      const over = now - (lastRead[`${c.id}|*`] ?? 0) - (mine.some(w => Object.keys(w.shows).length) ? config.hotEvery : config.coldEvery) * 1000;
      if (over >= 0 && over > most) { most = over; best = { c, date: '*' }; }
      continue;
    }
    let dates = (state.dates[c.id] ?? []).filter(d => d >= today);
    if (!dates.includes(today)) dates.unshift(today);
    // an every-day watch also looks one day past the last open date, for a date District has not listed yet
    if (mine.some(w => !w.date)) dates.push(new Date(Date.parse(dates.at(-1) + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10));
    else dates = [...new Set(mine.map(w => w.date))].filter(d => d >= today).sort();
    const hot = new Set(mine.flatMap(w => Object.values(w.shows).map(s => s.date)));
    for (const d of dates) {
      const over = now - (lastRead[`${c.id}|${d}`] ?? 0) - (hot.has(d) ? config.hotEvery : config.coldEvery) * 1000;
      if (over >= 0 && over > most) { most = over; best = { c, date: d }; }
    }
  }
  return best;
}

const git = (...a) => execFileSync('git', ['-C', CODE, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30e3 }).trim();
// true when a pull brought new code: the bot then stops, and run.sh starts the new one
function pulledNewCode() {
  try { const before = git('rev-parse', 'HEAD'); git('pull', '-q', '--ff-only'); return git('rev-parse', 'HEAD') !== before; } catch { return false; }
}

// One turn of the watching: drop what has started, read the one date most overdue, refresh the boards.
// With nothing watched it reads nothing from District.
let nextDistrict = 0, fails = 0, warned = 0;
export async function tick() {
  await expire();
  for (const w of state.watches) if (w.resync) { delete w.resync; try { await rebase(w); } catch (e) { io.log('resync', e.message); } }
  if (state.watches.length && io.now() >= nextDistrict) {
    const d = dueDate();
    if (d) {
      try {
        await readDate(d.c, d.date);
        if (warned) { warned = 0; await send('✅ The ticket sites are readable again.', { quiet: true }); }
        fails = 0; nextDistrict = io.now() + config.gap * 1000;
      } catch (e) {
        console.error(new Date().toISOString(), 'district:', e.message);
        fails++; lastRead[`${d.c.id}|${d.date}`] = io.now();
        nextDistrict = io.now() + Math.min(300, 15 * 2 ** Math.min(fails, 5)) * 1000;   // refused or down: slow down, don't hammer
        if (fails >= 4 && io.now() - warned > 3600e3) { warned = io.now(); await send(`⚠️ Can't read ${srcName(d.c)} for ${esc(d.c.name)} (${esc(e.message)}). Still trying; its alerts are paused until it answers.`); }
      }
    }
  }
  await flushBoards();
}

async function loop() {
  io.log(new Date().toISOString(), `watcher running, ${state.watches.length} watch(es)`);
  if (state.hello !== 'v5') {
    await send(`✅ <b>The watcher now covers ${esc(names(active().map(c => c.id)))}.</b>\nSend a movie name, or /movies to pick from what's booking now. More theatres: /cinemas`);
    state.hello = 'v5'; save();
  }
  let lastPull = io.now();
  const started = io.now();
  for (;;) {
    // new code was pushed, or six hours have passed (run.sh trims the log): stop, and run.sh starts it again within 30 s
    if (io.now() - lastPull > 5 * 60e3) { lastPull = io.now(); if (pulledNewCode() || io.now() - started > 6 * 3600e3) { save(); process.exit(0); } }
    try { await tick(); } catch (e) { console.error(new Date().toISOString(), 'loop:', e.message); }
    save();
    try { await readTelegram(state.watches.length ? 3 : 25); }
    catch (e) { console.error('Telegram:', e.message); await io.sleep(10e3); }
  }
}

async function main() {
  if (process.env.SEND_TEST) {
    // exit 2 = token wrong, 3 = bot can't message you yet, 4 = no secrets
    let reach;
    try { const c = config.cinemas[0], p = parseCinema(await io.page(`${c.path}?fromdate=${istDay()}`)); reach = `District reachable ✓ (${p.shows.length} shows listed today at ${c.name})`; }
    catch (e) { reach = `⚠️ District not reachable from here: ${e.message}`; }
    console.log(reach);
    if (!TOKEN || !CHAT) { console.log('TELEGRAM: no token or Id saved'); process.exitCode = 4; return; }
    let me;
    try { me = await io.tg('getMe', {}); } catch (e) { console.log(`TELEGRAM: the token was refused (${e.message}). It must look like 123456789:ABC... copied whole from BotFather.`); process.exitCode = 2; return; }
    try {
      await send(`✅ <b>Ticket watcher is live</b>\n${esc(reach)}\n\nSend a movie name to watch it, or /movies.`);
      console.log(`TELEGRAM: test message sent by @${me.username} ✓`);
    } catch (e) {
      console.log(`TELEGRAM: @${me.username} can't message you yet (${e.message}). Open @${me.username} in Telegram, press START, and check the Id is ${CHAT}.`);
      process.exitCode = 3;
    }
    return;
  }
  if (process.env.LOOP) return loop();
  await tick();   // one pass (no loop), for a manual check
  save();
}

// test hooks: what a message or a tap from him does
export const _test = { onText, onTap, boardText, dueDate, pages, allMovies, flushBoards, readDate, sweepAll, jtCache };

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main().catch(e => { console.error(e); process.exitCode = 1; });
