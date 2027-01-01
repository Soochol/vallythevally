import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { IndexIntradayView } from "../src/api/generated/IndexIntradayView";
import type { IndexSeries } from "../src/api/generated/IndexSeries";
import type { LinkColor } from "../src/api/generated/LinkColor";
import type { Quote } from "../src/api/generated/Quote";
import { canvasWidthAt } from "./canvas-width";
import { cell, DEFAULT_LAYOUT_ID, expect, withFirstChart, pollSaved, shellAlert, test, type Scenario } from "./harness";
import { addWindow } from "./workspace-overview";

test.use({ clockStart: "20261109103000" });

const kstSec = (iso: string): number => Math.floor(Date.parse(`${iso}+09:00`) / 1000);

interface SeriesFixture {
  readonly base: number;
  readonly pcts: readonly number[];
}

const ALL_SERIES: IndexSeries[] = ["kospi", "kosdaq", "kospi200"];

const DEFAULT_FIXTURES: Readonly<Record<"IDX:001" | "IDX:101" | "IDX:201", SeriesFixture>> = {
  "IDX:001": { base: 2650, pcts: [0.0, 0.2, 0.42] },
  "IDX:101": { base: 730, pcts: [0.0, 0.18, 0.41] },
  "IDX:201": { base: 352, pcts: [0.0, 0.21, 0.43] },
};

function makeBars(dayIso: string, base: number, pcts: readonly number[]): Bar[] {
  return pcts.map((pct, index) => {
    const minute = 9 * 60 + index * 30;
    const hh = String(Math.floor(minute / 60)).padStart(2, "0");
    const mm = String(minute % 60).padStart(2, "0");
    const c = Number((base * (1 + pct / 100)).toFixed(2));
    return { t: kstSec(`${dayIso}T${hh}:${mm}:00`), o: c, h: c, l: c, c, v: 1000 };
  });
}

function makeDailyBars(priorDayIso: string, base: number): Bar[] {
  return [{ t: kstSec(`${priorDayIso}T00:00:00`), o: base, h: base, l: base, c: base, v: 50000 }];
}

function registerIndexBars(
  scenario: Scenario,
  options: {
    readonly dayIso?: string;
    readonly priorDayIso?: string;
    readonly fixtures?: Readonly<Record<"IDX:001" | "IDX:101" | "IDX:201", SeriesFixture>>;
  } = {},
) {
  const dayIso = options.dayIso ?? "2026-11-09";
  const priorDayIso = options.priorDayIso ?? "2026-11-06";
  const fixtures = options.fixtures ?? DEFAULT_FIXTURES;

  scenario.on(
    (url) => url.pathname === "/api/bars" && (url.searchParams.get("symbol") ?? "") in fixtures,
    (request) => {
      const url = new URL(request.url());
      const symbol = url.searchParams.get("symbol") as keyof typeof fixtures;
      const period = url.searchParams.get("period") === "1m" ? "1m" : "D";
      const spec = fixtures[symbol];
      const pageBody: BarsPage = {
        symbol,
        venue: null,
        period,
        bars: period === "1m" ? makeBars(dayIso, spec.base, spec.pcts) : makeDailyBars(priorDayIso, spec.base),
        current: null,
        nextBefore: null,
        seq: null,
      };
      return { body: pageBody };
    },
  );
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    () => ({ body: [] }),
  );
}

async function openIndexIntradayWindow(page: Page) {
  await addWindow(page, /^지수 당일/);
  const win = page.locator("[data-index-intraday-window]").first();
  await expect(win).toBeVisible();
  return win;
}

const win = (page: Page) => page.locator("[data-index-intraday-window]").first();
const label = (page: Page, series: IndexSeries) => win(page).locator(`[data-series-label="${series}"]`);

async function openSettings(page: Page) {
  await page.getByTestId("index-intraday-settings-button").first().click();
  const dialog = page.getByRole("dialog", { name: "지수 당일 설정" });
  await expect(dialog).toBeVisible();
  return dialog;
}

