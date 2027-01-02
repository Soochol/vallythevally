import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { FeedBrokers } from "../src/api/generated/FeedBrokers";
import type { MarketOverviewIntradayFlow } from "../src/api/generated/MarketOverviewIntradayFlow";
import type { ServerMessage } from "../src/api/generated/ServerMessage";
import type { WhaleEvent } from "../src/api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../src/api/generated/WhaleStockSummary";
import { expect, pollSaved, type Scenario, test } from "./harness";
import { emulateSafeArea, expectNoHorizontalScroll, expectSafeAreaRespected, expectTextSizes, expectTouchTargets, PHONE, PHONE_LANDSCAPE, phoneChoice } from "./phone";

const kstSeconds = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;

function seedWatchlist(scenario: Scenario, symbols: readonly string[]) {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: [...symbols] } : list)),
  });
}

function activeWhaleSubCount(scenario: Scenario): number {
  let count = 0;
  for (const msg of scenario.live.messages) {
    if (msg.type === "subscribe_whales") count += 1;
    else if (msg.type === "unsubscribe_whales") count = Math.max(0, count - 1);
  }
  return count;
}

function activeFeedSubs(scenario: Scenario, kind?: "program" | "brokers"): readonly string[] {
  const active = new Map<string, string>();
  for (const msg of scenario.live.messages) {
    if (msg.type === "subscribe_feed") {
      if (kind === undefined || msg.kind === kind) active.set(msg.sub, msg.kind);
    } else if (msg.type === "unsubscribe") {
      active.delete(msg.sub);
    }
  }
  return [...active.keys()];
}

function makeWhaleEvents(count: number): readonly WhaleEvent[] {
  const symbols = ["000660", "005930", "035420", "068270"] as const;
  const base = kstSeconds("09:00:00");
  return Array.from({ length: count }, (_, index) => {
    const id = count - index;
    return {
      id,
      at: base + id,
      symbol: symbols[id % symbols.length]!,
      side: id % 2 === 0 ? "buy" : "sell",
      price: 70_000 + (id % 50) * 100,
      quantity: 1_000 + (id % 10) * 100,
      amountWon: 80_000_000 + (id % 20) * 15_000_000,
    };
  });
}

function makeProgramOverviewCard() {
  return {
    context: { market: "kospi", phase: "regular", receivedAt: kstSeconds("10:30:00"), source: "kiwoom" },
    period: "5",
    investors: {
      status: "ok",
      value: [
        { date: "2026-11-09", individualEok: -1690, foreignEok: 2840, institutionEok: -650 },
      ],
    },
    program: {
      status: "ok",
      value: [
        { date: "2026-11-06", arbitrageEok: -80, nonArbitrageEok: 740, totalEok: 660 },
        { date: "2026-11-09", arbitrageEok: -210, nonArbitrageEok: 2140, totalEok: 1930 },
      ],
    },
  };
}

function makeBrokerDayResponse(symbol: string): BrokerDay {
  const snapshots: FeedBrokers[] = [
    {
      t: kstSeconds("09:20:00"),
      sells: [
        { code: "141", name: "삼성", qty: 100, qtyChange: 0 },
        { code: "142", name: "미래", qty: 70, qtyChange: 0 },
        { code: "143", name: "신한", qty: 40, qtyChange: 0 },
      ],
      buys: [
        { code: "033", name: "JP모간", qty: 120, qtyChange: 0 },
        { code: "042", name: "모건스탠리", qty: 60, qtyChange: 0 },
        { code: "151", name: "키움", qty: 40, qtyChange: 0 },
      ],
    },
    {
      t: kstSeconds("10:25:00"),
      sells: [
        { code: "141", name: "삼성", qty: 600, qtyChange: 500 },
        { code: "142", name: "미래", qty: 190, qtyChange: 120 },
        { code: "143", name: "신한", qty: 90, qtyChange: 50 },
      ],
      buys: [
        { code: "033", name: "JP모간", qty: 650, qtyChange: 530 },
        { code: "042", name: "모건스탠리", qty: 210, qtyChange: 150 },
        { code: "151", name: "키움", qty: 110, qtyChange: 70 },
      ],
    },
  ];
  return {
    symbol,
    date: "20261109",
    source: "flow",
    snapshots,
    gaps: [],
    live: true,
    cursor: "c2",
    reset: true,
  };
}

