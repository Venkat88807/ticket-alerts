// Offline test of the watcher: made-up District pages, a faked clock, messages printed instead of sent.
//   node test.mjs
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'ticket-test-'));
process.env.DRY_RUN = '1';
delete process.env.TELEGRAM_BOT_TOKEN;
const { io, state, _test, expire } = await import('./check.mjs');

// ---- the fake world ----
const ist = (date, hhmm) => Date.parse(`${date}T${hhmm}:00+05:30`);
let clock = ist('2026-12-24', '08:00');
const out = []; let reads = 0;
io.now = () => clock;
io.sleep = async () => {};
io.log = (...a) => out.push(a.join(' '));
const MOVIES = { DADA: ['Dada', 'Telugu'], AVE: ['Avengers: Doomsday', 'English'], AVT: ['Avengers: Doomsday', 'Telugu'], SPI: ['Spider-Man: Brand New Day', 'English'] };
const world = { dates: ['2026-12-24', '2026-12-25'], shows: [], flicker: null };
const show = (sid, mid, date, hhmm, audi, label, areas) => ({ sid, mid, date, hhmm, audi, label, areas });
const A = (rec, plat) => [['RECLINER', rec, 20], ['PLATINUM', plat, 475]];
function page(date, shows) {
  const movies = Object.entries(MOVIES).map(([id, [name, lang]]) => JSON.stringify({ id, frmtId: 'f', label: name, name, lang, scrnFmt: '2D', duration: 150, contentId: 1 }));
  const sess = shows.filter(s => s.date === date).map(s => JSON.stringify({
    sid: s.sid, pid: 1, cid: 1, mid: s.mid, showTimeLocal: `${s.date}T${s.hhmm}:00`, showTimeISO: `${s.date}T${s.hhmm}:00+05:30`, showDate: s.date,
    areas: s.areas.map(([label, sAvail, sTotal]) => ({ label, sAvail, sTotal, price: 300 })), audi: s.audi, premiumLabel: s.label, scrnFmt: '2D', lang: MOVIES[s.mid][1], encSessionId: 'e-' + s.sid,
  }));
  return `<html>"data":{"sessionDates":${JSON.stringify(world.dates)}},"movies":[${movies.join(',')}],"sessions":[${sess.join(',')}]</html>`;
}
io.page = async path => {
  reads++;
  if (path.startsWith('/movies/upcoming')) return '<a href="/movies/spider-man-brand-new-day-movie-tickets-MV900">x</a>';
  if (path === '/movies/') return '<a href="/movies/dada-movie-tickets-in-vizag-MV1">x</a>';
  const date = path.match(/fromdate=(\d{4}-\d\d-\d\d)/)[1];
  if (world.flicker) { const f = world.flicker; world.flicker = null; return page(date, f); }   // one read that disagrees with the next
  return page(date, world.shows);
};

// ---- helpers ----
let failed = 0;
const take = () => out.splice(0).join('\n');
const ok = (cond, what, text = '') => { if (cond) console.log('  ok  ', what); else { failed++; console.log('  FAIL', what, text ? '\n' + text.split('\n').map(l => '       | ' + l).join('\n') : ''); } };
const set = (sid, rec, plat) => { world.shows.find(s => s.sid === sid).areas = A(rec, plat); };
const read = async date => { clock += 31e3; await _test.readDate(date); await _test.flushBoards(); return take(); };
const { onText, onTap } = _test;
const tapFor = (text, label) => { // the callback of the button whose label contains `label`: menus are numbered, so read the last one
  const ids = Object.keys(state.menus); const id = ids.at(-1); const i = state.menus[id].findIndex(it => (it.lang ?? it.name) === label || it.name === label);
  return `p:${id}:${i}`;
};

world.shows = [
  show('s7a', 'DADA', '2026-12-24', '09:00', 'SCREEN 7', 'Q LUXON LED', A(0, 141)),
  show('s5a', 'DADA', '2026-12-24', '13:05', 'SCREEN 5', 'BARCO LASER ATMOS', A(0, 273)),
  show('s1a', 'DADA', '2026-12-24', '11:00', 'SCREEN 1', 'AUDI 1', A(5, 100)),
  show('s7b', 'DADA', '2026-12-25', '09:00', 'SCREEN 7', 'Q LUXON LED', A(20, 475)),
  show('a7e', 'AVE', '2026-12-24', '18:40', 'SCREEN 7', 'Q LUXON LED', A(0, 148)),
  show('a5t', 'AVT', '2026-12-24', '16:15', 'SCREEN 5', 'BARCO LASER ATMOS', A(0, 296)),
];

console.log('1. he sends a movie name');
await onText('dada'); let t = take();
ok(/👁 Dada/.test(t) && /9:00 AM/.test(t) && /1:05 PM/.test(t), 'a board with the Screen 7 and Screen 5 shows', t);
ok(!/11:00 AM/.test(t), 'the Screen 1 show is not on it', t);
ok(!/Booking opened|Seats freed/.test(t), 'what was already open is not news', t);
ok(state.watches.length === 1 && Object.keys(state.watches[0].shows).length === 3, 'one watch, three shows');

console.log('2. a sold-out class gets seats back');
set('s7a', 2, 141); reads = 0; t = await read('2026-12-24');
ok(/Seats freed/.test(t) && /Recliner 0 → 2\/20/.test(t), 'alert: Recliner 0 → 2', t);
ok(reads === 2, 'it read twice before alerting');

