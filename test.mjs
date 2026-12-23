// Offline test of the watcher: made-up District pages, a faked clock, messages printed instead of sent.
//   node test.mjs
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'ticket-test-'));
process.env.DRY_RUN = '1';
delete process.env.TELEGRAM_BOT_TOKEN;
const { io, state, _test, expire, tick, cin, config } = await import('./check.mjs');
// the test's own theatres, whatever config.json holds: a multiplex and a single screen on District, a single screen on Justickets
config.cinemas = [
  { id: 'aaa', on: true, name: 'AAA Cinemas', path: '/movies/aaa-cinemas-vizag-CD1102411', prefer: ['SCREEN 7', 'SCREEN 5'], star: 'SCREEN 7' },
  { id: 'sangam', on: true, name: 'Sangam', path: '/movies/sangam-theatre-dondaparthy-vizag-CD677' },
  { id: 'melody', name: 'Melody', source: 'justickets', city: 'visakhapatnam', theatre: 'sri-melody-theatre-jagadamba-junction' },
];

// ---- the fake world ----
const ist = (date, hhmm) => Date.parse(`${date}T${hhmm}:00+05:30`);
let clock = ist('2026-12-24', '08:00');
const out = []; let reads = 0;
io.now = () => clock;
io.sleep = async () => {};
io.log = (...a) => out.push(a.join(' '));
const MOVIES = { KING: ['King', 'Hindi'], DADA: ['Dada', 'Telugu'], AVE: ['Avengers: Doomsday', 'English'], AVT: ['Avengers: Doomsday', 'Telugu'], SPI: ['Spider-Man: Brand New Day', 'English'] };
const world = { dates: ['2026-12-24', '2026-12-25'], shows: [], flicker: null };
const show = (sid, mid, date, hhmm, audi, label, areas, cinema = 'aaa') => ({ sid, mid, date, hhmm, audi, label, areas, cinema });
const A = (rec, plat) => [['RECLINER', rec, 20], ['PLATINUM', plat, 475]];
function page(date, all, cinema) {
  const shows = all.filter(s => s.cinema === cinema);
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
  const cinema = path.includes('sangam') ? 'sangam' : path.includes('aaa-cinemas') ? 'aaa' : 'other';
  if (world.flicker) { const f = world.flicker; world.flicker = null; return page(date, f, cinema); }   // one read that disagrees with the next
  return page(date, world.shows, cinema);
};

// Justickets' open files, made up: the city file, one file per movie, and one show's free seats
const JTM = [{ id: 'M-NBK', name: 'NBK Dada', language: 'Telugu', url: 'nbk-dada' }];
world.jt = [];   // { id, movie, date, hhmm, classes: [[name, left, total]], seats: [...] }
io.json = async url => {
  reads++;
  const T = { id: 'T-MEL', url: 'sri-melody-theatre-jagadamba-junction', name: 'Sri Melody Theatre' };
  if (url.endsWith('JUSTICKETS.visakhapatnam.v1.json')) return { theatres: [T], movies: JTM, filters: world.jt.map(x => ({ theatre: T.id, movie: JTM.find(m => m.url === x.movie).id })) };
  const mv = url.match(/JUSTICKETS\.visakhapatnam\.([a-z0-9-]+)\.v1\.json$/);
  if (mv) return { sessions: world.jt.filter(x => x.movie === mv[1]).map(x => ({ id: x.id, time: `${x.date}T${x.hhmm}:00.000+05:30`, language: 'Telugu', experiences: ['2D'],
    screen: { name: 'Melody', theatre: { url: T.url } }, classes: x.classes.map(([name, availability, total_seats]) => ({ name, availability, total_seats, price: 195 })) })) };
  const av = url.match(/availability\?session_id=([^&]+)/);
  if (av) return { id: av[1], blockedSeats: [], availableSeats: world.jt.find(x => x.id === av[1])?.seats ?? [] };
  throw new Error('unexpected url ' + url);
};

