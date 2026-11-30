// Market Profile (TPO): sessions, periods and letters, rows, point of control, value area, initial balance, settings.
const assert = require('assert');
const T = require('../.test-build/tpo.js');
const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
const M = 60000, P = 30 * M, DAY = T.DAY_MS;
const C = (t, l, h) => ({ t, l, h });
const rowsOf = (s) => s.rows.map((r) => [r.k, r.periods.map((i) => T.TPO_LETTERS[i]).join('')]);

// ---- letters and constants ----
assert.strictEqual(T.TPO_LETTERS.length, 50); assert.strictEqual(T.TPO_LETTERS[0], 'A'); assert.strictEqual(T.TPO_LETTERS[25], 'Z'); assert.strictEqual(T.TPO_LETTERS[26], 'a'); assert.strictEqual(new Set(T.TPO_LETTERS).size, 50);
assert(48 <= T.TPO_LETTERS.length, 'room for every 30-minute period of a day');

// ---- rows of a price: an edge belongs to the row above it, without floating-point drift ----
assert.strictEqual(T.rowOf(10, 1), 10); assert.strictEqual(T.rowOf(10.999, 1), 10); assert.strictEqual(T.rowOf(0.3, 0.1), 3); assert.strictEqual(T.rowOf(68000, 0.5), 136000); assert.strictEqual(T.rowOf(67999.99, 0.5), 135999); assert.strictEqual(T.rowOf(-0.5, 1), -1);
assert.strictEqual(T.rowOf(2.5, 2.5), 1); assert.strictEqual(T.rowOf(7.5, 2.5), 3);

// ---- a hand-worked session: four periods, step 1 ----
//  A [10, 12.5] -> rows 10..12      B [11, 14.5] -> rows 11..14
//  C [12, 13.5] -> rows 12..13      D [12.2, 12.8] -> row 12
const hand = [C(0, 10, 12.5), C(10 * M, 11, 12), C(30 * M, 11, 14.5), C(60 * M, 12, 13.5), C(90 * M, 12.2, 12.8)];
let ss = T.buildSessions(hand, 1, P);
assert.strictEqual(ss.length, 1); let s0 = ss[0];
assert.strictEqual(s0.start, 0); assert.strictEqual(s0.end, DAY); assert.strictEqual(s0.periodMs, P); assert.strictEqual(s0.step, 1); assert.strictEqual(s0.partial, false);
assert.deepStrictEqual(s0.periods.map((p) => [p.index, p.letter, p.start, p.low, p.high]), [[0, 'A', 0, 10, 12.5], [1, 'B', P, 11, 14.5], [2, 'C', 2 * P, 12, 13.5], [3, 'D', 3 * P, 12.2, 12.8]]);
assert.deepStrictEqual(rowsOf(s0), [[14, 'B'], [13, 'BC'], [12, 'ABCD'], [11, 'AB'], [10, 'A']]);
assert.deepStrictEqual(s0.rows.map((r) => r.price), [14, 13, 12, 11, 10]); assert.strictEqual(s0.total, 10);
let st = T.sessionStats(s0, 0.7);
assert.strictEqual(st.pocK, 12); assert.strictEqual(st.pocRow, 2); assert.strictEqual(st.pocCount, 4); assert(close(st.pocPrice, 12.5));
// value area: need 7 of 10; 4 at the POC, then the two rows above (2+1) tie the two below (2+1): ties go up
assert.strictEqual(st.vahRow, 0); assert.strictEqual(st.valRow, 2); assert.strictEqual(st.vaCount, 7); assert(close(st.vah, 15)); assert(close(st.val, 12));
assert.deepStrictEqual(st.ib, { high: 14.5, low: 10 }); assert.deepStrictEqual(st.singles, [14, 10]); assert.strictEqual(st.total, 10);
// a bigger share also takes the rows below
st = T.sessionStats(s0, 1); assert.strictEqual(st.vaCount, 10); assert.strictEqual(st.valRow, 4); assert.strictEqual(st.vahRow, 0); assert(close(st.val, 10));
st = T.sessionStats(s0, 0.3); assert.strictEqual(st.vahRow, 2); assert.strictEqual(st.valRow, 2); assert.strictEqual(st.vaCount, 4, 'the point of control alone already holds 30%');

