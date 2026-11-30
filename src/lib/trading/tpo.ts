// Market Profile (TPO, Time Price Opportunity): each session (a UTC day) is cut into time periods, every period gets a
// letter, and a row of the price ladder collects the letters of the periods that traded through it. The shape of the
// stacked letters shows where the market spent its time: point of control, value area, initial balance, single prints.

export const TPO_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwx"; // 50: enough for the 48 half-hour periods of a day
export const DAY_MS = 86_400_000;
export const TPO_MIN_PERIOD_MS = 30 * 60_000;

export interface TpoConfig {
  enabled: boolean;
  periodMin: 30 | 60; // minutes per letter (never shorter than the chart's candles)
  va: number; // value area, percent of all TPOs
}
export const TPO_MIN_ROW_PX = 10; // rows are at least this tall so a letter fits
export const TPO_MIN_VA = 50;
export const TPO_MAX_VA = 95;
export const DEFAULT_TPO: TpoConfig = { enabled: false, periodMin: 30, va: 70 };

type Bar = { t: number; h: number; l: number };

export interface TpoPeriod {
  index: number; // within the session, from 0 (letter A)
  letter: string;
  start: number; // ms
  low: number;
  high: number;
}
export interface TpoRow {
  k: number; // the row spans [k * step, (k + 1) * step)
  price: number; // its lower edge
  periods: number[]; // indices of the periods that traded in it, ascending
}
export interface TpoSession {
  start: number;
  end: number;
  periodMs: number;
  step: number;
  periods: TpoPeriod[];
  rows: TpoRow[]; // dense from the highest row down; a row nobody traded in has no periods
  total: number; // all TPOs
  partial: boolean; // the loaded candles begin after the session did, so early periods are missing
}

/** The row of a price. The small offset keeps a price exactly on a row edge from drifting into the row below. */
export const rowOf = (price: number, step: number): number => Math.floor(price / step + 1e-9);

/**
 * Builds the profile of every session the candles touch. `periodMs` must be at least the candle length; candles are
 * assigned to the period their open time falls in. Candles must be sorted by time.
 */
export function buildSessions(candles: ArrayLike<Bar>, step: number, periodMs: number, sessionMs = DAY_MS): TpoSession[] {
  const n = candles.length;
  if (n === 0 || !(step > 0) || !Number.isFinite(step) || !(periodMs > 0) || !(sessionMs >= periodMs)) return [];
  const bySession = new Map<number, Map<number, { low: number; high: number }>>();
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    if (!Number.isFinite(c.t) || !Number.isFinite(c.h) || !Number.isFinite(c.l)) continue;
    const s = Math.floor(c.t / sessionMs) * sessionMs;
    const idx = Math.floor((c.t - s) / periodMs);
    if (idx >= TPO_LETTERS.length) continue;
    let ps = bySession.get(s);
    if (!ps) bySession.set(s, (ps = new Map()));
    const hi = Math.max(c.h, c.l);
    const lo = Math.min(c.h, c.l);
    const p = ps.get(idx);
    if (p) {
      p.low = Math.min(p.low, lo);
      p.high = Math.max(p.high, hi);
    } else ps.set(idx, { low: lo, high: hi });
  }
  const firstT = candles[0].t;
  const out: TpoSession[] = [];
  for (const [start, ps] of [...bySession.entries()].sort((a, b) => a[0] - b[0])) {
    const periods: TpoPeriod[] = [...ps.entries()].sort((a, b) => a[0] - b[0]).map(([index, p]) => ({ index, letter: TPO_LETTERS[index], start: start + index * periodMs, low: p.low, high: p.high }));
    let kHigh = -Infinity;
    let kLow = Infinity;
    const spans = periods.map((p) => {
      const a = rowOf(p.low, step);
      const b = rowOf(p.high, step);
      kHigh = Math.max(kHigh, b);
      kLow = Math.min(kLow, a);
      return [a, b] as const;
    });
    const rows: TpoRow[] = [];
    let total = 0;
    for (let k = kHigh; k >= kLow; k--) {
      const here: number[] = [];
      periods.forEach((p, j) => {
        if (spans[j][0] <= k && k <= spans[j][1]) here.push(p.index);
      });
      total += here.length;
      rows.push({ k, price: k * step, periods: here });
    }
    out.push({ start, end: start + sessionMs, periodMs, step, periods, rows, total, partial: start < firstT });
  }
  return out;
}

