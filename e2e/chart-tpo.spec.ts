import type { Page } from "@playwright/test";
import { expect, test } from "./support/test";
import { BASE_PRICES, installMockBinance, type Mock } from "./support/mockBinance";
import { chartCanvas, chartState, chartTpo, clickTimeframe, openTerminal, reloadTerminal, type TpoSessionState } from "./support/terminal";

const BASE = BASE_PRICES.BTCUSDT;
const MIN = 60_000;
const DAY = 86_400_000;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwx";
const button = (page: Page) => page.getByRole("button", { name: "Market profile TPO", exact: true });
const popover = (page: Page) => page.getByRole("dialog", { name: "Market profile TPO" });
const show = (page: Page) => page.getByRole("checkbox", { name: "Show market profile" });
const periodSelect = (page: Page) => page.getByLabel("TPO period");
const vaInput = (page: Page) => page.getByLabel("TPO value area percent");

/** The mock's 1-minute candle `b` minutes before the current one (history "swing"; the live candle comes from the stream). */
const swingCandle = (b: number) => {
  if (b === 0) return { l: BASE * 0.9998, h: BASE * 1.0002 };
  const c = BASE * (1 + 0.03 * Math.sin((2 * Math.PI * -b) / 48));
  return { l: c * 0.999, h: c * 1.001 };
};

interface ExpSession {
  start: number;
  periods: Map<number, { low: number; high: number }>;
  rows: Map<number, number[]>;
  kHigh: number;
  kLow: number;
  total: number;
}

/** Independent reference for the profile of every session the loaded 1-minute candles touch. */
function expectedSessions(mock: Mock, loaded: number, step: number, periodMs: number): Map<number, ExpSession> {
  const per = new Map<number, Map<number, { low: number; high: number }>>();
  for (let i = 0; i < loaded; i++) {
    const b = loaded - 1 - i;
    const t = mock.curMinute - b * MIN;
    const s0 = Math.floor(t / DAY) * DAY;
    const idx = Math.floor((t - s0) / periodMs);
    const c = swingCandle(b);
    if (!per.has(s0)) per.set(s0, new Map());
    const e = per.get(s0)!.get(idx);
    if (e) {
      e.low = Math.min(e.low, c.l);
      e.high = Math.max(e.high, c.h);
    } else per.get(s0)!.set(idx, { low: c.l, high: c.h });
  }
  const out = new Map<number, ExpSession>();
  for (const [start, periods] of per) {
    const spans = [...periods.entries()].map(([idx, p]) => ({ idx, a: Math.floor(p.low / step + 1e-9), b: Math.floor(p.high / step + 1e-9) }));
    const kHigh = Math.max(...spans.map((s) => s.b));
    const kLow = Math.min(...spans.map((s) => s.a));
    const rows = new Map<number, number[]>();
    let total = 0;
    for (let k = kHigh; k >= kLow; k--) {
      const here = spans.filter((s) => s.a <= k && k <= s.b).map((s) => s.idx).sort((x, y) => x - y);
      rows.set(k, here);
      total += here.length;
    }
    out.set(start, { start, periods, rows, kHigh, kLow, total });
  }
  return out;
}

/** Point of control and value area, worked out again from the rows (see sessionStats for the rules). */
function expectedStats(s: ExpSession, step: number, va: number) {
  const ks = [...s.rows.keys()];
  const cnt = ks.map((k) => s.rows.get(k)!.length);
  const mid = (cnt.length - 1) / 2;
  let poc = 0;
  for (let i = 1; i < cnt.length; i++) if (cnt[i] > cnt[poc] || (cnt[i] === cnt[poc] && Math.abs(i - mid) < Math.abs(poc - mid))) poc = i;
  const need = (va / 100) * s.total - 1e-9;
  let up = poc;
  let down = poc;
  let area = cnt[poc];
  while (area < need && (up > 0 || down < cnt.length - 1)) {
    const above = (cnt[up - 1] ?? 0) + (cnt[up - 2] ?? 0);
    const below = (cnt[down + 1] ?? 0) + (cnt[down + 2] ?? 0);
    if (up > 0 && (down >= cnt.length - 1 || above >= below)) {
      area += above;
      up = Math.max(0, up - 2);
    } else {
      area += below;
      down = Math.min(cnt.length - 1, down + 2);
    }
  }
  const ab = [...s.periods.entries()].filter(([i]) => i <= 1);
  return {
    pocK: ks[poc],
    pocCount: cnt[poc],
    vahRow: up,
    valRow: down,
    vah: (ks[up] + 1) * step,
    val: ks[down] * step,
    vaCount: Math.min(s.total, area),
    ib: s.periods.has(0) ? { high: Math.max(...ab.map(([, p]) => p.high)), low: Math.min(...ab.map(([, p]) => p.low)) } : null,
    singles: ks.filter((k, i) => cnt[i] === 1),
  };
}

