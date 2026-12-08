import type { Locator, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { FeedBrokers } from "../src/api/generated/FeedBrokers";
import type { InvestorDay } from "../src/api/generated/InvestorDay";
import type { InvestorDayHistory } from "../src/api/generated/InvestorDayHistory";
import type { KiwoomLinkStatus } from "../src/api/generated/KiwoomLinkStatus";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Screen } from "../src/api/generated/Screen";
import { DENSITY_STORAGE_KEY, type Density } from "../src/persist/density";
import { activateWindowById, cell, DEFAULT_LAYOUT_ID, expect, type Scenario, test } from "./harness";
import { serveRankings } from "./fixtures/ranking-data";
import { allResult, readyStatus, screenerScenario } from "./fixtures/screener";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { BASE, CODE, pickLadderSpacing, snapshot } from "./order-window";
import { openPhoneMoreItem, PHONE } from "./phone";
import { openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 }, clockStart: "20261109103000" });

const ALL_DENSITIES: readonly Density[] = ["micro", "ultra", "compact", "normal", "spacious", "relaxed", "max"];
const SAMPLE_DENSITIES: readonly Density[] = ["micro", "compact", "max"];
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

const NO_KEY: KiwoomLinkStatus = {
  ...CONNECTED_KIWOOM,
  keySource: "none",
  appKeyTail: null,
  state: "noKey",
  message: "키움 키가 없습니다",
  realtimeRegistered: null,
  symbolCount: null,
};

const SCREENER_TEST_SCREEN: Screen = {
  id: "density-check",
  name: "밀도 정렬 시험",
  markets: [],
  exclude: [],
  conditions: [{ kind: "new_high", period: "D", field: "close", n: 1, recentBars: 1 }],
};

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
  await page.evaluate(
    ([key, value]) => {
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
    },
    [DENSITY_STORAGE_KEY, density] as const,
  );
  await expect(page.locator("html")).toHaveAttribute("data-density", density);
}

async function metricsOf(locator: Locator) {
  return locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      fontSize: parseFloat(cs.fontSize),
      paddingLeft: parseFloat(cs.paddingLeft),
      paddingRight: parseFloat(cs.paddingRight),
    };
  });
}

test("거래원 입체분석 창의 숫자 줄·칩·글자·조작 단추·표 행과 머리가 7단계 밀도와 24px 하한을 따른다", async ({ page, scenario }) => {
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
    const foot = await metricsOf(win.locator(".br-foot").first());
    numRowH.push(numRow.height);
    numRowFs.push(numRow.fontSize);
    cardNameFs.push(cardName.fontSize);
    rankH.push(rank.height);
    scopeBtnH.push(scopeBtn.height);
    expect(foot.height, `${density} .br-foot`).toBeGreaterThanOrEqual(scopeBtn.height + 1);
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
  const tblRowFs: number[] = [];
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    tblHeadH.push((await metricsOf(win.locator(".br-tbl-head"))).height);
    tblRowFs.push((await metricsOf(win.locator(".br-tbl-row").first())).fontSize);
  }
  expect(tblHeadH).toEqual([20, 22, 24, 26, 28, 30, 32]);
  expect(tblRowFs).toEqual([11, 12, 13, 13, 14, 14, 14]);

  await applyDensity(page, "micro");
  await win.getByRole("button", { name: "이동", exact: true }).click();
  await expect(win.locator(".br-tr-controls .ui-seg-item").first()).toBeVisible();
  expect((await metricsOf(win.locator(".br-tr-controls .ui-seg-item").first())).height).toBeGreaterThanOrEqual(24);
});

