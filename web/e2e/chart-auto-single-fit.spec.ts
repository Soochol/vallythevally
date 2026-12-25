import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import { RIGHT_OFFSET } from "../src/chart/initialRange";
import { SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import { kstDay } from "../src/lib/kst";
import { installChartProbe } from "./chart-probe";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, fixedWait, test, withFirstChart, type Scenario } from "./harness";

const FIRST_DAY = Date.parse("2026-11-02T00:00:00+09:00") / 1000;
const DAYS = 14;
const MIN_HISTORY_BARS = 1500;
const MIN_BAR_PX = 3;
const FIRST_PAGE_MAX = 900;
const FIXED_FIRST_PAGE = 500;
const OLDER_REQUEST_WAIT_MS = 500;
const SESSIONS = { krx: { openMinute: 9 * 60, perDay: 390 }, combined: { openMinute: 8 * 60, perDay: 720 } } as const;
const STEP_MINUTES = { "1m": 1, "3m": 3, "5m": 5, "10m": 10, "60m": 60 } as const;

type Session = keyof typeof SESSIONS;
type MinutePeriod = keyof typeof STEP_MINUTES;

function minuteHistory(period: MinutePeriod, session: Session, days?: number, lastDayBars = Infinity): Bar[] {
  const step = STEP_MINUTES[period];
  const { openMinute, perDay } = SESSIONS[session];
  days ??= Math.max(DAYS, Math.ceil(MIN_HISTORY_BARS / Math.ceil(perDay / step)));
  const bars: Bar[] = [];
  for (let day = 0; day < days; day++) {
    const base = FIRST_DAY + day * 86_400;
    const dayBars = day === days - 1 ? lastDayBars : Infinity;
    for (let minute = 0; minute < perDay && (minute / step) < dayBars; minute += step) {
      const i = bars.length;
      bars.push({ t: base + (openMinute + minute) * 60, o: 5000 + (i % 50), h: 5060, l: 4950, c: 5000 + ((i * 7) % 50), v: 1000 });
    }
  }
  return bars;
}

function serve(scenario: Scenario, all: Bar[], period: string, gates: { first: Promise<void>; older: Promise<void> }) {
  const limits = { first: null as number | null, older: [] as number[] };
  scenario.on((url) => url.pathname === "/api/bars", async (request) => {
    const url = new URL(request.url());
    const limit = Number(url.searchParams.get("limit") ?? FIXED_FIRST_PAGE);
    const before = url.searchParams.get("before");
    if (before === null) {
      limits.first = limit;
      await gates.first;
    } else {
      limits.older.push(limit);
      await gates.older;
    }
    const end = before === null ? all.length : all.findIndex((b) => b.t >= Number(before));
    const start = Math.max(0, end - limit);
    const bars = all.slice(start, end);
    const body: BarsPage = { symbol: url.searchParams.get("symbol")!, venue: null, period: period as never, bars, current: null, nextBefore: start > 0 ? bars[0]!.t : null, seq: null };
    return { body };
  });
  return limits;
}