async function turnOn(page: Page) {
  await button(page).click();
  await show(page).check();
  await expect.poll(async () => (await chartTpo(page))?.sessions?.length).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
}

test.describe("market profile on a swinging market", () => {
  let mock: Mock;
  test.beforeEach(async ({ page, context }) => {
    mock = await installMockBinance(context, { history: "swing" });
    await openTerminal(page);
  });

  test("it is off by default", async ({ page }) => {
    await expect(button(page)).toHaveAttribute("aria-pressed", "false");
    expect(await chartTpo(page)).toBeNull();
  });

  test("turning it on builds a profile of the day's 30-minute periods on a readable ladder", async ({ page }) => {
    await turnOn(page);
    const t = (await chartTpo(page))!;
    expect(t.available).toBe(true);
    expect(t.periodMs).toBe(30 * MIN);
    expect(t.rowPx!).toBeGreaterThanOrEqual(9.99);
    const m = t.step! / Math.pow(10, Math.floor(Math.log10(t.step!)));
    expect([1, 2, 2.5, 5]).toContain(Math.round(m * 1000) / 1000);
    expect(t.sessions!.length).toBeGreaterThanOrEqual(1);
    await expect(button(page)).toHaveAttribute("aria-pressed", "true");
  });

  test("every row's letters match an independent calculation", async ({ page }) => {
    await turnOn(page);
    const t = (await chartTpo(page))!;
    const loaded = (await chartState(page)).loaded;
    const want = expectedSessions(mock, loaded, t.step!, t.periodMs!);
    for (const s of t.sessions!) {
      const w = want.get(s.start)!;
      expect(w, `session ${new Date(s.start).toISOString()}`).toBeTruthy();
      expect(s.rows.map((r) => r.k)).toEqual([...w.rows.keys()]);
      s.rows.forEach((r) => expect(r.letters, `row ${r.k}`).toBe(w.rows.get(r.k)!.map((i) => LETTERS[i]).join("")));
      expect(s.total).toBe(w.total);
      expect(s.periods.map((p) => p.index)).toEqual([...w.periods.keys()].sort((a, b) => a - b));
      s.periods.forEach((p) => {
        expect(p.letter).toBe(LETTERS[p.index]);
        expect(p.low).toBeCloseTo(w.periods.get(p.index)!.low, 6);
        expect(p.high).toBeCloseTo(w.periods.get(p.index)!.high, 6);
      });
    }
  });

  test("point of control, value area, initial balance and single prints", async ({ page }) => {
    await turnOn(page);
    const t = (await chartTpo(page))!;
    const loaded = (await chartState(page)).loaded;
    const want = expectedSessions(mock, loaded, t.step!, t.periodMs!);
    for (const s of t.sessions!) {
      const w = want.get(s.start)!;
      const e = expectedStats(w, t.step!, 70);
      const st = s.stats!;
      expect(st.pocK).toBe(e.pocK);
      expect(st.pocCount).toBe(e.pocCount);
      expect(st.pocPrice).toBeCloseTo((e.pocK + 0.5) * t.step!, 6);
      expect(st.vahRow).toBe(e.vahRow);
      expect(st.valRow).toBe(e.valRow);
      expect(st.vah).toBeCloseTo(e.vah, 6);
      expect(st.val).toBeCloseTo(e.val, 6);
      expect(st.vaCount).toBe(e.vaCount);
      expect(st.vaCount).toBeGreaterThanOrEqual(0.7 * s.total - 1e-6);
      expect(st.singles).toEqual(e.singles);
      if (e.ib) {
        expect(st.ib!.high).toBeCloseTo(e.ib.high, 6);
        expect(st.ib!.low).toBeCloseTo(e.ib.low, 6);
      } else expect(st.ib).toBeNull();
      expect(st.pocCount).toBe(Math.max(...s.rows.map((r) => r.letters.length)));
    }
  });

  test("a session that began before the loaded candles is marked partial and starts at a later letter", async ({ page }) => {
    await turnOn(page);
    const loaded = (await chartState(page)).loaded;
    const firstT = mock.curMinute - (loaded - 1) * MIN;
    const t = (await chartTpo(page))!;
    const first = t.sessions!.reduce((a, b) => (a.start < b.start ? a : b));
    expect(first.partial).toBe(first.start < firstT);
    t.sessions!.filter((s) => s !== first).forEach((s) => expect(s.partial).toBe(false));
    if (first.start < firstT - 30 * MIN) {
      expect(first.periods[0].letter).not.toBe("A"); // the early periods were never loaded
      expect(first.stats!.ib).toBeNull();
    }
  });

  test("60-minute periods halve the letters", async ({ page }) => {
    await turnOn(page);
    await button(page).click();
    await periodSelect(page).selectOption("60");
    await expect.poll(async () => (await chartTpo(page))?.periodMs).toBe(60 * MIN);
    await page.keyboard.press("Escape");
    const t = (await chartTpo(page))!;
    const loaded = (await chartState(page)).loaded;
    const want = expectedSessions(mock, loaded, t.step!, t.periodMs!);
    for (const s of t.sessions!) {
      const w = want.get(s.start)!;
      s.rows.forEach((r) => expect(r.letters).toBe(w.rows.get(r.k)!.map((i) => LETTERS[i]).join("")));
      expect(s.periods.every((p) => (p.index + 1) * 60 * MIN <= DAY + 1)).toBe(true);
    }
  });

  test("the value-area percentage is a setting; bad input is ignored", async ({ page }) => {
    await turnOn(page);
    await button(page).click();
    await vaInput(page).fill("90");
    await expect.poll(async () => {
      const s = (await chartTpo(page))?.sessions?.at(-1);
      return s ? s.stats!.vaCount / s.total : 0;
    }).toBeGreaterThanOrEqual(0.9);
    const before = (await chartTpo(page))!.sessions!.at(-1)!.stats!.vaCount;
    for (const bad of ["49", "96", "x", "", "70.5"]) {
      await vaInput(page).fill(bad);
      await expect(vaInput(page)).toHaveAttribute("aria-invalid", "true");
      expect((await chartTpo(page))!.sessions!.at(-1)!.stats!.vaCount).toBe(before);
    }
    await vaInput(page).blur();
    await expect(vaInput(page)).toHaveValue("90");
  });

  test("higher timeframes use longer letters, and a daily chart cannot show a day profile", async ({ page }) => {
    await turnOn(page);
    await clickTimeframe(page, "1h");
    await expect.poll(async () => (await chartTpo(page))?.periodMs).toBe(60 * MIN);
    expect((await chartTpo(page))!.sessions!.length).toBeGreaterThan(0);
    await clickTimeframe(page, "4h");
    await expect.poll(async () => (await chartTpo(page))?.periodMs).toBe(4 * 60 * MIN);
    await clickTimeframe(page, "5m");
    await expect.poll(async () => (await chartTpo(page))?.periodMs).toBe(30 * MIN);
    await clickTimeframe(page, "1D");
    await expect.poll(async () => (await chartTpo(page))?.available).toBe(false);
    expect((await chartTpo(page))!.reason).toBe("timeframe");
  });

  test("hovering picks the session under the cursor", async ({ page }) => {
    await turnOn(page);
    const box = (await chartCanvas(page).boundingBox())!;
    await page.mouse.move(box.x + 500, box.y + 200);
    await expect.poll(async () => (await chartTpo(page))?.picked).not.toBeNull();
    const t = (await chartTpo(page))!;
    const starts = t.sessions!.map((s) => s.start);
    expect(starts).toContain(t.picked);
  });

  test("the settings are remembered across a reload", async ({ page }) => {
    await turnOn(page);
    await button(page).click();
    await periodSelect(page).selectOption("60");
    await vaInput(page).fill("80");
    await expect.poll(async () => (await chartTpo(page))?.periodMs).toBe(60 * MIN);
    await reloadTerminal(page);
    await expect.poll(async () => (await chartTpo(page))?.periodMs).toBe(60 * MIN);
    await button(page).click();
    await expect(vaInput(page)).toHaveValue("80");
    await expect(periodSelect(page)).toHaveValue("60");
    await show(page).uncheck();
    await expect.poll(() => chartTpo(page)).toBeNull();
    await reloadTerminal(page);
    expect(await chartTpo(page)).toBeNull();
  });

  test("it works next to the other price-pane overlays", async ({ page }) => {
    await turnOn(page);
    await page.getByRole("button", { name: "Volume profile", exact: true }).click();
    await page.getByRole("checkbox", { name: "Show volume profile" }).check();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Liquidation heatmap" }).click();
    await page.getByRole("button", { name: "Stochastic RSI", exact: true }).click();
    await page.getByRole("checkbox", { name: "Show Stochastic RSI" }).check();
    await page.keyboard.press("Escape");
    const t = (await chartTpo(page))!;
    expect(t.available).toBe(true);
    expect(t.sessions!.length).toBeGreaterThan(0);
  });

  test("the indicator popovers are exclusive and close with Escape or an outside click", async ({ page }) => {
    const names = ["Moving averages", "Bollinger Bands", "Market profile TPO", "Volume profile", "Stochastic RSI", "Fibonacci retracement"];
    for (let i = 0; i < names.length; i++) {
      await page.getByRole("button", { name: names[i], exact: true }).click();
      for (let j = 0; j < names.length; j++) await expect(page.getByRole("dialog", { name: names[j], exact: true })).toHaveCount(i === j ? 1 : 0);
    }
    await page.keyboard.press("Escape");
    await expect(popover(page)).toHaveCount(0);
    await button(page).click();
    await page.mouse.click(40, 400);
    await expect(popover(page)).toHaveCount(0);
  });
});