function makeProgramIntradayFlow(): MarketOverviewIntradayFlow {
  return {
    context: { market: "kospi", phase: "regular", receivedAt: kstSeconds("10:30:00"), source: "kiwoom" },
    day: "2026-11-09",
    points: [
      { at: kstSeconds("09:10:00"), individualEok: null, foreignEok: null, institutionEok: null, programEok: 420 },
      { at: kstSeconds("09:40:00"), individualEok: null, foreignEok: null, institutionEok: null, programEok: 1180 },
      { at: kstSeconds("10:30:00"), individualEok: null, foreignEok: null, institutionEok: null, programEok: 1930 },
    ],
  };
}

test.describe("모바일 수급 화면 (390×844)", () => {
  test.use({ ...PHONE, clockStart: "20261109103000" });

  test("고래 × 프로그램 묶음이 둘 다 매수·엇갈림·둘 다 매도로 분류해 금액을 보이고 종목을 열 수 있다", async ({ page, scenario }) => {
    seedWatchlist(scenario, ["000660", "005930", "035420", "068270"]);
    scenario.reply((url) => url.pathname === "/api/watch/micro", {
      body: {
        state: "ready",
        rows: [
          { symbol: "000660", whaleNetMillionWon: 3100, programNetMillionWon: 2500 },
          { symbol: "005930", whaleNetMillionWon: 1200, programNetMillionWon: 900 },
          { symbol: "035420", whaleNetMillionWon: -1400, programNetMillionWon: -1100 },
          { symbol: "068270", whaleNetMillionWon: 1800, programNetMillionWon: -950 },
        ],
      },
    });

    await page.goto("/?screen=flow");
    await expect(page.getByTestId("phone-flow-screen")).toBeVisible();
    await pollSaved(() => activeWhaleSubCount(scenario)).toBe(1);

    const summaries: WhaleStockSummary[] = [
      { symbol: "000660", buyCount: 14, sellCount: 2, buyWon: 4_200_000_000, sellWon: 1_100_000_000, netWon: 3_100_000_000, maxBuyWon: 400_000_000, maxSellWon: 200_000_000, lastPrice: 196_000, lastAt: kstSeconds("10:29:00"), tiers: [] },
      { symbol: "005930", buyCount: 6, sellCount: 2, buyWon: 1_400_000_000, sellWon: 200_000_000, netWon: 1_200_000_000, maxBuyWon: 200_000_000, maxSellWon: 100_000_000, lastPrice: 78_000, lastAt: kstSeconds("10:28:00"), tiers: [] },
      { symbol: "035420", buyCount: 2, sellCount: 9, buyWon: 300_000_000, sellWon: 1_700_000_000, netWon: -1_400_000_000, maxBuyWon: 120_000_000, maxSellWon: 260_000_000, lastPrice: 210_000, lastAt: kstSeconds("10:27:00"), tiers: [] },
      { symbol: "068270", buyCount: 7, sellCount: 1, buyWon: 2_000_000_000, sellWon: 200_000_000, netWon: 1_800_000_000, maxBuyWon: 320_000_000, maxSellWon: 110_000_000, lastPrice: 185_000, lastAt: kstSeconds("10:26:00"), tiers: [] },
    ];
    const snapshot: ServerMessage = {
      type: "whale_snapshot",
      watchedCount: 4,
      events: [...makeWhaleEvents(4)],
      summaries,
    };
    scenario.live.emit(snapshot);

    const groups = page.getByTestId("flow-whale-groups");
    await expect(groups).toBeVisible();
    await expect(groups).toContainText("둘 다 매수");
    await expect(groups).toContainText("엇갈림");
    await expect(groups).toContainText("둘 다 매도");
    await expect(groups.locator('[data-symbol="000660"]')).toHaveAttribute("data-group", "both_buy");
    await expect(groups.locator('[data-symbol="000660"]')).toContainText("+31.0");
    await expect(groups.locator('[data-symbol="000660"]')).toContainText("+25.0");
    await expect(groups.locator('[data-symbol="068270"]')).toHaveAttribute("data-group", "diverged");
    await expect(groups.locator('[data-symbol="035420"]')).toHaveAttribute("data-group", "both_sell");

    await groups.locator('[data-symbol="000660"]').click();
    await expect(page).toHaveURL(/screen=stock&code=000660/);
  });

  test("고래 흐름 500건을 30줄 안쪽으로 가상화하고 누르고 있는 동안과 멈추기 단추로 흐름을 멈춘다", async ({ page, scenario }) => {
    seedWatchlist(scenario, ["000660", "005930"]);
    await page.goto("/?screen=flow");
    await pollSaved(() => activeWhaleSubCount(scenario)).toBe(1);

    const events = makeWhaleEvents(500);
    scenario.live.emit({
      type: "whale_snapshot",
      watchedCount: 20,
      events: [...events],
      summaries: [],
    });

    const list = page.locator('[aria-label="고래 체결 목록"]');
    await expect(list).toBeVisible();
    await expect(list.locator(".phone-vlist-row").first()).toBeVisible();

    const metrics = await page.evaluate(() => {
      const host = document.querySelector('[aria-label="고래 체결 목록"]')!;
      return {
        renderedAttr: Number(host.getAttribute("data-rendered-rows")),
        rowNodes: host.querySelectorAll(".phone-vlist-row").length,
        totalDomNodes: document.querySelectorAll("*").length,
      };
    });
    expect(metrics.renderedAttr).toBeGreaterThan(0);
    expect(metrics.renderedAttr).toBeLessThanOrEqual(30);
    expect(metrics.rowNodes).toBeLessThanOrEqual(30);
    expect(metrics.totalDomNodes).toBeLessThanOrEqual(1500);

    const liveStatus = page.getByTestId("flow-whale-live-status");
    const pauseBtn = liveStatus.getByRole("button", { name: "멈추기", exact: true });
    await expect(pauseBtn).toBeVisible();
    await expect(pauseBtn).not.toHaveAttribute("aria-pressed");

    await expect(list.locator('[data-row="500"]')).toBeVisible();

    const listHost = page.getByTestId("flow-whale-list-host");
    await listHost.dispatchEvent("pointerdown", { pointerId: 1, button: 0 });
    await expect(page.locator('[data-stream-paused="true"]')).toBeVisible();

    const tick501: WhaleEvent = {
      id: 501,
      at: kstSeconds("10:30:01"),
      symbol: "000660",
      side: "buy",
      price: 197_000,
      quantity: 2_000,
      amountWon: 394_000_000,
    };
    scenario.live.emit({
      type: "whale_tick",
      watchedCount: 20,
      event: tick501,
      summary: {
        symbol: "000660",
        buyCount: 1,
        sellCount: 0,
        buyWon: 394_000_000,
        sellWon: 0,
        netWon: 394_000_000,
        maxBuyWon: 394_000_000,
        maxSellWon: 0,
        lastPrice: 197_000,
        lastAt: tick501.at,
        tiers: [],
      },
    });

    await expect(page.getByTestId("flow-whale-paused-badge")).toContainText("+1건");
    await expect(list.locator('[data-row="501"]')).toHaveCount(0);

    await page.evaluate(() => {
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }));
    });
    await expect(page.locator('[data-stream-paused="false"]')).toBeVisible();
    await expect(list.locator('[data-row="501"]')).toBeVisible();

    await pauseBtn.click();
    const resumeBtn = liveStatus.getByRole("button", { name: "이어 받기", exact: true });
    await expect(resumeBtn).toBeVisible();

    const tick502: WhaleEvent = {
      id: 502,
      at: kstSeconds("10:30:02"),
      symbol: "005930",
      side: "sell",
      price: 77_900,
      quantity: 3_000,
      amountWon: 233_700_000,
    };
    scenario.live.emit({
      type: "whale_tick",
      watchedCount: 20,
      event: tick502,
      summary: {
        symbol: "005930",
        buyCount: 0,
        sellCount: 1,
        buyWon: 0,
        sellWon: 233_700_000,
        netWon: -233_700_000,
        maxBuyWon: 0,
        maxSellWon: 233_700_000,
        lastPrice: 77_900,
        lastAt: tick502.at,
        tiers: [],
      },
    });

    await expect(list.locator('[data-row="502"]')).toHaveCount(0);
    await resumeBtn.click();
    await expect(list.locator('[data-row="502"]')).toBeVisible();
  });

  test("프로그램 구획은 시각별 누적 표와 전체·비차익·차익 3값, 큰 순매수 순 종목 표를 보인다", async ({ page, scenario }) => {
    seedWatchlist(scenario, ["000660", "005930", "035420"]);
    scenario.reply((url) => url.pathname === "/api/market-overview/flow", { body: makeProgramOverviewCard() });
    scenario.reply((url) => url.pathname === "/api/market-overview/flow/intraday", { body: makeProgramIntradayFlow() });
    scenario.reply((url) => url.pathname === "/api/watch/micro", {
      body: {
        state: "ready",
        rows: [
          { symbol: "000660", programNetMillionWon: 4200, whaleNetMillionWon: 1200 },
          { symbol: "005930", programNetMillionWon: 1800, whaleNetMillionWon: 500 },
          { symbol: "035420", programNetMillionWon: -2900, whaleNetMillionWon: -600 },
        ],
      },
    });
    scenario.reply((url) => url.pathname === "/api/symbols/005930/program-trades", {
      body: {
        symbol: "005930",
        date: "20261109",
        points: [
          { time: "09:10:00", price: 78_000, buyQuantity: 1000, sellQuantity: 400, netQuantity: 600, buyAmount: 78_000_000, sellAmount: 31_200_000, netAmount: 46_800_000 },
        ],
        skippedRows: 0,
      },
    });

    await page.goto("/?screen=flow&section=program");
    const section = page.getByTestId("flow-program-section");
    await expect(section).toBeVisible();

    const times = page.getByRole("table", { name: "시각별 프로그램 누적" });
    await expect(times.locator("tbody tr")).toHaveCount(3);
    await expect(times).toContainText("+1,930");
    await expect(section.locator("polyline")).toHaveCount(0);

    const kpis = page.getByTestId("flow-program-kpis");
    await expect(kpis.locator('[data-kpi="total"]')).toContainText("+1,930");
    await expect(kpis.locator('[data-kpi="nonArbitrage"]')).toContainText("+2,140");
    await expect(kpis.locator('[data-kpi="arbitrage"]')).toContainText("−210");

    const symbolsList = page.getByTestId("flow-program-symbols");
    await expect(symbolsList.locator("tr[data-symbol]")).toHaveCount(3);
    const orderedSymbols = await symbolsList.locator("tr[data-symbol]").evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-symbol")),
    );
    expect(orderedSymbols).toEqual(["000660", "005930", "035420"]);
    await expect(page.getByTestId("flow-program-active-symbol")).toHaveCount(0);
    expect(activeFeedSubs(scenario, "program").length).toBe(0);
  });

  test("투자자 구획은 마지막에 본 종목 없이 시장 투자자별 순매수와 최근 5일 표만 보인다", async ({ page, scenario }) => {
    scenario.reply((url) => url.pathname === "/api/market-overview/flow", { body: makeProgramOverviewCard() });

    await page.goto("/?screen=flow&section=investors");
    const section = page.getByTestId("flow-investors-section");
    await expect(section).toBeVisible();

    const marketCard = page.getByTestId("flow-investors-market");
    await expect(marketCard.locator('[data-subject="foreign"]')).toContainText("+2,840");
    await expect(marketCard.locator('[data-subject="individual"]')).toContainText("−1,690");
    await expect(marketCard.locator('[data-subject="program"]')).toContainText("+1,930");

    const recentTable = page.getByTestId("flow-investors-recent");
    await expect(recentTable).toBeVisible();
    await expect(recentTable.locator("tbody tr")).toHaveCount(1);
    await expect(page.getByTestId("flow-investors-actors")).toHaveCount(0);
    expect(scenario.requests.some((r) => /\/investor-days/.test(r.url()))).toBe(false);

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
  });

  test("거래원 탭이 제거되어 수급 보기 고르기에 없고 기존 brokers 주소는 고래로 열린다", async ({ page, scenario }) => {
    scenario.reply((url) => url.pathname === "/api/symbols/000660/brokers", {
      body: makeBrokerDayResponse("000660"),
    });

    await page.goto("/?screen=flow&section=brokers");
    const bottomBar = phoneChoice(page, "수급 보기");
    await expect(bottomBar.getByRole("radio")).toHaveText(["흐름", "고래", "프로그램", "투자자"]);
    await expect(page.getByTestId("flow-whale-section")).toBeVisible();
    await expect(page.getByTestId("flow-brokers-section")).toHaveCount(0);
    expect(scenario.requests.some((r) => /\/brokers(\?|$)/.test(r.url()))).toBe(false);
  });

  test("세 구획을 오가도 보이지 않는 구획의 구독·요청이 0이고 24종목 상한·터치·안전영역·중립 문구를 지킨다", async ({ page, scenario }) => {
    const thirtySymbols = Array.from({ length: 30 }, (_, index) => String(100000 + index));
    seedWatchlist(scenario, thirtySymbols);
    scenario.reply((url) => url.pathname === "/api/market-overview/flow", { body: makeProgramOverviewCard() });
    scenario.reply((url) => url.pathname === "/api/market-overview/flow/intraday", { body: makeProgramIntradayFlow() });

    await page.goto("/?screen=flow");
    await emulateSafeArea(page);
    await expect(page.getByTestId("flow-whale-section")).toBeVisible();

    await pollSaved(() => activeWhaleSubCount(scenario)).toBe(1);
    await pollSaved(() => {
      const req = scenario.requests.find((r) => new URL(r.url()).pathname === "/api/watch/micro");
      if (!req) return 0;
      const syms = new URL(req.url()).searchParams.get("symbols") ?? "";
      return syms ? syms.split(",").filter(Boolean).length : 0;
    }).toBeLessThanOrEqual(24);
    expect(activeFeedSubs(scenario, "program").length).toBe(0);
    expect(activeFeedSubs(scenario, "brokers").length).toBe(0);
    expect(scenario.requests.some((r) => /\/investor-days/.test(r.url()))).toBe(false);
    expect(scenario.requests.some((r) => /\/brokers(\?|$)/.test(r.url()))).toBe(false);

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
    await expectTextSizes(page);
    await expectSafeAreaRespected(page, page.getByTestId("phone-flow-screen"));

    const tabs = phoneChoice(page, "수급 보기");
    await tabs.getByRole("radio", { name: "프로그램", exact: true }).click();
    await expect(page.getByTestId("flow-program-section")).toBeVisible();

    await pollSaved(() => activeWhaleSubCount(scenario)).toBe(0);
    expect(activeFeedSubs(scenario, "program").length).toBe(0);
    expect(activeFeedSubs(scenario, "brokers").length).toBe(0);
    expect(scenario.requests.some((r) => /\/investor-days/.test(r.url()))).toBe(false);
    expect(scenario.requests.some((r) => /\/brokers(\?|$)/.test(r.url()))).toBe(false);

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await tabs.getByRole("radio", { name: "투자자", exact: true }).click();
    await expect(page.getByTestId("flow-investors-section")).toBeVisible();

    await pollSaved(() => activeWhaleSubCount(scenario)).toBe(0);
    expect(activeFeedSubs(scenario, "program").length).toBe(0);
    expect(activeFeedSubs(scenario, "brokers").length).toBe(0);
    expect(scenario.requests.some((r) => /\/investor-days/.test(r.url()))).toBe(false);
    expect(scenario.requests.some((r) => /\/brokers(\?|$)/.test(r.url()))).toBe(false);

    const investorsText = await page.getByTestId("phone-flow-screen").innerText();
    expect(investorsText).not.toMatch(/키움|한투|한국투자|점검|장애/);

    await tabs.getByRole("radio", { name: "고래", exact: true }).click();
    await expect(page.getByTestId("flow-whale-section")).toBeVisible();
    await pollSaved(() => activeWhaleSubCount(scenario)).toBe(1);
  });

  test("화면이 숨겨진 뒤 5초가 지나면 고래 구독이 0이 되고 복귀하면 다시 연다", async ({ page, scenario }) => {
    seedWatchlist(scenario, ["000660", "005930"]);
    await page.clock.install({ time: new Date("2026-11-09T10:30:00+09:00") });
    await page.goto("/?screen=flow");
    await expect(page.getByTestId("flow-whale-section")).toBeVisible();
    await pollSaved(() => activeWhaleSubCount(scenario)).toBe(1);

    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.fastForward(5100);

    await pollSaved(() => activeWhaleSubCount(scenario)).toBe(0);

    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await pollSaved(() => activeWhaleSubCount(scenario)).toBe(1);
  });
});