function savedIndexWindow(scenario: Scenario) {
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "index_intraday");
  return saved?.kind === "index_intraday" ? saved : undefined;
}

async function hoverLine(page: Page, ratio: number) {
  const plot = (await win(page).locator(".idx-plot-wrap").boundingBox())!;
  const line = (await win(page).locator('[data-series-line="kospi"]').boundingBox())!;
  await page.mouse.move(line.x + line.width * ratio, plot.y + plot.height * 0.5);
}

async function placeIndexWindowCanvas(
  page: Page,
  scenario: Scenario,
  windowWidthPx: number,
  saved: { readonly series?: IndexSeries[]; readonly view?: IndexIntradayView; readonly link?: LinkColor } = {},
  chartSymbol?: string,
) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, placementMode: "canvas", revision: ui.revision + 1 });
  const link = saved.link ?? null;
  const windows = [...withFirstChart(layout, { link, ...(chartSymbol === undefined ? {} : { symbol: chartSymbol }) }), { id: "index_intraday", kind: "index_intraday", series: ALL_SERIES, ...saved, link } as const];
  const rects = Object.fromEntries(
    windows.map((w, index) =>
      w.id === "index_intraday"
        ? [w.id, { x: 0.02, y: 0.02, w: windowWidthPx / canvasWidthAt(1440), h: 0.35 }]
        : [w.id, { x: 0.02 + index * 0.1, y: 0.6, w: 0.09, h: 0.38 }],
    ),
  );
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: { v: 1, dock: null, canvas: { rects, order: windows.map((w) => w.id) } },
    revision: layout.revision + 1,
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
}

test("새 창은 코스피와 코스닥의 선과 범례를 하나씩 보이고 칩·읽기 줄·멈추기·선물이 없다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await page.goto("/chart");
  await openIndexIntradayWindow(page);

  await expect(win(page).locator("[data-series-line]")).toHaveCount(2);
  await expect(win(page).locator("[data-series-label]")).toHaveCount(2);
  for (const line of await win(page).locator("[data-series-line]").all()) await expect(line).toHaveAttribute("stroke-width", "2");
  await expect(label(page, "kospi")).toContainText("코스피");
  await expect(label(page, "kospi")).toContainText("+0.42%");
  await expect(win(page).getByText("+0.42%")).toHaveCount(1);
  await expect(win(page).getByRole("button")).toHaveCount(2);
  await expect(page.getByTestId("index-intraday-settings-button")).toHaveCount(1);
  await expect(win(page)).not.toContainText("선물");
  await expect(win(page).locator("svg pattern")).toHaveCount(0);
});

function draftChartSymbol(page: Page) {
  return page.evaluate((layoutId) => {
    const raw = localStorage.getItem(`vv.layout.draft.${layoutId}`);
    if (!raw) return null;
    const draft = JSON.parse(raw) as { body?: string; dirty?: boolean };
    if (!draft.body) return null;
    const parsed = JSON.parse(draft.body) as { windows?: { kind?: string; symbol?: string }[] };
    return {
      symbol: parsed.windows?.find((w) => w.kind === "chart")?.symbol ?? null,
      dirty: draft.dirty ?? null,
    };
  }, DEFAULT_LAYOUT_ID);
}

test("이름표를 누르거나 Enter를 누르면 연동된 차트가 그 지수로 바뀌고 켜 둔 지수는 그대로다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await placeIndexWindowCanvas(page, scenario, 437, { link: "a" });

  await label(page, "kosdaq").click();
  await expect.poll(() => draftChartSymbol(page)).toEqual({ symbol: "IDX:101", dirty: false });
  await label(page, "kospi200").focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => draftChartSymbol(page)).toEqual({ symbol: "IDX:201", dirty: false });
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect(win(page).locator("[data-series-line]")).toHaveCount(3);
  expect(savedIndexWindow(scenario)?.series).toEqual(ALL_SERIES);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => draftChartSymbol(page)).toEqual({ symbol: "IDX:201", dirty: false });
});