// ---- helpers ----
let failed = 0;
const take = () => out.splice(0).join('\n');
const ok = (cond, what, text = '') => { if (cond) console.log('  ok  ', what); else { failed++; console.log('  FAIL', what, text ? '\n' + text.split('\n').map(l => '       | ' + l).join('\n') : ''); } };
const set = (sid, rec, plat) => { world.shows.find(s => s.sid === sid).areas = A(rec, plat); };
const read = async (date, cinema = 'aaa') => { clock += 61e3; await _test.readDate(cin(cinema), date); await _test.flushBoards(); return take(); };
const { onText, onTap } = _test;
// taps the button of the newest question whose item matches
const tap = async pick => { const id = Object.keys(state.menus).at(-1); const i = state.menus[id].findIndex(pick); if (i < 0) throw new Error('no such button'); await onTap(`p:${id}:${i}`); return take(); };
const watch = name => state.watches.find(w => w.name === name);

world.shows = [
  show('s7a', 'DADA', '2026-12-24', '09:00', 'SCREEN 7', 'Q LUXON LED', A(0, 141)),
  show('s5a', 'DADA', '2026-12-24', '13:05', 'SCREEN 5', 'BARCO LASER ATMOS', A(0, 273)),
  show('s1a', 'DADA', '2026-12-24', '11:00', 'SCREEN 1', 'AUDI 1', A(5, 100)),
  show('s7b', 'DADA', '2026-12-25', '09:00', 'SCREEN 7', 'Q LUXON LED', A(20, 475)),
  show('a7e', 'AVE', '2026-12-24', '18:40', 'SCREEN 7', 'Q LUXON LED', A(0, 148)),
  show('a7f', 'AVE', '2026-12-24', '22:00', 'SCREEN 7', 'Q LUXON LED', A(4, 300)),
  show('a5t', 'AVT', '2026-12-24', '16:15', 'SCREEN 5', 'BARCO LASER ATMOS', A(0, 296)),
  show('k1', 'KING', '2026-12-26', '11:00', 'SANGAM 4K DOLBY ATMOS', '', [['PREMIUM', 5, 532], ['NON PREMIUM', 100, 193]], 'sangam'),
  show('k2', 'KING', '2026-12-26', '14:30', 'SANGAM 4K DOLBY ATMOS', '', [['PREMIUM', 300, 532], ['NON PREMIUM', 100, 193]], 'sangam'),
];

console.log('1. he sends a movie name: it asks which day, then watches');
await onText('dada'); let t = take();
ok(/Dada at AAA Cinemas\. Which day\?/.test(t) && /Thu 24 Dec · 2 shows on 7\/5/.test(t) && /Every day, and new dates/.test(t), 'it asks which day, with the shows on his screens counted', t);
ok(state.watches.length === 0, 'nothing is watched before he answers');
t = await tap(it => it.date === '');
ok(/👁 Dada/.test(t) && /every day/.test(t) && /9:00 AM/.test(t) && /1:05 PM/.test(t), 'every day: a board with the Screen 7 and Screen 5 shows', t);
ok(!/11:00 AM/.test(t), 'the Screen 1 show is not on it', t);
ok(!/Booking opened|Seats freed/.test(t), 'what was already open is not news', t);
ok(state.watches.length === 1 && Object.keys(state.watches[0].shows).length === 3, 'one watch, three shows');

console.log('2. a sold-out class gets seats back');
set('s7a', 2, 141); reads = 0; t = await read('2026-12-24');
ok(/Seats freed/.test(t) && /Recliner 0 → 2\/20/.test(t), 'alert: Recliner 0 → 2', t);
ok(/\[⏹ Stop this watch\]/.test(t), 'the alert carries a stop button', t);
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
ok(/Booking opened/.test(t) && /3:25 PM/.test(t), 'alert: booking opened, 3:25 PM', t);

console.log('6. a new date opens');
world.dates.push('2026-12-26');
world.shows.push(show('s7d', 'DADA', '2026-12-26', '09:00', 'SCREEN 7', 'Q LUXON LED', A(20, 475)));
await read('2026-12-24'); take();                       // any read learns the new date
ok(state.dates.aaa.includes('2026-12-26'), 'the new date is known');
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
ok(!watch('Dada').shows.s7a, 'the 9:00 AM show has left the watch');
set('s7a', 9, 200); t = await read('2026-12-24');
ok(!/Seats freed|Booking opened|Show removed/.test(t), 'seats freed after the start make no alert', t);
ok(!/9:00 AM<\/code> S7 · Recliner <b>9/.test(t) && !/Thu 24 Dec\n⭐\s+9:00 AM/.test(t), 'and it is not on the board', t);