export interface TpoStats {
  pocRow: number; // index into session.rows
  pocK: number;
  pocPrice: number; // centre of the point-of-control row
  pocCount: number;
  vahRow: number; // value-area rows (indices into session.rows; vah is the top)
  valRow: number;
  vah: number; // upper edge of the top value-area row
  val: number; // lower edge of the bottom value-area row
  vaCount: number;
  total: number;
  ib: { high: number; low: number } | null; // range of the first two periods (A and B)
  singles: number[]; // rows (k) with exactly one TPO
}

/**
 * Point of control: the row with the most TPOs (ties go to the row nearest the middle of the profile, then the higher one).
 * Value area: grown from the point of control by comparing the two rows above with the two below and adding the larger
 * pair (ties go up) until it holds `vaFraction` of all TPOs. Initial balance: the high-low of periods A and B.
 */
export function sessionStats(s: TpoSession, vaFraction: number): TpoStats | null {
  if (s.total <= 0 || s.rows.length === 0) return null;
  const cnt = s.rows.map((r) => r.periods.length);
  const mid = (cnt.length - 1) / 2;
  let poc = 0;
  for (let i = 1; i < cnt.length; i++) {
    if (cnt[i] > cnt[poc] || (cnt[i] === cnt[poc] && Math.abs(i - mid) < Math.abs(poc - mid))) poc = i;
  }
  const need = Math.min(1, Math.max(0, vaFraction)) * s.total - 1e-9;
  let up = poc;
  let down = poc;
  let area = cnt[poc];
  while (area < need && (up > 0 || down < cnt.length - 1)) {
    const a1 = up - 1 >= 0 ? cnt[up - 1] : 0;
    const a2 = up - 2 >= 0 ? cnt[up - 2] : 0;
    const b1 = down + 1 < cnt.length ? cnt[down + 1] : 0;
    const b2 = down + 2 < cnt.length ? cnt[down + 2] : 0;
    const canUp = up > 0;
    const canDown = down < cnt.length - 1;
    if (canUp && (!canDown || a1 + a2 >= b1 + b2)) {
      area += a1 + a2;
      up = Math.max(0, up - 2);
    } else {
      area += b1 + b2;
      down = Math.min(cnt.length - 1, down + 2);
    }
  }
  const ab = s.periods.filter((p) => p.index <= 1);
  const hasA = ab.some((p) => p.index === 0);
  return {
    pocRow: poc,
    pocK: s.rows[poc].k,
    pocPrice: (s.rows[poc].k + 0.5) * s.step,
    pocCount: cnt[poc],
    vahRow: up,
    valRow: down,
    vah: (s.rows[up].k + 1) * s.step,
    val: s.rows[down].k * s.step,
    vaCount: Math.min(s.total, area),
    total: s.total,
    ib: hasA ? { high: Math.max(...ab.map((p) => p.high)), low: Math.min(...ab.map((p) => p.low)) } : null,
    singles: s.rows.filter((r) => r.periods.length === 1).map((r) => r.k),
  };
}

/** A colour for a period: from blue (early in the session) to orange (late). */
export function periodColor(index: number, count: number): string {
  const f = count <= 1 ? 0 : Math.min(1, Math.max(0, index / (count - 1)));
  return `hsl(${Math.round(210 - 180 * f)} 70% 64%)`;
}

/** The period length actually used: the setting, but never shorter than the chart's candles (or the minimum). */
export const effectivePeriodMs = (periodMin: number, tfMs: number): number => Math.max(TPO_MIN_PERIOD_MS, periodMin * 60_000, tfMs);

/** A profile needs candles shorter than the session. */
export const tpoSupported = (tfMs: number): boolean => tfMs > 0 && tfMs < DAY_MS;

export function parseTpoConfig(raw: unknown): TpoConfig {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    enabled: typeof o.enabled === "boolean" ? o.enabled : DEFAULT_TPO.enabled,
    periodMin: o.periodMin === 60 ? 60 : 30,
    va: typeof o.va === "number" && Number.isInteger(o.va) && o.va >= TPO_MIN_VA && o.va <= TPO_MAX_VA ? o.va : DEFAULT_TPO.va,
  };
}

const KEY = "lifeinception.terminal.chart.tpo.v1";
export function loadTpoConfig(): TpoConfig {
  try {
    const s = window.localStorage.getItem(KEY);
    return parseTpoConfig(s ? JSON.parse(s) : null);
  } catch {
    return { ...DEFAULT_TPO };
  }
}
export function saveTpoConfig(cfg: TpoConfig): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(cfg));
  } catch {
    /* storage may be blocked; the setting just won't be remembered */
  }
}