console.log('3. two seats back in a class with 141 left');
set('s7a', 2, 143); t = await read('2026-12-24');
ok(!/Seats freed/.test(t), 'no alert', t);
ok(/Platinum 143\/475/.test(t), 'the board shows 143', t);

console.log('4. District flickers: one read says 5, the next says 2');
world.flicker = world.shows.map(s => s.sid === 's7a' ? { ...s, areas: A(5, 143) } : s);
t = await read('2026-12-24');
ok(!/Seats freed/.test(t), 'no alert on a count the second read does not confirm', t);

console.log('5. a show is added to an open date');
world.shows.push(show('s7c', 'DADA', '2026-12-25', '15:25', 'SCREEN 7', 'Q LUXON LED', A(20, 475)));
t = await read('2026-12-25');
ok(/Booking opened/.test(t) && /3:25 PM/.test(t) && !/9:00 AM · Screen 7[^\n]*\n[^\n]*\n[^\n]*9:00/.test(t), 'alert: booking opened, 3:25 PM', t);

console.log('6. a new date opens');
world.dates.push('2026-12-26');
world.shows.push(show('s7d', 'DADA', '2026-12-26', '09:00', 'SCREEN 7', 'Q LUXON LED', A(20, 475)));
await read('2026-12-24'); take();                       // any read learns the new date
ok(state.dates.includes('2026-12-26'), 'the new date is known');
t = await read('2026-12-26');
ok(/Booking opened/.test(t) && /Sat 26 Dec/.test(t), 'alert: booking opened on Sat 26 Dec', t);

console.log('7. a new date opens, but only on another screen');
world.dates.push('2026-12-27');
world.shows.push(show('s1e', 'DADA', '2026-12-27', '10:00', 'SCREEN 1', 'AUDI 1', A(20, 200)));
await read('2026-12-24'); take();
t = await read('2026-12-27');
ok(/booking is open, but not on/.test(t) && /Screen 1/.test(t), 'said once: open, but not on his screens', t);
t = await read('2026-12-27');
ok(!/booking is open/.test(t), 'not said twice', t);

console.log('8. THE SHOW STARTS: nothing after its start time');
clock = ist('2026-12-24', '09:00') + 1000;
await expire(); await _test.flushBoards(); t = take();
ok(!state.watches[0].shows.s7a, 'the 9:00 AM show has left the watch');
set('s7a', 9, 200); t = await read('2026-12-24');
ok(!/Seats freed|Booking opened|Show removed/.test(t), 'seats freed after the start make no alert', t);
ok(!/⭐ <code> 9:00 AM<\/code> S7 · Recliner <b>9/.test(t), 'and it is not on the board', t);

console.log('9. a show is pulled');
world.shows = world.shows.filter(s => s.sid !== 's5a');
t = await read('2026-12-24');
ok(!/Show removed/.test(t), 'one read without it: wait', t);
t = await read('2026-12-24');
ok(/Show removed/.test(t) && /1:05 PM/.test(t), 'second read without it: said', t);

console.log('10. a movie in two languages');
await onText('avengers'); t = take();
ok(/in English and Telugu\. Which one\?/.test(t) && /\[English\]/.test(t), 'it asks which language', t);
await onTap(tapFor(t, 'English')); t = take();
ok(/👁 Avengers: Doomsday · English/.test(t) && /6:40 PM/.test(t) && !/4:15 PM/.test(t), 'English only: the 6:40 PM show, not the Telugu 4:15 PM', t);

console.log('11. a movie the cinema does not have yet');
await onText('spider man'); t = take();
ok(/isn't showing at/.test(t) && /Spider Man Brand New Day/.test(t), 'it finds the title on District and asks', t);
await onTap(tapFor(t, 'Spider Man Brand New Day')); t = take();
ok(/Not at this cinema yet/.test(t), 'the board says it is waiting', t);
world.shows.push(show('sp7', 'SPI', '2026-12-26', '21:00', 'SCREEN 7', 'Q LUXON LED', A(20, 475)));
clock += 11 * 60e3; t = await read('2026-12-26');
ok(/Booking opened/.test(t) && /Spider-Man: Brand New Day/.test(t) && /9:00 PM/.test(t), 'alert when its booking opens', t);

console.log('12. screens and the every-seat switch');
const dada = state.watches[0];
await onTap(`s:${dada.id}:a`); t = take();
ok(JSON.stringify(dada.screens) === '["SCREEN 7"]' && !/Booking opened/.test(t), 'Screen 7 only, and the change is not news', t);
await onTap(`e:${dada.id}`); take();
set('s7b', 20, 470); await read('2026-12-25'); take();
set('s7b', 20, 471); t = await read('2026-12-25');
ok(/Seats freed/.test(t) && /Platinum 470 → 471/.test(t), 'every freed seat: one seat back is an alert', t);

console.log('13. "stop" stops, it never starts a watch for a movie called stop');
await onText('stop'); t = take();
ok(/Stop which one\?/.test(t) && state.watches.length === 3, 'three watches: it asks which', t);
await onTap('xa'); t = take();
ok(state.watches.length === 0 && /Nothing is being watched now/.test(t), 'stop all: nothing left', t);
reads = 0; ok(_test.dueDate() !== undefined && state.watches.length === 0, 'no watch = the loop reads nothing from District');

console.log('14. a watch ends when the movie has left the cinema');
await onText('dada'); take();
world.shows = world.shows.filter(s => s.mid !== 'DADA');
clock += 80 * 3600e3; await expire(); t = take();   // every show it knew has started, and the movie was last seen over 36 h ago
ok(/This watch has ended/.test(t) && state.watches.length === 0, 'ended by itself, with one line', t);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
