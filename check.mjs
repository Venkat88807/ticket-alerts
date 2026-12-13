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
async function say(text) {
  if (DRY || !TOKEN || !CHAT) { console.log('--- message ---\n' + text + '\n---------------'); return; }
  await tg('sendMessage', { chat_id: CHAT, text, disable_web_page_preview: true });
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
      if (watchlist.some(w => keyOf(w.title ?? w) === k)) { await say(`Already watching ${arg}.`); continue; }
      watchlist.push(/^https?:/.test(arg) ? { title: pretty(k), url: arg } : { title: arg });
      delete state.movies[k];
      changed = true;
      await say(`Watching "${watchlist.at(-1).title}" in ${config.cityName}. Checking District now; I'll message you the moment booking opens. Send /list to see where it stands.`);
    } else if (c === '/unwatch' && arg) {
      const k = keyOf(arg), before = watchlist.length;
      watchlist = watchlist.filter(w => keyOf(w.title ?? w) !== k && !keyOf(w.title ?? w).startsWith(k));
      changed = before !== watchlist.length;
      await say(before === watchlist.length ? `"${arg}" isn't on the list. Send /list to see it.` : `Stopped watching "${arg}".`);
    } else if (c === '/list') {
      await say(listText());
    } else if (c === '/start' || c === '/help') {
      await say(`Ticket alerts for ${config.cityName} (District).\nSend a movie name to watch it (or /watch <name or District link>)\n/unwatch <movie>\n/list`);
    }
  }
  return changed;
}

function listText() {
  if (!watchlist.length) return 'Nothing on the list. Send /watch <movie>.';
  return 'Watching in ' + config.cityName + ':\n' + watchlist.map(w => {
    const t = w.title ?? w, s = state.movies[keyOf(t)];
    const mark = s?.open ? '✅ booking open' : s?.mv ? '⏳ not open yet' : '🔎 not on District yet';
    return `• ${t} — ${mark}`;
  }).join('\n');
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

function sessions(html) {
  const dates = new Set();
  let shows = 0;
  for (const [, d] of html.matchAll(/"showTime":"(\d{4}-\d{2}-\d{2})T/g)) { shows++; dates.add(d); }
  // cinema entries are named "<cinema>, <area>, Vizag"
  const tail = (config.cinemaSuffix ?? config.cityName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cinemas = new Set([...html.matchAll(new RegExp(`"name":"([^"]+), ${tail}"`, 'g'))].map(m => m[1]));
  return { shows, dates: [...dates].sort(), cinemas: [...cinemas] };
}

const fmtDate = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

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
      await say(`🎬 Ticket alerts is live. ${reach}.\n\n${listText()}\n\nSend a movie name to watch it.`);
      console.log(`TELEGRAM: test message sent by @${me.username} ✓`);
    } catch (e) {
      console.log(`TELEGRAM: @${me.username} can't message you yet (${e.message}). Open @${me.username} in Telegram, press START, and check the Id is ${CHAT}.`);
      process.exitCode = 3;
    }
    return;
  }

  if (process.env.LOOP) return loop();
  try { await readCommands(); } catch (e) { console.error('Telegram commands:', e.message); }
  await checkDistrict();
  save();
}

function save() {
  if (DRY) return; // a dry run never changes what has been alerted
  write('state.json', state);
  write('watchlist.json', watchlist);
}

// Runs forever: answers Telegram within seconds, checks District every 10 minutes and right after a /watch.
async function loop() {
  const EVERY = 10 * 60 * 1000;
  let last = 0;
  console.log(new Date().toISOString(), 'bot running');
  for (;;) {
    if (Date.now() - last >= EVERY) {
      try { await checkDistrict(); } catch (e) { console.error('check:', e.message); }
      last = Date.now();
      save();
    }
    if (!TOKEN || !CHAT || DRY) { await new Promise(r => setTimeout(r, 60000)); continue; }
    try {
      if (await readCommands(50)) last = 0; // a new movie: check it now
      save();
    } catch (e) {
      console.error('Telegram:', e.message);
      await new Promise(r => setTimeout(r, 15000));
    }
  }
}

async function checkDistrict() {
  if (!watchlist.length) return;
  let cat;
  try {
    cat = await catalogue();
    state.lastError = null;
  } catch (e) {
    console.error(e.message);
    const today = new Date().toISOString().slice(0, 10);
    if (state.lastErrorDay !== today) { state.lastErrorDay = today; await say(`⚠️ Couldn't check District this time: ${e.message}. I'll keep trying.`); }
  }
  if (cat) for (const entry of watchlist) {
    const title = entry.title ?? entry, k = keyOf(title);
    const s = (state.movies[k] ??= {});
    const found = findMovie(entry, cat);
    if (!found) { console.log(`${title}: not on District yet`); continue; }
    Object.assign(s, found);
    const path = `/movies/${found.slug}-movie-tickets-in-${config.city}-${found.mv}`;
    let info;
    try { info = sessions(await get(path)); } catch (e) { console.error(`${title}: ${e.message}`); continue; }
    console.log(`${title}: ${found.slug} ${found.mv} -> ${info.shows} shows on ${info.dates.join(', ') || 'no dates'}`);
    if (info.shows > 0 && !s.open) {
      s.open = new Date().toISOString();
      s.dates = info.dates;
      const cin = info.cinemas.length ? `\nCinemas:\n${info.cinemas.slice(0, 6).map(c => '• ' + c).join('\n')}${info.cinemas.length > 6 ? `\n…and ${info.cinemas.length - 6} more` : ''}` : '';
      await say(`🎟️ BOOKING OPEN: ${title} in ${config.cityName}\nDates: ${info.dates.map(fmtDate).join(', ')}${cin}\n\n${BASE}${path}`);
    } else if (info.shows === 0 && s.open) {
      s.open = null; // shows went away (e.g. pulled); alert again if they come back
    }
  }
}

main().catch(async e => { console.error(e); process.exitCode = 1; });