// ---- point of control ties: nearest the middle, then the higher row ----
const mk = (counts) => ({ start: 0, end: DAY, periodMs: P, step: 1, periods: [], total: counts.reduce((a, b) => a + b, 0), partial: false, rows: counts.map((c, i) => ({ k: counts.length - i, price: counts.length - i, periods: Array.from({ length: c }, (_, j) => j) })) });
assert.strictEqual(T.sessionStats(mk([3, 1, 3]), 0.7).pocRow, 0, 'equal ends: the higher one');
assert.strictEqual(T.sessionStats(mk([1, 3, 1, 3, 1]), 0.7).pocRow, 1, 'two 3s equally far from the middle (index 2): the higher');
assert.strictEqual(T.sessionStats(mk([2, 2, 2, 2]), 0.7).pocRow, 1, 'four equal rows: nearest the middle, higher of the two');
assert.strictEqual(T.sessionStats(mk([1, 5, 2, 5, 1, 1]), 0.7).pocRow, 3, 'ties pick the one nearer the middle (index 2.5)');
// value area on a single row, and an edge profile
st = T.sessionStats(mk([4]), 0.7); assert.strictEqual(st.vahRow, 0); assert.strictEqual(st.valRow, 0); assert.strictEqual(st.vaCount, 4);
st = T.sessionStats(mk([9, 1, 1]), 0.95); assert.strictEqual(st.pocRow, 0); assert.strictEqual(st.valRow, 2); assert.strictEqual(st.vaCount, 11);
// the value area never exceeds the profile, holds at least its share, and always contains the POC
let seed = 5; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
for (let trial = 0; trial < 200; trial++) {
  const counts = Array.from({ length: 1 + Math.floor(rnd() * 40) }, () => Math.floor(rnd() * 9)); if (!counts.some((c) => c > 0)) counts[0] = 3;
  for (const f of [0.5, 0.7, 0.9, 0.95]) {
    const sx = T.sessionStats(mk(counts), f); const total = counts.reduce((a, b) => a + b, 0);
    assert(sx.vaCount >= Math.min(f * total, total) - 1e-6, `holds ${f}`); assert(sx.vaCount <= total); assert(sx.vahRow <= sx.pocRow && sx.pocRow <= sx.valRow);
    assert.strictEqual(sx.vaCount, counts.slice(sx.vahRow, sx.valRow + 1).reduce((a, b) => a + b, 0), 'count matches the rows');
    assert(counts[sx.pocRow] === Math.max(...counts), 'POC holds the most');
  }
}
assert.strictEqual(T.sessionStats(mk([]), 0.7), null); assert.strictEqual(T.sessionStats(mk([0, 0]), 0.7), null);

// ---- initial balance: periods A and B only ----
st = T.sessionStats(T.buildSessions([C(2 * P, 5, 9), C(3 * P, 4, 20)], 1, P)[0], 0.7); assert.strictEqual(st.ib, null, 'a session that starts at C has no initial balance');
st = T.sessionStats(T.buildSessions([C(0, 10, 12), C(P, 11, 15), C(2 * P, 1, 99)], 1, P)[0], 0.7); assert.deepStrictEqual(st.ib, { high: 15, low: 10 }, 'later periods do not move it');
st = T.sessionStats(T.buildSessions([C(0, 10, 12), C(2 * P, 1, 99)], 1, P)[0], 0.7); assert.deepStrictEqual(st.ib, { high: 12, low: 10 }, 'B missing: A alone');

