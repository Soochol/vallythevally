import type { Locator, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { FeedBrokers } from "../src/api/generated/FeedBrokers";
import type { InvestorDay } from "../src/api/generated/InvestorDay";
import type { InvestorDayHistory } from "../src/api/generated/InvestorDayHistory";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Density } from "../src/persist/density";
import { activateWindowById, cell, DEFAULT_LAYOUT_ID, expect, type Scenario, test } from "./harness";
import { serveRankings } from "./fixtures/ranking-data";
import { BASE, CODE, snapshot } from "./order-window";

test.use({ viewport: { width: 1440, height: 900 }, clockStart: "20261109103000" });

const ALL_DENSITIES: readonly Density[] = ["micro", "ultra", "compact", "normal", "spacious", "relaxed", "max"];
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const TODAY = "20261109";
const at = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
const entry = (code: string, name: string, qty: number) => ({ code, name, qty, qtyChange: 0 });

const BROKER_SNAPSHOTS: readonly FeedBrokers[] = [
  {
    t: at("09:30:00"),
    buys: [
      entry("151", "키움", 1200),
      entry("033", "JP모간", 1000),
      entry("141", "삼성", 800),
      entry("161", "NH", 600),
      entry("171", "신한", 400),
    ],
    sells: [
      entry("152", "미래", 1100),
      entry("143", "한투", 900),
      entry("035", "모건스탠리", 700),
      entry("218", "KB", 500),
      entry("037", "메릴린치", 300),
    ],
  },
  {
    t: at("09:31:00"),
    buys: [
      entry("151", "키움", 1400),
      entry("033", "JP모간", 1150),
      entry("141", "삼성", 880),
      entry("161", "NH", 640),
      entry("181", "대신", 260),
    ],
    sells: [
      entry("152", "미래", 1250),
      entry("143", "한투", 960),
      entry("035", "모건스탠리", 720),
      entry("218", "KB", 510),
      entry("191", "하나", 180),
    ],
  },
];

function brokerDay(patch: Partial<BrokerDay>): BrokerDay {
  return {
    symbol: CODE,
    date: TODAY,
    source: "flow",
    snapshots: [...BROKER_SNAPSHOTS],
    gaps: [],
    live: true,
    cursor: "f:1:2",
    reset: true,
    ...patch,
  };
}

function investorDays(from: string, to: string): InvestorDay[] {
  const days: InvestorDay[] = [];
  let seq = 1;
  for (const day of ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09"]) {
    if (day < from || day > to) continue;
    days.push({
      day,
      closeWon: 70_000 + seq * 200,
      changeRateBp: seq % 2 === 0 ? 110 : -60,
      volume: 150_000 + seq * 1_000,
      turnoverMillionWon: 10_500 + seq * 50,
      individual: -200,
      foreign: 300,
      institution: -100,
      financialInvestment: -100,
      insurance: 0,
      investmentTrust: 0,
      otherFinancial: 0,
      bank: 0,
      pensionFund: 0,
      privateFund: 0,
      government: 0,
      otherCorporation: 0,
      domesticForeign: 0,
    });
    seq += 1;
  }
  return days;
}

function registerBrokers(scenario: Scenario) {
  scenario.on(
    (url) => url.pathname === `/api/symbols/${CODE}/brokers`,
    (request) => {
      const after = new URL(request.url()).searchParams.get("after");
      return { body: after === null ? brokerDay({}) : brokerDay({ snapshots: [], reset: false }) };
    },
  );
}

function registerInvestors(scenario: Scenario) {
  scenario.on(
    (url) => url.pathname === `/api/symbols/${CODE}/investor-days`,
    (request) => {
      const url = new URL(request.url());
      const from = url.searchParams.get("from") ?? "2026-08-11";
      const to = url.searchParams.get("to") ?? "2026-11-09";
      const body: InvestorDayHistory = {
        unit: "amount",
        symbol: CODE,
        from,
        to,
        coverage: { kind: "whole_range" },
        days: investorDays(from, to),
        source: "kiwoom",
        skippedDays: [],
        undatedRows: [],
      };
      return { body };
    },
  );
}

function registerTrades(scenario: Scenario) {
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
    body: {
      symbol: CODE,
      venue: "combined",
      trades: [
        { time: "10:00:03", price: 71_300, quantity: 20, exchange: "krx" },
        { time: "10:00:02", price: 71_200, quantity: -15, exchange: "krx" },
      ],
      skippedRows: 0,
    },
  });
}