test("설정에서 코스닥을 끄면 선과 이름표가 사라지고 새로고침 뒤에도 꺼져 있다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await page.goto("/chart");
  await openIndexIntradayWindow(page);
  const dialog = await openSettings(page);

  await expect(dialog.getByRole("switch")).toHaveCount(3);
  await dialog.getByRole("switch", { name: "코스닥" }).click();
  await expect(label(page, "kosdaq")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+s");
  await pollSaved(() => savedIndexWindow(scenario)?.series).toEqual(["kospi"]);

  await page.reload();
  await expect(win(page).locator("[data-series-line]")).toHaveCount(1);
  await expect(win(page).locator('[data-series-line="kosdaq"]')).toHaveCount(0);
});

test("포인터를 올리면 이름표가 그 시각 값으로 바뀌고 나가면 마지막 값으로 돌아온다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await placeIndexWindowCanvas(page, scenario, 437);
  await expect(label(page, "kospi")).toHaveAttribute("data-value", "+0.42%");

  await hoverLine(page, 0.75);
  await expect(label(page, "kospi")).toHaveAttribute("data-value", "+0.20%");
  await expect(label(page, "kosdaq")).toHaveAttribute("data-value", "+0.18%");
  await expect(win(page).locator("[data-hover-time-badge]")).toHaveAttribute("data-hover-time-badge", /^09:4\d$/);

  await page.mouse.move(1300, 850);
  await expect(label(page, "kospi")).toHaveAttribute("data-value", "+0.42%");
  await expect(win(page).locator("[data-hover-time-badge]")).toHaveCount(0);
});

test("실시간 IDX:001 시세가 들어오면 코스피 이름표가 바뀌고 연결이 끊겨도 창은 마지막 값을 지킨다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await page.goto("/chart");
  await openIndexIntradayWindow(page);
  await expect(label(page, "kospi")).toHaveAttribute("data-value", "+0.42%");
  await pollSaved(() => scenario.live.messages.some((m) => m.type === "watch" && m.symbols.includes("IDX:001"))).toBe(true);

  const liveQuote: Quote = {
    symbol: "IDX:001",
    price: 2681.8,
    change: 31.8,
    changeRate: 1.2,
    volume: 500000,
    t: kstSec("2026-11-09T10:05:00"),
    source: "realtime",
    venue: null,
  };
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [liveQuote] });
  await expect(label(page, "kospi")).toHaveAttribute("data-value", "+1.20%");

  scenario.live.status({ realtime: "reconnecting", since: Math.floor(scenario.now / 1000), backfilling: false });
  await expect(shellAlert(page)).toBeVisible();
  await expect(label(page, "kospi")).toHaveAttribute("data-value", "+1.20%");
  await expect(win(page)).not.toContainText("끊겼습니다");
});

test("한 지수만 받지 못하면 그 이름표에서 다시 받는다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  let broken = true;
  await page.route(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "IDX:101",
    (route) =>
      broken
        ? route.fulfill({ status: 503, json: { error: { code: "internal", message: "시험용 실패", reason: null, retryAt: null, manualActionRequired: false } } })
        : route.fallback(),
  );
  await page.goto("/chart");
  await openIndexIntradayWindow(page);
  await expect(label(page, "kosdaq")).toContainText("다시 받기");
  await expect(win(page).locator("[data-series-line]")).toHaveCount(1);

  broken = false;
  await label(page, "kosdaq").click();
  await expect(label(page, "kosdaq")).toHaveAttribute("data-value", "+0.41%");
  await expect(win(page).locator("[data-series-line]")).toHaveCount(2);
});

test("오늘 분봉이 비고 어제 분봉만 있으면 가장 좁은 창에서도 직전 거래일을 보인다", async ({ page, scenario }) => {
  registerIndexBars(scenario, { dayIso: "2026-11-06", priorDayIso: "2026-11-05" });
  await placeIndexWindowCanvas(page, scenario, 300);
  await expect(win(page).locator("[data-series-line]")).toHaveCount(3);
  await expect(win(page).getByText("직전 거래일 11-06")).toBeVisible();
});