console.log('9. a show is pulled');
world.shows = world.shows.filter(s => s.sid !== 's5a');
t = await read('2026-12-24');
ok(!/Show removed/.test(t), 'one read without it: wait', t);
t = await read('2026-12-24');
ok(/Show removed/.test(t) && /1:05 PM/.test(t), 'second read without it: said', t);

console.log('10. two languages, then ONE DAY: the watch ends when that day\'s last show starts');
await onText('avengers'); t = take();
ok(/in English and Telugu\. Which one\?/.test(t) && /\[English\]/.test(t), 'it asks which language', t);
t = await tap(it => it.lang === 'English');
ok(/Avengers: Doomsday · English at AAA Cinemas\. Which day\?/.test(t) && /Thu 24 Dec · 2 shows on 7\/5/.test(t), 'then which day', t);
t = await tap(it => it.date === '2026-12-24');
ok(/👁 Avengers: Doomsday · English/.test(t) && /Thu 24 Dec only/.test(t) && /6:40 PM/.test(t) && /10:00 PM/.test(t) && !/4:15 PM/.test(t), 'a board for Thu 24 Dec, English only (no Telugu 4:15 PM)', t);
const av = watch('Avengers: Doomsday');
world.shows.push(show('a7x', 'AVE', '2026-12-25', '18:40', 'SCREEN 7', 'Q LUXON LED', A(20, 475)));
t = await read('2026-12-25');
ok(!/Avengers/.test(t), 'a new show on another day is not its business', t);
clock = ist('2026-12-24', '18:40') + 1000; await expire(); take();
ok(state.watches.includes(av) && !av.shows.a7e && av.shows.a7f, 'after 6:40 PM starts, the watch lives on for the 10:00 PM show');
clock = ist('2026-12-24', '22:00') + 1000; await expire(); t = take();
ok(!state.watches.includes(av) && /The last show on Thu 24 Dec at AAA Cinemas has started\. This watch has ended/.test(t), 'after 10:00 PM starts, the watch ends by itself with one line', t);
set('a7f', 20, 475); reads = 0; clock += 10 * 60e3; for (let i = 0; i < 6; i++) { clock += 61e3; await tick(); } t = take();
ok(!/Avengers/.test(t), 'and nothing about it ever alerts again', t);

console.log('11. ONE SHOW: the watch ends when that show starts');
clock = ist('2026-12-25', '08:00');
await onTap(`o:${watch('Dada').id}`); t = take();
ok(/which show\?/.test(t) && /Fri 25 Dec · 3:25 PM · S7/.test(t), 'it lists the shows', t);
t = await tap(it => it.sid === 's7c');
const dada = watch('Dada');
ok(dada.only === 's7c' && Object.keys(dada.shows).join() === 's7c' && /only the 3:25 PM show, Fri 25 Dec/.test(t) && !/Booking opened/.test(t), 'the board is now that one show, and the change is not news', t);
set('s7b', 20, 480); set('s7c', 20, 470); await read('2026-12-25'); take();
world.shows.find(s => s.sid === 's7c').areas = A(0, 470); await read('2026-12-25'); take();
set('s7c', 3, 470); t = await read('2026-12-25');
ok(/Seats freed/.test(t) && /Recliner 0 → 3/.test(t) && !/9:00 AM/.test(t), 'seats freed in that show alert; the other shows of the day are left out', t);
clock = ist('2026-12-25', '15:25') + 1000; await expire(); t = take();
ok(!state.watches.includes(dada) && /The 3:25 PM show on Fri 25 Dec at AAA Cinemas has started\. This watch has ended/.test(t), 'at 3:25 PM the watch ends by itself', t);