function registerIndexBars(scenario: Scenario) {
  const kstSec = (iso: string): number => Math.floor(Date.parse(`${iso}+09:00`) / 1000);
  const fixtures: Readonly<Record<"IDX:001" | "IDX:101" | "IDX:201", { base: number; pcts: readonly number[] }>> = {
    "IDX:001": { base: 2650, pcts: [0.0, 0.2, 0.42] },
    "IDX:101": { base: 730, pcts: [0.0, 0.18, 0.41] },
    "IDX:201": { base: 352, pcts: [0.0, 0.21, 0.43] },
  };
  scenario.on(
    (url) => url.pathname === "/api/bars" && (url.searchParams.get("symbol") ?? "") in fixtures,
    (request) => {
      const url = new URL(request.url());
      const symbol = url.searchParams.get("symbol") as keyof typeof fixtures;
      const period = url.searchParams.get("period") === "1m" ? "1m" : "D";
      const spec = fixtures[symbol];
      const bars: Bar[] =
        period === "1m"
          ? spec.pcts.map((pct, index) => {
              const minute = 9 * 60 + index * 30;
              const hh = String(Math.floor(minute / 60)).padStart(2, "0");
              const mm = String(minute % 60).padStart(2, "0");
              const c = Number((spec.base * (1 + pct / 100)).toFixed(2));
              return { t: kstSec(`2026-11-09T${hh}:${mm}:00`), o: c, h: c, l: c, c, v: 1000 };
            })
          : [{ t: kstSec("2026-11-06T00:00:00"), o: spec.base, h: spec.base, l: spec.base, c: spec.base, v: 50000 }];
      const body: BarsPage = { symbol, venue: null, period, bars, current: null, nextBefore: null, seq: null };
      return { body };
    },
  );
  scenario.on((url) => url.pathname === "/api/quotes", () => ({ body: [] }));
}

async function applyDensity(page: Page, density: Density) {
  await page.evaluate((value) => {
    document.documentElement.dataset.density = value;
  }, density);
}

async function metricsOf(locator: Locator) {
  return locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      height: Math.round(rect.height),
      fontSize: parseFloat(cs.fontSize),
      paddingLeft: parseFloat(cs.paddingLeft),
    };
  });
}

test("거래원 입체분석 창의 숫자 줄·칩·글자·조작 단추·표 머리가 7단계 밀도를 따르고 compact 기본 픽셀을 유지한다", async ({ page, scenario }) => {
  registerBrokers(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "brokers", link: "a", kind: "brokers" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const win = page.getByTestId("brokers-window");
  await expect(win).toBeVisible();
  await expect(win.getByTestId("broker-card").first()).toBeVisible();

  await win.getByRole("button", { name: "숫자", exact: true }).click();
  await expect(win.getByTestId("broker-number-row").first()).toBeVisible();

  const numRowH: number[] = [];
  const numRowFs: number[] = [];
  const cardNameFs: number[] = [];
  const rankH: number[] = [];
  const scopeBtnH: number[] = [];
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    const numRow = await metricsOf(win.getByTestId("broker-number-row").first());
    const cardName = await metricsOf(win.locator(".br-card-name").first());
    const rank = await metricsOf(win.locator(".br-rank").first());
    const scopeBtn = await metricsOf(win.locator(".br-scope-toggle").first());
    numRowH.push(numRow.height);
    numRowFs.push(numRow.fontSize);
    cardNameFs.push(cardName.fontSize);
    rankH.push(rank.height);
    scopeBtnH.push(scopeBtn.height);
  }
  expect(numRowH).toEqual([14, 15, 16, 18, 20, 22, 24]);
  expect(rankH).toEqual([14, 15, 16, 18, 20, 22, 24]);
  expect(numRowFs).toEqual([11, 11, 11, 11, 12, 12, 12]);
  expect(cardNameFs).toEqual([11, 11, 12, 13, 13, 13, 13]);
  expect(scopeBtnH).toEqual([24, 24, 24, 28, 28, 28, 28]);

  await applyDensity(page, "compact");
  await win.getByRole("button", { name: "기본", exact: true }).click();
  await expect(win.locator(".br-tbl-head")).toBeVisible();
  const tblHeadH: number[] = [];
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    tblHeadH.push((await metricsOf(win.locator(".br-tbl-head"))).height);
  }
  expect(tblHeadH).toEqual([20, 22, 24, 26, 28, 30, 32]);
});