test("확장·타이트·2×2가 저장된 창도 정규 겹쳐 보기로 열리고 지수 선택과 선 모양을 지킨다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await placeIndexWindowCanvas(page, scenario, 437, {
    series: ["kospi", "kospi200", "kospi200Futures"],
    view: { span: "extended", scale: "tight", arrangement: "grid", styles: { kospi: { color: "ind-7", width: 4 } } },
  });
  await expect(win(page).locator("svg.idx-svg")).toHaveCount(1);
  await expect(win(page).locator("[data-series-line]")).toHaveCount(2);
  await expect(win(page).locator("[data-time-tick]").first()).toHaveAttribute("data-time-tick", "09:00");
  await expect(win(page).locator("[data-time-tick]").last()).toHaveAttribute("data-time-tick", "15:30");
  const kospi = win(page).locator('[data-series-line="kospi"]');
  await expect(kospi).toHaveAttribute("data-series-color", "ind-7");
  await expect(kospi).toHaveAttribute("data-series-width", "4");
});

test("시리즈 선 색과 굵기를 바꾸면 SVG에 즉시 반영되고 새로고침 뒤에도 유지된다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await page.goto("/chart");
  await openIndexIntradayWindow(page);
  const kospiLine = win(page).locator('[data-series-line="kospi"]');
  await expect(kospiLine).toHaveAttribute("data-series-color", "ind-1");
  await expect(kospiLine).toHaveAttribute("data-series-width", "2");

  const dialog = await openSettings(page);

  await dialog.getByRole("button", { name: "코스피 색·굵기" }).click();
  const stylePanel = page.getByRole("dialog", { name: "코스피 색·굵기" });
  await expect(stylePanel).toBeVisible();

  await stylePanel.getByRole("group", { name: "코스피 굵기" }).getByRole("button", { name: "4px" }).click();
  await expect(stylePanel.getByRole("button", { name: "처음 색", exact: true })).toHaveAttribute("aria-pressed", "true");
  const colors = stylePanel.getByRole("group", { name: "코스피 색", exact: true });
  await expect(colors.getByRole("button")).toHaveCount(40);
  await colors.getByRole("button", { name: /^주황 / }).click();

  await expect(kospiLine).toHaveAttribute("data-series-color", "pal-orange-base");
  await expect(kospiLine).toHaveAttribute("data-series-width", "4");
  await expect(kospiLine).toHaveAttribute("stroke-width", "4");

  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("Control+s");
  await pollSaved(() => savedIndexWindow(scenario)?.view?.styles?.kospi).toEqual({ color: "pal-orange-base", width: 4 });

  const nextDialog = await openSettings(page);
  await nextDialog.getByRole("button", { name: "코스닥 색·굵기" }).click();
  const kosdaqPanel = page.getByRole("dialog", { name: "코스닥 색·굵기" });
  await kosdaqPanel.getByRole("group", { name: "코스닥 색", exact: true }).getByRole("button").nth(20).click();
  await expect(win(page).locator('[data-series-line="kosdaq"]')).toHaveAttribute("data-series-color", "pal-red-soft");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(nextDialog).toHaveCount(0);
  await page.keyboard.press("Control+s");
  await pollSaved(() => savedIndexWindow(scenario)?.view?.styles?.kosdaq?.color).toBe("pal-red-soft");

  await page.reload();
  const reloadedLine = page.locator('[data-index-intraday-window]').first().locator('[data-series-line="kospi"]');
  await expect(reloadedLine).toHaveAttribute("data-series-color", "pal-orange-base");
  await expect(reloadedLine).toHaveAttribute("data-series-width", "4");
  await expect(reloadedLine).toHaveAttribute("stroke-width", "4");
  await expect(win(page).locator('[data-series-line="kosdaq"]')).toHaveAttribute("data-series-color", "pal-red-soft");
});

const WEEK = ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09"] as const;
const STOCK = "005930";

