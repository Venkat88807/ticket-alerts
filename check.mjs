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
      await say(`Looking for "${watchlist.at(-1).title}" on District now…`);
    } else if (c === '/unwatch' && arg) {
      const k = keyOf(arg), before = watchlist.length;
      watchlist = watchlist.filter(w => keyOf(w.title ?? w) !== k && !keyOf(w.title ?? w).startsWith(k));
      changed = before !== watchlist.length;
      await say(before === watchlist.length ? `"${arg}" isn't on the list. Send /list to see it.` : `Stopped watching "${arg}".`);
    } else if (c === '/list') {
      await say(listText());
    } else if (c === '/cinema') {
      const all = !arg || /^(all|any)$/i.test(arg);
      saveConfig({ cinema: all ? '' : arg });
      resetShows(); changed = true;
      await say(all ? `Watching every cinema in ${config.cityName}.` : `Watching only cinemas whose name has "${arg}".`);
    } else if (c === '/language') {
      const all = !arg || /^(all|any)$/i.test(arg);
      saveConfig({ language: all ? '' : arg[0].toUpperCase() + arg.slice(1).toLowerCase() });
      resetShows(); changed = true;
      await say(all ? 'Watching every language.' : `Watching only ${config.language} shows.`);
    } else if (c === '/dates') {
      const dates = /^(all|any)?$/i.test(arg) ? [] : parseDates(arg);
      saveConfig({ dates });
      resetShows(); changed = true;
      await say(dates.length ? `Watching ${dates.map(fmtDate).join(', ')}.` : 'Watching the first booking date District shows.');
    } else if (c === '/start' || c === '/help') {
      await say(`Ticket alerts: ${scopeText()}.\nSend a movie name to watch it (part of the name is fine)\n/unwatch <movie>\n/list\n/cinema AAA  (or /cinema all)\n/dates 18 19 20  (or /dates all)\n/language English  (or /language all)`);
    }
  }
  return changed;
}

function scopeText() {
  const where = config.cinema ? `${config.cinema} (${config.cityName})` : config.cityName;
  return `${config.language ? config.language + ', ' : ''}${where}${config.dates?.length ? ', ' + config.dates.map(fmtDate).join(' · ') : ''}`;
}

function listText() {
  if (!watchlist.length) return 'Nothing on the list. Send a movie name.';
  return `Watching ${scopeText()}:\n` + watchlist.map(w => {
    const t = w.title ?? w, s = state.movies[keyOf(t)];
    const n = s?.shows ? Object.values(s.shows).flat().length : 0;
    const mark = !s?.mv ? '🔎 not on District yet' : n ? `✅ ${n} show(s)` : '⏳ no shows there yet';
    return `• ${s?.name ?? t} — ${mark}`;
  }).join('\n');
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

const fmtTime = t => { let [h, m] = t.slice(11, 16).split(':').map(Number); const ap = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12; return `${h}:${String(m).padStart(2, '0')} ${ap}`; };
// District's seat status per show: SoldOut < LimitedAvailability ("filling fast") < InStock
const LEVEL = { SoldOut: 0, LimitedAvailability: 1, InStock: 2 };
const LEVEL_TEXT = ['sold out', 'filling fast', 'seats available'];
const showKey = x => `${x.start}|${x.format}|${x.cinema}|${x.lang ?? ''}`;
const showText = k => { const [start, format, cinema, lang] = k.split('|'); return `${fmtTime(start)} ${format}${lang ? ' ' + lang : ''}${config.cinema ? '' : ' · ' + cinema.replace(/, [^,]*$/, '')}`; };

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
  const started = Date.now();
  for (;;) {
    if (Date.now() - started > 6 * 3600e3) { save(); process.exit(0); } // run.sh pulls code fixes and starts again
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
    if (state.lastErrorDay !== today) { state.lastErrorDay = today; await say(`⚠️ Couldn't check District this time: ${e.message}. I'll keep trying.`); }
  }
  if (cat) for (const entry of watchlist) {
    const title = entry.title ?? entry, k = keyOf(title);
    const s = (state.movies[k] ??= {});
    const found = findMovie(entry, cat);
    if (!found) {
      console.log(`${title}: not on District yet`);
      if (!s.notFoundSaid) { s.notFoundSaid = true; await say(`🔎 "${title}" isn't on District yet. I'll keep looking and tell you when it appears.`); }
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
    const allDates = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after)])].sort();
    const added = [], removed = [];
    for (const d of allDates) {
      const b = new Set(before?.[d] ?? []), a = new Set(after[d] ?? []);
      const plus = [...a].filter(x => !b.has(x)), minus = [...b].filter(x => !a.has(x));
      if (plus.length) added.push(`${fmtDate(d)}: ${plus.map(showText).join(', ')}`);
      if (minus.length) removed.push(`${fmtDate(d)}: ${minus.map(showText).join(', ')}`);
    }
    // seats opening up in a show that was already there (sold out -> filling fast / available, filling fast -> available)
    const opened = [];
    for (const [key, lvl] of Object.entries(availNow)) {
      const was = s.avail?.[key];
      if (was !== undefined && lvl > was) opened.push(`${fmtDate(key.slice(0, 10))} ${showText(key)}: ${LEVEL_TEXT[was]} → ${LEVEL_TEXT[lvl]}`);
    }
    const count = Object.values(after).flat().length;
    console.log(`${title}: ${found.mv} -> ${count} shows in scope`);
    const q0 = [config.dates?.length && `fromdate=${config.dates[0]}`, picked.length === 1 && picked[0].id && `frmtid=${picked[0].id}`].filter(Boolean).join('&');
    const link = `${BASE}${path}${q0 ? '?' + q0 : ''}`;
    if (wantLang && groups.length && !picked.length) console.log(`${title}: no ${config.language} shows listed (has ${s.langs.join(', ')})`);
    const tag = k => availNow[k] === 0 ? ' (sold out)' : availNow[k] === 1 ? ' (filling fast)' : '';
    const nowText = Object.keys(after).sort().map(d => `${fmtDate(d)}: ${after[d].map(k => showText(k) + tag(k)).join(', ')}`).join('\n');
    if (before === null) {
      await say(count
        ? `🎟️ Found ${s.name}\n${scopeText()}\n\nShows now:\n${nowText}\n\nI'll message you on any change.\n${link}`
        : `⏳ Found ${s.name}, but no shows at ${scopeText()} yet. I'll message you the moment any appear.`);
    } else if (added.length || removed.length) {
      await say(`🔔 CHANGE: ${s.name} at ${config.cinema || config.cityName}\n` +
        (added.length ? `🆕 Added:\n${added.join('\n')}\n` : '') +
        (removed.length ? `❌ Gone:\n${removed.join('\n')}\n` : '') +
        `\nAll shows now:\n${nowText || 'none'}\n${link}`);
    }
    if (before !== null && opened.length) await say(`🪑 SEATS OPENED: ${s.name} at ${config.cinema || config.cityName}\n${opened.join('\n')}\n\n${link}`);
    s.shows = after;
    s.avail = availNow;
  }
}

main().catch(async e => { console.error(e); process.exitCode = 1; });