// ---- sessions: midnight splits, indices restart, gaps ----
ss = T.buildSessions([C(DAY - P, 100, 101), C(DAY, 200, 201), C(DAY + P, 201, 202)], 1, P);
assert.strictEqual(ss.length, 2); assert.deepStrictEqual(ss.map((s) => s.start), [0, DAY]);
assert.deepStrictEqual(ss[0].periods.map((p) => [p.index, p.letter]), [[47, 'v']]); assert.deepStrictEqual(ss[1].periods.map((p) => [p.index, p.letter]), [[0, 'A'], [1, 'B']]);
ss = T.buildSessions([C(0, 10, 11), C(2 * P, 20, 21)], 1, P);                       // period B missing; rows in between exist but are empty
assert.deepStrictEqual(rowsOf(ss[0]).filter(([, l]) => l === ''), Array.from({ length: 8 }, (_, i) => [19 - i, ''])); assert.strictEqual(ss[0].rows.length, 12); assert.strictEqual(ss[0].total, 4);
// a one-hour chart candle lands in the right 1-hour period; two 30-minute periods share a letter when the period is longer
ss = T.buildSessions([C(0, 1, 2), C(30 * M, 1, 5), C(60 * M, 3, 4)], 1, 60 * M); assert.deepStrictEqual(ss[0].periods.map((p) => [p.letter, p.low, p.high]), [['A', 1, 5], ['B', 3, 4]]);
// partial sessions: the candles begin after the session did
assert.strictEqual(T.buildSessions([C(10 * P, 1, 2), C(11 * P, 1, 2)], 1, P)[0].partial, true); assert.strictEqual(T.buildSessions([C(0, 1, 2)], 1, P)[0].partial, false);
ss = T.buildSessions([C(DAY - P, 1, 2), C(DAY, 1, 2)], 1, P); assert.deepStrictEqual(ss.map((s) => s.partial), [true, false], 'only the first session can be cut off');

// ---- degenerate input ----
for (const bad of [[[], 1, P], [hand, 0, P], [hand, -1, P], [hand, NaN, P], [hand, 1, 0], [hand, 1, NaN]]) assert.deepStrictEqual(T.buildSessions(...bad), [], JSON.stringify(bad).slice(0, 30));
assert.deepStrictEqual(T.buildSessions(hand, 1, DAY * 2), [], 'a period longer than the session');
assert.strictEqual(T.buildSessions([C(0, 10, 11), { t: P, l: NaN, h: 5 }, { t: 2 * P, l: 3, h: Infinity }], 1, P)[0].periods.length, 1, 'bad candles are skipped');
assert.deepStrictEqual(rowsOf(T.buildSessions([C(0, 12, 10)], 1, P)[0]), [[12, 'A'], [11, 'A'], [10, 'A']], 'high below low is read as the range');
// the profile of one price: a flat candle is one row
assert.deepStrictEqual(rowsOf(T.buildSessions([C(0, 10.5, 10.5)], 1, P)[0]), [[10, 'A']]);
// prices exactly on a row edge
assert.deepStrictEqual(rowsOf(T.buildSessions([C(0, 10, 12)], 1, P)[0]), [[12, 'A'], [11, 'A'], [10, 'A']], 'a high exactly on an edge touches the row it opens');
assert.deepStrictEqual(rowsOf(T.buildSessions([C(0, 0.3, 0.5)], 0.1, P)[0]).map(([k]) => k), [5, 4, 3]);

// ---- against a naive reference on random candles over several days ----
let px = 100; const walk = [];
for (let i = 0; i < 3 * 1440; i++) { px *= 1 + (rnd() - 0.5) * 0.002; walk.push({ t: 5 * DAY + 7 * 3600e3 + i * M, l: px * (1 - rnd() * 0.001), h: px * (1 + rnd() * 0.001) }); }
for (const [step, per] of [[0.05, 30 * M], [0.5, 30 * M], [0.25, 60 * M], [1, 4 * 60 * M]]) {
  const got = T.buildSessions(walk, step, per);
  const bySess = new Map();
  for (const c of walk) { const s0 = Math.floor(c.t / DAY) * DAY, idx = Math.floor((c.t - s0) / per); if (!bySess.has(s0)) bySess.set(s0, new Map()); const m = bySess.get(s0); const e = m.get(idx); if (e) { e.low = Math.min(e.low, c.l); e.high = Math.max(e.high, c.h); } else m.set(idx, { low: c.l, high: c.h }); }
  assert.strictEqual(got.length, bySess.size);
  for (const s of got) {
    const m = bySess.get(s.start); assert.strictEqual(s.periods.length, m.size);
    const ks = [...m.values()].flatMap((p) => [Math.floor(p.low / step + 1e-9), Math.floor(p.high / step + 1e-9)]); const kh = Math.max(...ks), kl = Math.min(...ks);
    assert.strictEqual(s.rows[0].k, kh); assert.strictEqual(s.rows.at(-1).k, kl); assert.strictEqual(s.rows.length, kh - kl + 1);
    for (const r of s.rows) { const want = [...m.entries()].filter(([, p]) => Math.floor(p.low / step + 1e-9) <= r.k && r.k <= Math.floor(p.high / step + 1e-9)).map(([i]) => i).sort((a, b) => a - b); assert.deepStrictEqual(r.periods, want, `row ${r.k}`); }
    assert.strictEqual(s.total, s.rows.reduce((a, r) => a + r.periods.length, 0));
  }
  assert.deepStrictEqual(got.map((s) => s.partial), got.map((_, i) => i === 0 && got[0].start < walk[0].t));
}