test.describe("모바일 수급 화면 가로 (844×390)", () => {
  test.use({ ...PHONE_LANDSCAPE, clockStart: "20261109103000" });

  test("가로 화면에서도 500건 가상화 30줄 안쪽과 터치 대상·가로 넘침 없음을 지킨다", async ({ page, scenario }) => {
    seedWatchlist(scenario, ["000660", "005930", "035420"]);
    scenario.reply((url) => url.pathname === "/api/watch/micro", {
      body: {
        state: "ready",
        rows: [
          { symbol: "000660", whaleNetMillionWon: 2000, programNetMillionWon: 1500 },
          { symbol: "035420", whaleNetMillionWon: -900, programNetMillionWon: 700 },
        ],
      },
    });

    await page.goto("/?screen=flow");
    await pollSaved(() => activeWhaleSubCount(scenario)).toBe(1);

    scenario.live.emit({
      type: "whale_snapshot",
      watchedCount: 10,
      events: [...makeWhaleEvents(500)],
      summaries: [],
    });

    const list = page.locator('[aria-label="고래 체결 목록"]');
    await expect(list.locator(".phone-vlist-row").first()).toBeVisible();
    const rendered = await list.evaluate((el) => Number(el.getAttribute("data-rendered-rows")));
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThanOrEqual(30);

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
  });
});