test("일별 투자자·체결·순위 창의 본문 줄·글자·여백·표 머리·단추가 7단계 밀도를 따른다", async ({ page, scenario }) => {
  registerInvestors(scenario);
  registerTrades(scenario);
  serveRankings(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "investors", link: "a", kind: "investors" },
    { id: "trades", link: "a", kind: "trades" },
    { id: "ranking", link: "a", kind: "ranking", ranking: { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false } },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await activateWindowById(page, "investors");
  const invWin = page.getByTestId("investors-window");
  await expect(invWin.getByTestId("investors-row").first()).toBeVisible();
  const invRowH: number[] = [];
  const invRowFs: number[] = [];
  const invHeadH: number[] = [];
  const invSegH: number[] = [];
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    const row = await metricsOf(invWin.getByTestId("investors-row").first());
    const head = await metricsOf(invWin.locator(".inv-th").first());
    const seg = await metricsOf(invWin.locator(".inv-seg-btn").first());
    invRowH.push(row.height);
    invRowFs.push(row.fontSize);
    invHeadH.push(head.height);
    invSegH.push(seg.height);
  }
  expect(invRowH).toEqual([19, 21, 24, 27, 31, 33, 35]);
  expect(invRowFs).toEqual([11, 11, 12, 13, 13, 13, 13]);
  expect(invHeadH).toEqual([20, 22, 24, 26, 28, 30, 32]);
  expect(invSegH).toEqual([24, 24, 24, 28, 28, 28, 28]);

  await applyDensity(page, "compact");
  await activateWindowById(page, "trades");
  await expect(page.getByTestId("trade-row").first()).toBeVisible();
  const trHeadH: number[] = [];
  const trPadL: number[] = [];
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    trHeadH.push((await metricsOf(page.locator(".tr-head").first())).height);
    trPadL.push((await metricsOf(page.getByTestId("trade-row").first())).paddingLeft);
  }
  expect(trHeadH).toEqual([20, 22, 24, 26, 28, 30, 32]);
  expect(trPadL).toEqual([6, 8, 12, 12, 14, 16, 18]);

  await applyDensity(page, "compact");
  await activateWindowById(page, "ranking");
  const rkWin = page.getByTestId("ranking-window");
  await expect(rkWin.getByTestId("ranking-row").first()).toBeVisible();
  const rkHeadH: number[] = [];
  const rkKindH: number[] = [];
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    rkHeadH.push((await metricsOf(rkWin.locator("thead th").first())).height);
    rkKindH.push((await metricsOf(rkWin.locator(".rk-kind").first())).height);
  }
  expect(rkHeadH).toEqual([20, 22, 24, 26, 28, 30, 32]);
  expect(rkKindH).toEqual([24, 24, 24, 28, 28, 28, 28]);
});

test("호가 미니 그리드와 지수 당일 SVG가 캐시된 CSS 밀도 토큰을 따르고 micro에서 모든 글자가 11px 이상이다", async ({ page, scenario }) => {
  registerIndexBars(scenario);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshot(BASE) });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "tape_matrix", link: null, kind: "tape_matrix" },
    { id: "index_intraday", link: null, kind: "index_intraday" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await activateWindowById(page, "tape_matrix");
  const card = page.getByTestId(`tape-card-${CODE}`);
  await expect(card).toBeVisible();
  const cardHeadH: number[] = [];
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    cardHeadH.push((await metricsOf(card.locator(".tm-card-head"))).height);
  }
  expect(cardHeadH).toEqual([24, 26, 28, 30, 32, 34, 36]);

  await applyDensity(page, "compact");
  await activateWindowById(page, "index_intraday");
  const idxWin = page.locator("[data-index-intraday-window]").first();
  await expect(idxWin.locator("[data-end-tag]").first()).toBeVisible();
  const idxHeadH: number[] = [];
  const tagH: number[] = [];
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    idxHeadH.push((await metricsOf(idxWin.locator(".idx-head"))).height);
    await expect.poll(async () => Number(await idxWin.locator("[data-end-tag]").first().getAttribute("data-tag-height"))).toBeGreaterThan(0);
    tagH.push(Number(await idxWin.locator("[data-end-tag]").first().getAttribute("data-tag-height")));
  }
  expect(idxHeadH).toEqual([20, 22, 24, 26, 28, 30, 32]);
  expect(tagH).toEqual([16, 17, 18, 20, 22, 24, 26]);

  await applyDensity(page, "micro");
  const subFloor = await idxWin.evaluate((root) => {
    const issues: string[] = [];
    for (const el of root.querySelectorAll<Element>("*")) {
      const hasText = [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== "");
      if (!hasText) continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size < 11) issues.push(`${el.tagName}:${size}`);
    }
    return issues;
  });
  expect(subFloor).toEqual([]);
});

test("거래원·지수 당일 창에서 포인터 이동 프레임 동안 getComputedStyle 반복 호출이 0회다", async ({ page, scenario }) => {
  registerBrokers(scenario);
  registerIndexBars(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "brokers", link: "a", kind: "brokers" },
    { id: "index_intraday", link: null, kind: "index_intraday" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const brokersWin = page.getByTestId("brokers-window");
  await expect(brokersWin.getByTestId("broker-bars").first()).toBeVisible();

  await page.evaluate(() => {
    const win = window as unknown as { __gcsCount?: number; __origGcs?: typeof window.getComputedStyle };
    win.__gcsCount = 0;
    win.__origGcs = window.getComputedStyle.bind(window);
    window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
      win.__gcsCount = (win.__gcsCount ?? 0) + 1;
      return win.__origGcs!(el, pseudo);
    }) as typeof window.getComputedStyle;
  });

  const barsBox = (await brokersWin.getByTestId("broker-bars").first().boundingBox())!;
  for (let step = 0; step < 8; step += 1) {
    await page.mouse.move(barsBox.x + barsBox.width * (0.1 + step * 0.1), barsBox.y + barsBox.height * 0.5);
  }
  const duringHover = await page.evaluate(() => (window as unknown as { __gcsCount: number }).__gcsCount);
  expect(duringHover).toBe(0);
});