console.log('12. a movie the cinema does not have yet');
await onText('spider man'); t = take();
ok(/isn't showing at AAA Cinemas and Sangam yet/.test(t) && /Spider Man Brand New Day/.test(t), 'it finds the title on District and asks', t);
t = await tap(it => it.name === 'Spider Man Brand New Day');
ok(/Wait for Spider Man Brand New Day where\?/.test(t) && /\[Sangam\]/.test(t) && /\[Both\]/.test(t), 'it asks at which theatre to wait', t);
t = await tap(it => it.cins.length === 1 && it.cins[0] === 'aaa');
ok(/Not at this cinema yet/.test(t), 'the board says it is waiting', t);
world.shows.push(show('sp7', 'SPI', '2026-12-26', '21:00', 'SCREEN 7', 'Q LUXON LED', A(20, 475)));
t = await read('2026-12-26');
ok(/Booking opened/.test(t) && /Spider-Man: Brand New Day/.test(t) && /9:00 PM/.test(t), 'alert when its booking opens', t);

console.log('13. screens and the every-seat switch');
const sp = watch('Spider-Man: Brand New Day');
await onTap(`s:${sp.id}:a`); t = take();
ok(JSON.stringify(sp.screens) === '["SCREEN 7"]' && !/Booking opened/.test(t), 'Screen 7 only, and the change is not news', t);
await onTap(`e:${sp.id}`); take();
set('sp7', 20, 470); await read('2026-12-26'); take();
set('sp7', 20, 471); t = await read('2026-12-26');
ok(/Seats freed/.test(t) && /Platinum 470 → 471/.test(t), 'every freed seat: one seat back is an alert', t);

console.log('13b. A SECOND THEATRE: Sangam, a single screen');
await onText('king'); t = take();
ok(/King at Sangam\. Which day\?/.test(t) && /Sat 26 Dec · 2 shows/.test(t), 'a movie only at Sangam goes straight to the day question', t);
t = await tap(it => it.date === '2026-12-26');
ok(/👁 King/.test(t) && /Sangam · Sat 26 Dec only/.test(t) && /11:00 AM<?\/?c?o?d?e?>? · Premium 5\/532/.test(t.replace(/<[^>]+>/g, '')) && !/Screen 7 only/.test(t), 'its board: the theatre, no screen buttons, seats per class', t);
world.shows.find(s => s.sid === 'k1').areas = [['PREMIUM', 7, 532], ['NON PREMIUM', 100, 193]];
t = await read('2026-12-26', 'sangam');
ok(/Seats freed/.test(t) && /Premium 5 → 7\/532/.test(t) && /\nSangam\n/.test(t), 'his example: 5 available becomes 7, an alert that names the theatre', t);
world.shows.push(show('d-s', 'DADA', '2026-12-26', '18:00', 'SANGAM 4K DOLBY ATMOS', '', [['PREMIUM', 500, 532]], 'sangam'));
world.shows.push(show('d-a', 'DADA', '2026-12-26', '09:00', 'SCREEN 7', 'Q LUXON LED', A(20, 475)));
clock += 2 * 60e3; await onText('dada'); t = take();
ok(/Dada is at AAA Cinemas and Sangam\. Where\?/.test(t) && /\[Both\]/.test(t), 'a movie at both theatres: it asks where', t);
t = await tap(it => it.cins.length === 2);
ok(/Dada at AAA Cinemas and Sangam\. Which day\?/.test(t), 'then which day', t);
t = await tap(it => it.date === '2026-12-26');
ok(state.watches.filter(w => w.name === 'Dada').map(w => w.cinema).sort().join() === 'aaa,sangam' && /AAA Cinemas · ⭐ Screen 7 \+ Screen 5 · Sat 26 Dec only/.test(t) && /Sangam · Sat 26 Dec only/.test(t), 'two watches, one board each', t);
for (const w of state.watches.filter(w => w.name === 'Dada' || w.name === 'King')) await onTap(`x:${w.id}`); take();

console.log('13c. JUSTICKETS: Melody, with the seats named');
await onTap('c:melody'); t = take();
ok(/\[✓ Melody · Justickets\]/.test(t), '/cinemas: Melody switched on', t);
world.jt = [
  { id: 'j1', movie: 'nbk-dada', date: '2026-12-26', hhmm: '14:30', classes: [['Premium', 5, 575], ['Non Premium', 0, 202]], seats: [] },
  { id: 'j2', movie: 'nbk-dada', date: '2026-12-26', hhmm: '21:45', classes: [['Premium', 300, 575], ['Non Premium', 100, 202]], seats: [] },
];
clock += 2 * 60e3; await onText('nbk'); t = take();
ok(/NBK Dada at Melody\. Which day\?/.test(t) && /Sat 26 Dec · 2 shows/.test(t), 'a movie read from Justickets: which day', t);
t = await tap(it => it.date === '2026-12-26');
ok(/👁 NBK Dada/.test(t) && /Melody · Sat 26 Dec only/.test(t) && /2:30 PM · Non Premium 0\/202 · Premium 5\/575/.test(t) && /from Justickets/.test(t), 'its board, seats per class, from Justickets', t);
Object.assign(world.jt[0], { classes: [['Premium', 7, 575], ['Non Premium', 0, 202]], seats: ['Premium_H4', 'Premium_H6', 'Premium_I22', 'Premium_H20', 'Premium_I1', 'Premium_I7', 'Premium_H2'] });
t = await read('2026-12-26', 'melody');
ok(/Seats freed/.test(t) && /Premium 5 → 7\/575/.test(t) && /Free now: Premium: H2, H4, H6, H20, I1, I7, I22/.test(t) && /on Justickets/.test(t), 'seats freed, and it names the free seats', t);
world.jt.push({ id: 'j3', movie: 'nbk-dada', date: '2026-12-27', hhmm: '11:00', classes: [['Premium', 575, 575]], seats: [] });
t = await read('2026-12-27', 'melody');
ok(!/Booking opened/.test(t), 'a one-day watch says nothing about another day', t);
world.shows.push(show('d-a2', 'DADA', '2026-12-27', '09:00', 'SCREEN 7', 'Q LUXON LED', A(20, 475)));
clock += 2 * 60e3; await onText('dada'); t = take();
ok(/“dada” matches more than one title/.test(t) && /\[Dada · AAA Cinemas and Sangam\]/.test(t) && /\[NBK Dada · Melody\]/.test(t) && /They are the same movie: all of these/.test(t), 'two spellings of one movie: it asks, and offers "the same movie"', t);
t = await tap(it => it.t === 'same');
ok(/Dada is at AAA Cinemas, Sangam and Melody\. Where\?/.test(t) && /\[All 3\]/.test(t), 'then where, across both sites', t);
t = await tap(it => it.cins.length === 3);
t = await tap(it => it.date === '2026-12-27');
ok(state.watches.filter(w => w.date === '2026-12-27').map(w => `${w.cinema}:${w.name}`).sort().join() === 'aaa:Dada,melody:NBK Dada,sangam:Dada', 'one watch at each theatre, each under that site\'s own title', t);
for (const w of state.watches.filter(w => /Dada/.test(w.name))) await onTap(`x:${w.id}`); take();
await onTap('c:melody'); take();

console.log('14. "stop" stops, it never starts a watch for a movie called stop');
await onText('avengers'); await tap(it => it.date === ''); take();   // by now only the English shows are still ahead
await onText('stop'); t = take();
ok(/Stop which one\?/.test(t) && state.watches.length === 2, 'two watches: it asks which', t);
await onTap('xa'); t = take();
ok(state.watches.length === 0 && /Nothing is being watched now/.test(t), 'stop all: nothing left', t);
reads = 0; for (let i = 0; i < 10; i++) { clock += 5 * 60e3; await tick(); }
ok(reads === 0 && take() === '', 'with nothing watched, ten turns of the loop read nothing from District and say nothing');

console.log('15. an every-day watch ends when the movie has left the cinema');
await onText('dada'); await tap(it => it.cins.length === 1 && it.cins[0] === 'aaa'); await tap(it => it.date === ''); take();
world.shows = world.shows.filter(s => s.mid !== 'DADA');
clock += 80 * 3600e3; await expire(); t = take();   // every show it knew has started, and the movie was last seen over 36 h ago
ok(/This watch has ended/.test(t) && state.watches.length === 0, 'ended by itself, with one line', t);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