// ---- colours, periods and settings ----
assert.strictEqual(T.periodColor(0, 10), 'hsl(210 70% 64%)'); assert.strictEqual(T.periodColor(9, 10), 'hsl(30 70% 64%)'); assert.strictEqual(T.periodColor(0, 1), 'hsl(210 70% 64%)'); assert.strictEqual(T.periodColor(99, 10), 'hsl(30 70% 64%)'); assert.strictEqual(T.periodColor(-3, 10), 'hsl(210 70% 64%)'); assert(T.periodColor(5, 11).includes('120'));
assert.strictEqual(T.effectivePeriodMs(30, M), 30 * M); assert.strictEqual(T.effectivePeriodMs(60, M), 60 * M); assert.strictEqual(T.effectivePeriodMs(30, 5 * M), 30 * M); assert.strictEqual(T.effectivePeriodMs(30, 4 * 60 * M), 4 * 60 * M); assert.strictEqual(T.effectivePeriodMs(60, 15 * M), 60 * M); assert.strictEqual(T.effectivePeriodMs(15, M), 30 * M, 'never below 30 minutes');
assert.strictEqual(T.tpoSupported(M), true); assert.strictEqual(T.tpoSupported(4 * 3600e3), true); assert.strictEqual(T.tpoSupported(DAY), false); assert.strictEqual(T.tpoSupported(0), false); assert.strictEqual(T.tpoSupported(NaN), false);
assert.deepStrictEqual(T.parseTpoConfig(undefined), T.DEFAULT_TPO); assert.notStrictEqual(T.parseTpoConfig(undefined), T.DEFAULT_TPO);
for (const junk of [null, 3, 'x', [], {}]) assert.deepStrictEqual(T.parseTpoConfig(junk), T.DEFAULT_TPO);
assert.deepStrictEqual(T.parseTpoConfig({ enabled: true, periodMin: 60, va: 80 }), { enabled: true, periodMin: 60, va: 80 });
for (const v of [15, 45, '60', NaN, null]) assert.strictEqual(T.parseTpoConfig({ periodMin: v }).periodMin, 30, String(v));
for (const v of [49, 96, 70.5, '70', NaN]) assert.strictEqual(T.parseTpoConfig({ va: v }).va, 70, String(v)); assert.strictEqual(T.parseTpoConfig({ va: 50 }).va, 50); assert.strictEqual(T.parseTpoConfig({ va: 95 }).va, 95); assert.strictEqual(T.parseTpoConfig({ enabled: 1 }).enabled, false);
const mem = {};
global.window = { localStorage: { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } } };
assert.deepStrictEqual(T.loadTpoConfig(), T.DEFAULT_TPO); T.saveTpoConfig({ enabled: true, periodMin: 60, va: 85 }); assert.deepStrictEqual(T.loadTpoConfig(), { enabled: true, periodMin: 60, va: 85 });
mem[Object.keys(mem)[0]] = '{bad'; assert.deepStrictEqual(T.loadTpoConfig(), T.DEFAULT_TPO);
global.window = { localStorage: { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } } };
assert.deepStrictEqual(T.loadTpoConfig(), T.DEFAULT_TPO); T.saveTpoConfig(T.DEFAULT_TPO); delete global.window;

// ---- speed: a week of one-minute candles on a fine ladder ----
let p2 = 68000; const week = Array.from({ length: 10000 }, (_, i) => { p2 *= 1 + (rnd() - 0.5) * 0.001; return { t: i * M, l: p2 * 0.9995, h: p2 * 1.0005 }; });
const t0 = process.hrtime.bigint(); for (const s of T.buildSessions(week, 5, P)) T.sessionStats(s, 0.7); const ms = Number(process.hrtime.bigint() - t0) / 1e6;
assert(ms < 400, `a week of candles took ${ms.toFixed(0)}ms`);
console.log('tpo: ok');