test("일별 투자자·체결·순위 창의 본문 줄·글자·여백·표 머리·열 폭이 7단계 밀도를 따른다", async ({ page, scenario }) => {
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
  expect(invRowFs).toEqual([11, 12, 13, 13, 14, 14, 14]);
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

  const rkLastContentWidth: number[] = [];
  for (const density of SAMPLE_DENSITIES) {
    await applyDensity(page, density);
    const contentW = await rkWin.locator("tbody tr td:last-child").first().evaluate((td) => {
      const cs = getComputedStyle(td);
      return Math.round(td.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    });
    rkLastContentWidth.push(contentW);
  }
  expect(rkLastContentWidth[2]).toBeGreaterThanOrEqual(rkLastContentWidth[1]! - 1);
});

test("호가 미니 그리드와 지수 당일 SVG가 단일 밀도 구독을 따르고 24px 클릭 하한·11px 글자 하한을 지킨다", async ({ page, scenario }) => {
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
  const idxChipH: number[] = [];
  const idxGearH: number[] = [];
  const tagH: number[] = [];
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    idxHeadH.push((await metricsOf(idxWin.locator(".idx-head"))).height);
    idxChipH.push((await metricsOf(idxWin.locator(".idx-chip").first())).height);
    idxGearH.push((await metricsOf(idxWin.locator(".idx-gear-btn").first())).height);
    await expect.poll(async () => Number(await idxWin.locator("[data-end-tag]").first().getAttribute("data-tag-height"))).toBeGreaterThan(0);
    tagH.push(Number(await idxWin.locator("[data-end-tag]").first().getAttribute("data-tag-height")));
  }
  expect(idxHeadH).toEqual([24, 24, 24, 28, 28, 30, 32]);
  expect(idxChipH).toEqual([24, 24, 24, 28, 28, 28, 28]);
  expect(idxGearH).toEqual([24, 24, 24, 28, 28, 28, 28]);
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

test("거래원·지수 당일 창에서 포인터 이동 프레임 동안 대상 창·루트 getComputedStyle 호출이 0회다", async ({ page, scenario }) => {
  registerBrokers(scenario);
  registerIndexBars(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "b", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "brokers", link: null, kind: "brokers", symbol: CODE },
    { id: "index_intraday", link: null, kind: "index_intraday" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await activateWindowById(page, "brokers");
  const brokersWin = page.getByTestId("brokers-window");
  await expect(brokersWin.getByTestId("broker-bars").first()).toBeVisible();
  await expect(page.locator("[data-index-intraday-window] [data-end-tag]").first()).toBeAttached();

  const installScopedCounter = async (selector: string) => {
    await page.evaluate((targetSel) => {
      const win = window as unknown as { __gcsCount?: number; __origGcs?: typeof window.getComputedStyle };
      const orig = win.__origGcs ?? window.getComputedStyle.bind(window);
      win.__origGcs = orig;
      win.__gcsCount = 0;
      const targetRoot = document.querySelector(targetSel);
      window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
        if (el === document.documentElement || (targetRoot !== null && targetRoot.contains(el))) {
          win.__gcsCount = (win.__gcsCount ?? 0) + 1;
        }
        return orig(el, pseudo);
      }) as typeof window.getComputedStyle;
    }, selector);
  };
  const readCount = () => page.evaluate(() => (window as unknown as { __gcsCount: number }).__gcsCount);

  await installScopedCounter('[data-testid="brokers-window"]');
  const barsBox = (await brokersWin.getByTestId("broker-bars").first().boundingBox())!;
  for (let step = 0; step < 8; step += 1) {
    await page.mouse.move(barsBox.x + barsBox.width * (0.1 + step * 0.1), barsBox.y + barsBox.height * 0.5);
  }
  expect(await readCount()).toBe(0);

  await activateWindowById(page, "index_intraday");
  const idxWin = page.locator("[data-index-intraday-window]").first();
  await expect(idxWin.locator("svg.idx-svg")).toBeVisible();

  await installScopedCounter("[data-index-intraday-window]");
  const svgBox = (await idxWin.locator("svg.idx-svg").boundingBox())!;
  for (let step = 0; step < 8; step += 1) {
    await page.mouse.move(svgBox.x + svgBox.width * (0.15 + step * 0.08), svgBox.y + svgBox.height * 0.5);
  }
  expect(await readCount()).toBe(0);
});

test("SecretField 여백(F1)·스크리너/관심종목 열 정렬(F3·F6)·주문 요약 바 클리핑 없음(F4)을 유지한다", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = NO_KEY;
  registerTrades(scenario);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshot(BASE) });
  scenario.on((url) => url.pathname === "/api/quotes", () => ({ body: [] }));
  scenario.documents.saveWatchlists({
    revision: 2,
    lists: [{ id: "L", name: "기본", symbols: [CODE, "000660", "035420"], groups: [] }],
  });
  scenario.documents.saveScreens({ screens: [SCREENER_TEST_SCREEN], revision: 1 });
  screenerScenario(scenario, {
    status: readyStatus(),
    result: allResult(),
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "screener", link: "a", kind: "screener" },
    { id: "watchlist", link: "a", kind: "watchlist", view: { arrange: "flow", columns: 2 } },
    { id: "order", link: "a", kind: "order", venue: "combined" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await openSystemSettings(page);
  const dlg = page.getByRole("dialog", { name: "시스템 설정" });
  await expect(dlg).toBeVisible();
  if ((await dlg.getByRole("group", { name: "증권사 고르기" }).count()) === 0) {
    await dlg.getByRole("tab", { name: /^증권사 · 계좌/ }).click();
  }
  await dlg.getByRole("group", { name: "증권사 고르기" }).getByRole("button", { name: /^키움증권/ }).click();
  const keyField = dlg.locator(".ui-field-cell .ui-field").first();
  await expect(keyField).toBeVisible();
  expect((await metricsOf(keyField)).paddingRight).toBe(120);
  expect((await metricsOf(dlg.getByRole("button", { name: "저장하고 연결" }))).fontSize).toBe(14);
  await keyField.fill(" sample-key ");
  await keyField.blur();
  await expect(dlg.locator(".ui-field-help").first()).toBeVisible();
  expect((await metricsOf(dlg.locator(".ui-field-help").first())).fontSize).toBe(12);
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);

  await activateWindowById(page, "screener");
  const scrAside = page.locator("aside[aria-label='스크리너']");
  await expect(scrAside).toBeVisible();
  await scrAside.getByRole("button", { name: "실행", exact: true }).click();
  await expect(scrAside.locator("tbody tr[data-code]").first()).toBeVisible();
  const scrHeadH: number[] = [];
  for (const density of SAMPLE_DENSITIES) {
    await applyDensity(page, density);
    const thFirst = await metricsOf(scrAside.locator("thead th").first());
    const tdFirst = await metricsOf(scrAside.locator("tbody tr[data-code] td").first());
    const thLast = await metricsOf(scrAside.locator("thead th").last());
    const tdLast = await metricsOf(scrAside.locator("tbody tr[data-code] td").last());
    scrHeadH.push(thFirst.height);
    expect(tdFirst.paddingLeft).toBe(thFirst.paddingLeft);
    expect(tdLast.paddingRight).toBe(thLast.paddingRight);
  }
  expect(scrHeadH).toEqual([20, 24, 32]);

  await activateWindowById(page, "order");
  const odWin = page.locator(".od").first();
  await expect(odWin).toBeVisible();
  await odWin.locator(".od-gear").click();
  const odPop = page.locator(".od-settings-pop");
  await expect(odPop).toBeVisible();
  await pickLadderSpacing(odPop, "micro");
  await page.keyboard.press("Escape");
  await expect(odPop).toHaveCount(0);
  await applyDensity(page, "max");
  await expect(odWin).toHaveAttribute("data-ladder-density", "micro");
  await expect(page.locator("html")).toHaveAttribute("data-density", "max");
  const summaryH = (await metricsOf(odWin.locator(".od-summary"))).height;
  const kvH = (await metricsOf(odWin.locator(".od-kv").first())).height;
  expect(summaryH).toBeGreaterThanOrEqual(kvH);
  const footerH = (await metricsOf(odWin.locator(".mw-footer"))).height;
  const ratioBtnH = (await metricsOf(odWin.locator(".mw-strip-ratio-btn"))).height;
  expect(footerH).toBeGreaterThanOrEqual(ratioBtnH + 3);
  const statusH = (await metricsOf(odWin.locator(".mw-status-slot"))).height;
  expect(statusH).toBeGreaterThanOrEqual(28);
  const accountH = (await metricsOf(odWin.locator(".od-account"))).height;
  const tabH = (await metricsOf(odWin.locator(".od-tab").first())).height;
  expect(accountH).toBeGreaterThanOrEqual(tabH + 1);
  const colheadInnerH = await odWin.locator(".od-colhead").evaluate((el) => el.clientHeight);
  const explorerH = (await metricsOf(odWin.locator(".od-colhead-explorer"))).height;
  expect(colheadInnerH).toBeGreaterThanOrEqual(explorerH);
  await applyDensity(page, "micro");
  const microColheadInnerH = await odWin.locator(".od-colhead").evaluate((el) => el.clientHeight);
  const microExplorerH = (await metricsOf(odWin.locator(".od-colhead-explorer"))).height;
  expect(microColheadInnerH).toBeGreaterThanOrEqual(microExplorerH);
  expect((await metricsOf(odWin.locator(".od-total").first())).height).toBeGreaterThanOrEqual(24);
  expect((await metricsOf(odWin.locator(".od-qty .od-preset").first())).height).toBeGreaterThanOrEqual(24);
  expect((await metricsOf(odWin.locator(".od-qty .od-preset-cycle, .od-qty .ui-seg-item").locator("visible=true").first())).height).toBeGreaterThanOrEqual(24);

  await applyDensity(page, "compact");
  await activateWindowById(page, "watchlist");
  const watchAside = page.getByRole("complementary", { name: "관심종목" });
  const singleHead = watchAside.locator("[data-list-head]").first();
  await expect(singleHead).toBeVisible();
  for (const density of SAMPLE_DENSITIES) {
    await applyDensity(page, density);
    const headMetrics = await metricsOf(singleHead);
    const rowMetrics = await metricsOf(watchAside.locator("li[data-code] button[data-main]").first());
    expect(headMetrics.paddingLeft).toBe(rowMetrics.paddingLeft);
    expect(headMetrics.paddingRight).toBe(rowMetrics.paddingRight);
  }
  await applyDensity(page, "compact");
  await page.getByRole("button", { name: "관심종목 크게 보기", exact: true }).click();
  await expect(watchAside.locator("[data-watch-column-head]").first()).toBeVisible();
  const watchPadDiffs: number[] = [];
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    const headPad = (await metricsOf(watchAside.locator("[data-watch-column-head]").first())).paddingLeft;
    const rowPad = (await metricsOf(watchAside.locator("li[data-code] button[data-main]").first())).paddingLeft;
    watchPadDiffs.push(Math.abs(headPad - rowPad));
    const rowOverflow = await watchAside.locator("li[data-code] button[data-main]").first().evaluate((btn) => btn.scrollWidth - btn.clientWidth);
    expect(rowOverflow, `${density} watch row overflow`).toBeLessThanOrEqual(0);
  }
  expect(watchPadDiffs).toEqual([0, 0, 0, 0, 0, 0, 0]);
});

test.describe("390×844 폰 셸 세그먼트 44px 터치 타깃 회귀(F2)", () => {
  test.use(PHONE);

  test("폰 시스템 설정 일반 탭의 테마 세그먼트(다크 포함)가 폭·높이 44px 이상이다", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
    await openPhoneMoreItem(page, "일반 · 화면 설정");
    const dlg = page.getByRole("dialog", { name: "시스템 설정" });
    await expect(dlg).toBeVisible();
    const darkSeg = dlg.locator(".ui-seg .ui-seg-item", { hasText: "다크" }).first();
    await expect(darkSeg).toBeVisible();
    const box = await metricsOf(darkSeg);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  });
});