function registerStockAndWeek(scenario: Scenario) {
  const closes: Readonly<Record<string, { readonly base: number; readonly step: number }>> = {
    "IDX:001": { base: 2500, step: 25 },
    "IDX:101": { base: 700, step: -7 },
    [STOCK]: { base: 50_000, step: 1_000 },
  };
  scenario.on(
    (url) => url.pathname === "/api/bars" && (url.searchParams.get("symbol") ?? "") in closes,
    (request) => {
      const query = new URL(request.url()).searchParams;
      const symbol = query.get("symbol")!;
      const period = (query.get("period") ?? "D") as BarsPage["period"];
      const { base, step } = closes[symbol]!;
      const at = (iso: string, close: number): Bar => ({ t: kstSec(iso), o: close, h: close, l: close, c: close, v: 1000 });
      const daily = ["2026-11-02", ...WEEK.slice(0, -1)].map((day, index) => at(`${day}T00:00:00`, base + step * index));
      const minutes = (period === "1m" ? WEEK.slice(-1) : WEEK).flatMap((day) => {
        const close = base + step * (WEEK.indexOf(day) + 1);
        return [at(`${day}T09:00:00`, close), at(`${day}T10:00:00`, close)];
      });
      const body: BarsPage = { symbol, venue: symbol === STOCK ? "krx" : null, period, bars: period === "D" ? daily : minutes, current: null, nextBefore: null, seq: null };
      return { body };
    },
  );
  scenario.on((url) => url.pathname === "/api/quotes", () => ({ body: [] }));
}

const headChoice = (page: Page, name: string) => page.locator('section[data-canvas-window="index_intraday"]').getByRole("button", { name, exact: true });

test("종목을 켜면 연동된 차트의 종목이 겹치고 새로고침 뒤에도 켜져 있다", async ({ page, scenario }) => {
  registerStockAndWeek(scenario);
  await placeIndexWindowCanvas(page, scenario, 437, { link: "a", series: ["kospi", "kosdaq"] }, STOCK);
  const stockLabel = win(page).locator('[data-series-label="stock"]');
  await expect(win(page).locator("[data-series-line]")).toHaveCount(2);
  await expect(headChoice(page, "종목")).toHaveAttribute("aria-pressed", "false");

  await headChoice(page, "종목").click();
  await expect(win(page).locator('[data-series-line="stock"]')).toHaveCount(1);
  await expect(stockLabel).toContainText("삼성전자");
  await expect(stockLabel).toHaveAttribute("data-value", "+1.85%");
  await expect(stockLabel.locator(".idx-label-price")).toHaveText("55,000");
  await expect(stockLabel.locator(".idx-label-price")).toHaveAttribute("data-sign", "up");
  await expect(label(page, "kosdaq").locator(".idx-label-price")).toHaveAttribute("data-sign", "down");

  await page.keyboard.press("Control+s");
  await pollSaved(() => savedIndexWindow(scenario)?.view).toEqual({ stock: true });
  await page.reload();
  await expect(win(page).locator('[data-series-line="stock"]')).toHaveCount(1);
  await headChoice(page, "종목").click();
  await expect(win(page).locator("[data-series-line]")).toHaveCount(2);
});

test("5일을 고르면 다섯 거래일을 5거래일 전 종가에서 잇고 포인터를 올리면 날짜와 시각을 보인다", async ({ page, scenario }) => {
  registerStockAndWeek(scenario);
  await placeIndexWindowCanvas(page, scenario, 437, { series: ["kospi", "kosdaq"] });
  await expect(label(page, "kospi")).toHaveAttribute("data-value", "+0.96%");

  await headChoice(page, "5일").click();
  await expect(label(page, "kospi")).toHaveAttribute("data-value", "+5.00%");
  await expect(label(page, "kosdaq")).toHaveAttribute("data-value", "-5.00%");
  await expect(win(page).locator("[data-day-tick]")).toHaveText(["11-03", "11-04", "11-05", "11-06", "11-09"]);

  const line = (await win(page).locator('[data-series-line="kospi"]').boundingBox())!;
  const plot = (await win(page).locator(".idx-plot-wrap").boundingBox())!;
  await page.mouse.move(line.x + 3, plot.y + plot.height * 0.5);
  await expect(win(page).locator("[data-hover-time-badge]")).toHaveAttribute("data-hover-time-badge", /^11-03 09:\d\d$/);
  await expect(label(page, "kospi")).toHaveAttribute("data-value", "+1.00%");

  await headChoice(page, "오늘").click();
  await expect(win(page).locator("[data-day-tick]")).toHaveCount(0);
  await expect(label(page, "kospi")).toHaveAttribute("data-value", "+0.96%");
});