async function startRecording(page: Page) {
  await expect.poll(() => page.evaluate(() => Boolean(window.chartProbe))).toBe(true);
  await page.evaluate(() => {
    const scale = window.chartProbe.chart.timeScale();
    const rec = { fits: 0, keys: [] as string[] };
    (window as unknown as { fitRecord: typeof rec }).fitRecord = rec;
    const set = scale.setVisibleLogicalRange.bind(scale);
    scale.setVisibleLogicalRange = (range) => {
      rec.fits++;
      set(range);
    };
    let frame = 0;
    let armedAt = -1;
    const tick = () => {
      frame++;
      if (rec.fits > 0 && armedAt < 0) armedAt = frame + 2;
      const range = scale.getVisibleLogicalRange();
      if (armedAt >= 0 && frame >= armedAt && range) {
        const count = Number(document.querySelector("[data-bar-count]")?.getAttribute("data-bar-count") ?? 0);
        const first = window.chartProbe.main.dataByIndex(Math.ceil(range.from));
        const key = JSON.stringify([first ? Number(first.time) : "blank", scale.options().barSpacing.toFixed(3), (range.to - (count - 1)).toFixed(2)]);
        if (rec.keys.at(-1) !== key) rec.keys.push(key);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

const recorded = (page: Page) => page.evaluate(() => (window as unknown as { fitRecord: { fits: number; keys: string[] } }).fitRecord);

const painted = (page: Page) => page.evaluate(() => {
  const scale = window.chartProbe.chart.timeScale();
  const range = scale.getVisibleLogicalRange()!;
  const first = Math.ceil(range.from);
  const timeAt = (index: number) => {
    const bar = window.chartProbe.main.dataByIndex(index);
    return bar ? Number(bar.time) - 32400 : null;
  };
  const count = Number(document.querySelector("[data-bar-count]")!.getAttribute("data-bar-count"));
  return { firstTime: timeAt(first), beforeFirstTime: timeAt(first - 1), shown: count - Math.max(first, 0), spacing: scale.options().barSpacing, plotWidth: scale.width(), count };
});

const barsFittingChart = async (page: Page) => Math.min(FIRST_PAGE_MAX, Math.floor(await chartOf(cell(page)).evaluate((chart) => chart.clientWidth) / MIN_BAR_PX));

async function settled(page: Page) {
  await page.evaluate(async () => {
    let previous = "";
    let equal = 0;
    for (let i = 0; i < 120 && equal < 4; i++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const scale = window.chartProbe.chart.timeScale();
      const key = JSON.stringify([scale.getVisibleLogicalRange(), scale.options().barSpacing, document.querySelector("[data-bar-count]")?.getAttribute("data-bar-count")]);
      equal = key === previous ? equal + 1 : 0;
      previous = key;
    }
  });
}

function expectedFirstTime(all: readonly Bar[], plotWidth: number): number {
  const shown = Math.min(FIRST_PAGE_MAX, Math.floor(plotWidth / MIN_BAR_PX)) - RIGHT_OFFSET;
  const skipped = all.length - shown;
  for (let i = skipped; i < all.length; i++) {
    if (i > 0 && kstDay(all[i]!.t) !== kstDay(all[i - 1]!.t)) return (all.length - i) * 2 >= shown ? all[i]!.t : all[skipped]!.t;
  }
  return all[skipped]!.t;
}

async function open(page: Page, scenario: Scenario, period: MinutePeriod, visibleBars: number | null, session: Session, viewport: { width: number; height: number }, history?: Bar[]) {
  await page.setViewportSize(viewport);
  await page.addInitScript(installChartProbe);
  const all = history ?? minuteHistory(period, session);
  let releaseFirst!: () => void;
  let releaseOlder!: () => void;
  const limits = serve(scenario, all, period, {
    first: new Promise<void>((resolve) => { releaseFirst = resolve; }),
    older: new Promise<void>((resolve) => { releaseOlder = resolve; }),
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period, chartSettings: { ...SAVED_CHART_BASE_SETTINGS, indicators: [], panels: [], visibleBars } }) });
  await page.goto("/chart");
  await startRecording(page);
  releaseFirst();
  await expect.poll(() => limits.first).not.toBeNull();
  await expect.poll(async () => (await page.evaluate(() => document.querySelector("[data-bar-count]")?.getAttribute("data-bar-count"))) !== null).toBe(true);
  await settled(page);
  return { all, limits, releaseOlder };
}

for (const session of ["krx", "combined"] as const) {
  for (const period of ["1m", "3m", "5m", "10m", "60m"] as const) {
    test(`automatic ${period} (${session}) fits once from the first page and never moves when older bars arrive`, async ({ page, scenario }) => {
      const { all, limits, releaseOlder } = await open(page, scenario, period, null, session, { width: 1280, height: 800 });
      expect(limits.first).toBe(await barsFittingChart(page));
      const before = await painted(page);
      expect(before.count).toBe(limits.first);
      expect(before.count).toBeGreaterThanOrEqual(Math.floor(before.plotWidth / MIN_BAR_PX));
      expect(before.spacing).toBeGreaterThanOrEqual(MIN_BAR_PX - 0.001);
      expect(before.firstTime).toBe(expectedFirstTime(all, before.plotWidth));
      expect((await recorded(page)).fits).toBe(1);

      await fixedWait(page, OLDER_REQUEST_WAIT_MS, "응답을 붙잡아 둔 과거 봉 요청이 첫 맞춤 뒤에 나가는지 보려면 요청이 없다는 사실에는 기다릴 이벤트가 없다");
      releaseOlder();
      if (limits.older.length > 0) await expect.poll(async () => (await painted(page)).count).toBeGreaterThan(before.count);
      await settled(page);
      const after = await painted(page);
      expect(after.firstTime).toBe(before.firstTime);
      expect(after.spacing).toBeCloseTo(before.spacing, 6);
      const record = await recorded(page);
      expect(record.keys).toHaveLength(1);
    });
  }
}

for (const session of ["krx", "combined"] as const) {
  test(`automatic 1m (${session}) asks for older bars after the first fit and keeps the view still when they arrive`, async ({ page, scenario }) => {
    const { limits, releaseOlder } = await open(page, scenario, "1m", null, session, { width: 1280, height: 800 });
    await expect.poll(() => limits.older.length).toBeGreaterThan(0);
    const before = await painted(page);
    releaseOlder();
    await expect.poll(async () => (await painted(page)).count).toBeGreaterThan(before.count);
    await settled(page);
    const after = await painted(page);
    expect([after.firstTime, after.spacing.toFixed(6)]).toEqual([before.firstTime, before.spacing.toFixed(6)]);
    expect((await recorded(page)).keys).toHaveLength(1);
  });
}

for (const session of ["krx", "combined"] as const) {
  test(`a chosen 120 bars (${session}) asks the usual page and fits once`, async ({ page, scenario }) => {
    const { limits } = await open(page, scenario, "1m", 120, session, { width: 1280, height: 800 });
    expect(limits.first).toBe(FIXED_FIRST_PAGE);
    const view = await painted(page);
    expect(view.shown).toBeLessThanOrEqual(121);
    expect((await recorded(page)).fits).toBe(1);
    expect((await recorded(page)).keys).toHaveLength(1);
  });
}

const FRESH_OPEN_BARS = 5;

for (const session of ["krx", "combined"] as const) {
  test(`automatic 1m (${session}) right after the open shows the full count from the day before instead of the few new bars`, async ({ page, scenario }) => {
    const history = minuteHistory("1m", session, 3, FRESH_OPEN_BARS);
    const { limits } = await open(page, scenario, "1m", null, session, { width: 900, height: 700 }, history);
    const view = await painted(page);
    expect(limits.first).toBe(await barsFittingChart(page));
    expect(view.shown).toBeGreaterThanOrEqual(Math.floor(view.plotWidth / MIN_BAR_PX) - RIGHT_OFFSET);
    expect(view.firstTime).toBe(expectedFirstTime(history, view.plotWidth));
    expect(view.firstTime).toBeLessThan(history.at(-FRESH_OPEN_BARS)!.t);
    expect(view.spacing).toBeGreaterThanOrEqual(MIN_BAR_PX - 0.001);
    expect((await recorded(page)).fits).toBe(1);
  });
}

test("a narrow window asks for fewer bars so each stays three pixels wide", async ({ page, scenario }) => {
  const { limits } = await open(page, scenario, "5m", null, "combined", { width: 900, height: 700 });
  expect(limits.first).toBe(await barsFittingChart(page));
  expect(limits.first).toBeLessThan(Math.floor(1280 / MIN_BAR_PX));
  expect((await painted(page)).spacing).toBeGreaterThanOrEqual(MIN_BAR_PX - 0.001);
  expect((await recorded(page)).fits).toBe(1);
});

test("a history shorter than the width is fitted once and stays put", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(installChartProbe);
  const all = minuteHistory("10m", "krx", 1);
  let releaseFirst!: () => void;
  serve(scenario, all, "10m", { first: new Promise<void>((resolve) => { releaseFirst = resolve; }), older: Promise.resolve() });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "10m", chartSettings: { ...SAVED_CHART_BASE_SETTINGS, indicators: [], panels: [], visibleBars: null } }) });
  await page.goto("/chart");
  await startRecording(page);
  releaseFirst();
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", String(all.length));
  await settled(page);
  expect((await recorded(page)).fits).toBe(1);
  expect((await recorded(page)).keys).toHaveLength(1);
});