interface Box {
  readonly name: string;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function overlappingPairs(boxes: readonly Box[]): string[] {
  const pairs: string[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) pairs.push(`${a.name}~${b.name}`);
    }
  }
  return pairs;
}

const measureWindow = (page: Page) =>
  win(page).evaluate((root) => {
    const rect = (el: Element, name: string) => {
      const r = el.getBoundingClientRect();
      return { name, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    const body = root.getBoundingClientRect();
    const labels = [...root.querySelectorAll("[data-series-label]")];
    const texts = [...root.querySelectorAll("[data-time-tick], [data-time-fold], [data-hover-time-badge] text, [data-y-tick] text")];
    const boxes = [
      ...labels.map((el) => rect(el, el.getAttribute("data-series-label")!)),
      ...texts.map((el) => rect(el, el.textContent!)),
    ];
    const zero = root.querySelector('[data-y-tick="0%"] line')!.getBoundingClientRect();
    const svg = root.querySelector("svg.idx-svg")!.getBoundingClientRect();
    return {
      width: Math.round(body.width),
      boxes,
      clipped: labels.filter((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight).length,
      outside: boxes.filter((b) => b.left < body.left - 0.5 || b.right > body.right + 0.5 || b.top < body.top - 0.5 || b.bottom > body.bottom + 0.5).map((b) => b.name),
      yTicks: root.querySelectorAll("[data-y-tick]").length,
      zeroRatio: (zero.top - svg.top) / svg.height,
    };
  });

const WINDOW_WIDTHS = [
  { name: "좁은", px: 300, price: false },
  { name: "보통", px: 437, price: true },
  { name: "넓은", px: 728, price: true },
] as const;

const RISING: typeof DEFAULT_FIXTURES = {
  "IDX:001": { base: 2650, pcts: [0.4, 0.9, 1.2] },
  "IDX:101": { base: 730, pcts: [0.3, 0.7, 1.1] },
  "IDX:201": { base: 352, pcts: [0.5, 1.0, 1.3] },
};

for (const { name, px, price } of WINDOW_WIDTHS) {
  test(`${name} 창(본문 ${px}px)에서 이름표·축 글자가 잘리거나 겹치지 않고 모두 오른 날 0%선이 아래에 있다`, async ({ page, scenario }) => {
    registerIndexBars(scenario, { fixtures: RISING });
    await placeIndexWindowCanvas(page, scenario, px);
    await expect(win(page).locator("[data-series-line]")).toHaveCount(3);
    await expect(win(page).locator(".idx-label-price")).toHaveCount(price ? 3 : 0);

    for (const ratio of [null, 0.1, 0.5, 0.95]) {
      if (ratio !== null) {
        await hoverLine(page, ratio);
        await expect(win(page).locator("[data-hover-time-badge]")).toHaveCount(1);
      }
      const measured = await measureWindow(page);
      expect(measured.width).toBe(px);
      expect(overlappingPairs(measured.boxes)).toEqual([]);
      expect(measured.clipped).toBe(0);
      expect(measured.outside).toEqual([]);
      expect(measured.yTicks).toBeGreaterThanOrEqual(2);
      expect(measured.zeroRatio).toBeGreaterThan(0.8);
    }
  });
}

test("390px 폰 화면에서 가로 넘침이 없다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await placeIndexWindowCanvas(page, scenario, 300);
  await expect(win(page).locator("[data-series-line]")).toHaveCount(3);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(pageOverflow).toBeLessThanOrEqual(1);
});

for (const px of [300, 437, 728]) {
  test(`${px}px 창에서 범례는 그래프 위 한 줄에 있고 10:00 자료만 있어도 선이 그래프 폭의 55%를 넘는다`, async ({ page, scenario }) => {
    registerIndexBars(scenario);
    await placeIndexWindowCanvas(page, scenario, px);
    await expect(win(page).locator("[data-series-line]")).toHaveCount(3);
    await expect(win(page).locator("[data-time-fold]")).toHaveCount(1);
    await expect(win(page).locator("[data-time-tick]").last()).toHaveAttribute("data-time-tick", "15:30");

    const plot = (await win(page).locator(".idx-plot-wrap").boundingBox())!;
    const line = (await win(page).locator('[data-series-line="kospi"]').boundingBox())!;
    expect(line.width / plot.width).toBeGreaterThan(0.55);
    const labels = await Promise.all((["kospi", "kosdaq", "kospi200"] as const).map(async (id) => (await label(page, id).boundingBox())!));
    expect(new Set(labels.map((box) => Math.round(box.y))).size).toBe(1);
    for (const box of labels) expect(box.y + box.height).toBeLessThanOrEqual(plot.y);
  });
}

test("장이 끝난 자료는 접힘 없이 09:00~15:30 전체를 편다", async ({ page, scenario }) => {
  registerIndexBars(scenario, {
    fixtures: {
      "IDX:001": { base: 2650, pcts: Array.from({ length: 14 }, (_, i) => i / 10) },
      "IDX:101": { base: 730, pcts: Array.from({ length: 14 }, (_, i) => i / 20) },
      "IDX:201": { base: 352, pcts: Array.from({ length: 14 }, (_, i) => i / 12) },
    },
  });
  await placeIndexWindowCanvas(page, scenario, 437);
  await expect(win(page).locator("[data-series-line]")).toHaveCount(3);
  await expect(win(page).locator("[data-time-fold]")).toHaveCount(0);
  await expect(win(page).locator("[data-time-tick]").last()).toHaveAttribute("data-time-tick", "15:30");
});

test("범례에 포인터를 올리면 그 지수 선만 또렷하고 나가면 모두 돌아온다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await placeIndexWindowCanvas(page, scenario, 437);
  const line = (series: IndexSeries) => win(page).locator(`[data-series-line="${series}"]`);
  await label(page, "kosdaq").hover();
  await expect(line("kospi")).toHaveAttribute("opacity", "0.25");
  await expect(line("kosdaq")).not.toHaveAttribute("opacity");
  await page.mouse.move(1300, 850);
  await expect(line("kospi")).not.toHaveAttribute("opacity");
});

test("설정 단추는 창 제목 줄 오른쪽 끝에 있고 창 안에 설정만 있는 줄이 없으며 설정 창은 공용 틀을 쓴다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  await placeIndexWindowCanvas(page, scenario, 437);
  const gear = page.getByTestId("index-intraday-settings-button");
  await expect(gear).toHaveCount(1);
  const frame = page.locator('section[data-canvas-window="index_intraday"]');
  const [frameBox, gearBox, legendBox, winBox] = await Promise.all([
    frame.boundingBox(),
    gear.boundingBox(),
    win(page).locator(".idx-legend").boundingBox(),
    win(page).boundingBox(),
  ]);
  expect(gearBox!.y + gearBox!.height).toBeLessThanOrEqual(winBox!.y + 0.5);
  expect(gearBox!.x + gearBox!.width).toBeLessThanOrEqual(frameBox!.x + frameBox!.width + 0.5);
  expect(gearBox!.x).toBeGreaterThan(frameBox!.x + frameBox!.width / 2);
  expect(gearBox!.y).toBeGreaterThanOrEqual(frameBox!.y - 0.5);
  expect(legendBox!.y - winBox!.y).toBeLessThanOrEqual(1);
  await expect(win(page).locator(".idx-settings-btn")).toHaveCount(0);

  const dialog = await openSettings(page);
  await expect(dialog.getByRole("switch")).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
