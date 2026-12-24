import type { Locator, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BookReplayDay } from "../src/api/generated/BookReplayDay";
import type { BookReplayTradesDay } from "../src/api/generated/BookReplayTradesDay";
import type { FeedRejectReason } from "../src/api/generated/contract/FeedRejectReason";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { StreamRef } from "../src/feed/protocol";
import { toChartTime } from "../src/lib/time";
import { chartReplayToggle, seedBookReplay } from "./book-replay-seed";
import { installChartProbe } from "./chart-probe";
import { APP_ORIGIN, showDirectMeta } from "./fixtures/direct-app";
import { disableSharedWorker, FakeFeedHub, showFeedHubMeta } from "./fixtures/feed-hub";
import type { PublicSession } from "./fixtures/public-mode-data";
import { SyntheticGateway } from "./fixtures/vault";
import { type Scenario, activateWindow, cell, DEFAULT_LAYOUT_ID, expect, openChart, pickDesktopVenue, test as base, shellAlert, openShellAlert } from "./harness";

const CODE = "005930";
const OTHER = "000660";
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const TRADES: StreamRef = { channel: "trades", venue: "combined", symbol: CODE };
const BOOK: StreamRef = { channel: "book", venue: "combined", symbol: CODE };
const PUBLIC_SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const at = (clock: string): number => Date.parse(`2026-11-09T${clock}+09:00`);

const test = base.extend<{ hub: FakeFeedHub; rejects: Map<string, FeedRejectReason> }>({
  hub: async ({ context }, use) => {
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await hub.routeApi(context);
    await use(hub);
    await hub.close();
  },
  rejects: async ({ hub }, use) => {
    await use(hub.rejects);
  },
});

function marketWindows(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart" && w.kind !== "trades" && w.kind !== "book"),
    { id: "trades", link: null, kind: "trades", symbol: CODE },
    { id: "book", link: null, kind: "book", symbol: CODE },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/trades`, () => ({ body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } }));
  const fundamentals = { marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, high52w: null, low52w: null };
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...fundamentals } });
  const levels = (from: number, step: number, quantity: number) => Array.from({ length: 10 }, (_, i) => ({ price: from + step * i, quantity }));
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: { symbol: CODE, asks: levels(71_500, 100, 10), bids: levels(71_400, -100, 20), totalAskQuantity: 1_000, totalBidQuantity: 3_000, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null } });
}

function polledQuotes(scenario: Scenario) {
  scenario.on((url) => url.pathname === "/api/quotes", (request) => {
    const requested = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
    return { body: requested.map((symbol) => ({ symbol, price: 70_000, change: 500, changeRate: 0.72, volume: 1_000_000, t: at("09:59:50") / 1000, source: "polled", venue: "combined" })) };
  });
}

async function showTab(page: Page, name: RegExp, testId: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, name);
  await expect(page.getByTestId(testId)).toBeVisible();
}

async function expectNoticeMatchesSlotHeight(win: Locator, slotTestId: string): Promise<number> {
  const notice = win.getByTestId("relay-limit-notice");
  await expect(notice).toBeVisible();
  const slotBox = await win.getByTestId(slotTestId).boundingBox();
  const noticeBox = await notice.boundingBox();
  expect(slotBox).not.toBeNull();
  expect(noticeBox).not.toBeNull();
  expect(Math.abs(noticeBox!.height - slotBox!.height)).toBeLessThanOrEqual(1);
  return noticeBox!.height;
}

const subscribes = (hub: FakeFeedHub, stream: StreamRef) => hub.messages().filter((m) => m.type === "subscribe" && m.channel === stream.channel && m.venue === stream.venue && m.symbol === stream.symbol);
const chip = (page: Page) => page.getByTestId("relay-limit-chip");

test.describe("키 없는 사용자의 실시간 한도 화면", () => {
  test.use({ clockStart: "20261109100000" });

  test("상태 줄 칩이 한도를 알리고 누르면 설명과 키 등록 단추를 연다", async ({ page, context, scenario, hub }) => {
    expect(hub.url).toContain("/v1/feed");
    scenario.publicMode.enable(PUBLIC_SESSION);
    scenario.on("/v1/orders/ledger", () => ({ body: { version: 0, open: [], claimed: [], results: [] } }));
    await showDirectMeta(context, await SyntheticGateway.install(context, APP_ORIGIN));
    await hub.routeApi(context);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    await expect(chip(page)).toHaveText("실시간 200종목까지");

    await chip(page).click();
    const explanation = page.getByRole("dialog", { name: "실시간 안내" });
    await expect(explanation).toContainText("거래대금 상위 약 760종목");
    await expect(explanation).toContainText("200종목까지");
    await expect(explanation).toContainText("0.1초씩 묶어");
    await expect(explanation).toContainText("호가는 10단계까지");
    await expect(explanation).toContainText("처음 받은 값만 보여 줍니다");
    await expect(explanation).toContainText("증권사 키를 등록하면 모든 종목을 실시간으로 볼 수 있습니다");
    await explanation.getByRole("button", { name: "키 등록" }).click();
    await expect(explanation).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "시스템 설정", exact: true }).getByRole("tab", { name: /^증권사 · 계좌/ })).toHaveAttribute("aria-selected", "true");
  });

  test("로컬 모드에서는 칩이 보이지 않는다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(page.locator(".status-bar")).toBeVisible();
    await expect(chip(page)).toHaveCount(0);
  });

  test("수집 종목이 아니면 체결·호가 창 머리와 상태 줄 설명이 알리고 관심종목 줄에는 배지가 없다", async ({ page, scenario, hub, rejects }) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    rejects.set(CODE, "not_collected");
    scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE, OTHER] }] });
    polledQuotes(scenario);
    marketWindows(scenario);
    await showTab(page, /^체결/, "trades-window");
    await expect.poll(() => subscribes(hub, TRADES).length).toBe(1);

    const line = "실시간 아님 · 오늘 실시간 대상 종목이 아닙니다 · 처음 받은 값만 보입니다";
    await expect(page.getByTestId("trades-window").getByTestId("relay-limit-notice")).toHaveText(line);
    const watch = page.getByRole("complementary", { name: "관심종목" });
    const limitedRow = watch.locator(`li[data-code="${CODE}"]`);
    await expect(limitedRow).toContainText("70,000");
    await expect(limitedRow).not.toContainText("실시간");
    await chip(page).click();
    await expect(page.getByTestId("limited-symbols")).toContainText("실시간이 아닌 종목 1개: 삼성전자");
    await page.keyboard.press("Escape");

    await activateWindow(page, /^10호가/);
    await expect(page.getByTestId("book-window").getByTestId("relay-limit-notice")).toHaveText(line);
  });

  test("실시간 아님 안내 줄은 한 줄 높이로 고정되어 호가 행과 체결 목록 영역을 짓누르지 않는다", async ({ page, scenario, hub, rejects }) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    marketWindows(scenario);
    await showTab(page, /^10호가/, "book-window");
    await expect.poll(() => subscribes(hub, BOOK).length).toBe(1);

    const bookWin = page.getByTestId("book-window");
    const askRows = bookWin.locator('.mw-lr[data-side="ask"]');
    const bidRows = bookWin.locator('.mw-lr[data-side="bid"]');
    await expect(bookWin.getByTestId("price-ladder")).toBeVisible();
    await expect.poll(() => askRows.count()).toBeGreaterThan(4);
    await expect.poll(() => bidRows.count()).toBeGreaterThan(4);
    const baselineAsks = await askRows.count();
    const baselineBids = await bidRows.count();

    await activateWindow(page, /^체결/);
    const tradesWin = page.getByTestId("trades-window");
    await expect(tradesWin).toBeVisible();
    const baselineTradeBodyBox = await tradesWin.getByTestId("trade-body").boundingBox();
    expect(baselineTradeBodyBox).not.toBeNull();

    rejects.set(CODE, "not_collected");
    await page.reload();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await activateWindow(page, /^10호가/);
    await expect(bookWin.getByTestId("price-ladder")).toBeVisible();
    await expectNoticeMatchesSlotHeight(bookWin, "book-status-slot");
    await expect.poll(() => askRows.count()).toBe(baselineAsks);
    await expect.poll(() => bidRows.count()).toBe(baselineBids);

    await activateWindow(page, /^체결/);
    await expect(tradesWin.getByTestId("relay-limit-notice")).toBeVisible();
    const tradesNoticeH = (await tradesWin.getByTestId("relay-limit-notice").boundingBox())!.height;
    expect((await tradesWin.getByTestId("trades-status-slot").boundingBox())!.height).toBe(0);
    const limitedTradeBodyBox = await tradesWin.getByTestId("trade-body").boundingBox();
    expect(limitedTradeBodyBox).not.toBeNull();
    expect(Math.abs(baselineTradeBodyBox!.height - limitedTradeBodyBox!.height - tradesNoticeH)).toBeLessThanOrEqual(2);
  });

  test("과거 복기 중에는 호가·체결 창의 실시간 아님 안내를 숨기고 복기를 끄면 다시 보인다", async ({ page, scenario, hub, rejects }) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    rejects.set(CODE, "not_collected");
    marketWindows(scenario);
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const windows: LayoutWindow[] = [
      { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: { ...SETTINGS, visibleBars: 40 } },
      { id: "book", link: "a", kind: "book", symbol: CODE },
      { id: "trades", link: "a", kind: "trades", symbol: CODE },
    ];
    const root = {
      kind: "split",
      dir: "row",
      ratio: 0.56,
      first: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" },
      second: {
        kind: "split",
        dir: "col",
        ratio: 0.5,
        first: { kind: "group", id: "g2", tabs: ["book"], active: "book" },
        second: { kind: "group", id: "g3", tabs: ["trades"], active: "trades" },
      },
    };
    scenario.documents.saveLayout({
      ...layout,
      windows,
      placement: { v: 1, dock: { root, floats: [] }, canvas: null },
      revision: layout.revision + 1,
    });

    const barStart = at("09:00:00") / 1000;
    const bars: Bar[] = Array.from({ length: 12 }, (_, i) => ({
      t: barStart + i * 300,
      o: 71_000 + i * 50,
      h: 71_300 + i * 50,
      l: 70_900 + i * 50,
      c: 71_200 + i * 50,
      v: 1_000 + i * 10,
    }));
    scenario.reply((url) => url.pathname === "/api/bars", {
      body: { symbol: CODE, venue: "combined", period: "5m", bars, current: null, nextBefore: barStart - 300, seq: null },
    });

    const replayBookDay: BookReplayDay = {
      symbol: CODE,
      date: "20261109",
      coverage: "collected",
      previousClose: 70_000,
      covered: [[540, 560]],
      books: [
        { minute: 540, asks: [[71_500, 100]], bids: [[71_400, 200]], totalAsk: 1_200, totalBid: 2_400 },
      ],
      trades: [[540, 540 * 60 + 10, 71_500, 10]],
    };
    const replayTradesDay: BookReplayTradesDay = {
      symbol: CODE,
      date: "20261109",
      coverage: "collected",
      previousClose: 70_000,
      nxtEnabled: true,
      gaps: [],
      trades: [[541 * 60 + 5, 71_400, 100, 1, 1]],
    };
    seedBookReplay(scenario, CODE, [replayBookDay]);
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay`, { body: replayBookDay });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay/trades-day`, { body: replayTradesDay });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(installChartProbe);
    await openChart(page);
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect.poll(() => subscribes(hub, TRADES).length + subscribes(hub, BOOK).length).toBeGreaterThanOrEqual(1);

    const bookWindow = page.getByTestId("book-window");
    const tradesWindow = page.getByTestId("trades-window");
    const line = "실시간 아님 · 오늘 실시간 대상 종목이 아닙니다 · 처음 받은 값만 보입니다";
    await expect(bookWindow.getByTestId("relay-limit-notice")).toHaveText(line);
    await expect(tradesWindow.getByTestId("relay-limit-notice")).toHaveText(line);

    await chartReplayToggle(page).click();
    const pos = await page.evaluate((time) => {
      const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
      if (!probe) throw new Error("차트 좌표가 없습니다");
      const x = probe.chart.timeScale().timeToCoordinate(time);
      const box = probe.chart.chartElement().getBoundingClientRect();
      if (x === null || x < 0 || x > probe.chart.timeScale().width()) throw new Error("가리킬 봉이 화면 밖입니다");
      return { x: box.x + x, y: box.y + box.height * 0.55 };
    }, toChartTime(barStart));
    await page.mouse.move(pos.x, pos.y);

    await expect(bookWindow).toHaveAttribute("data-replay", "past");
    await expect(tradesWindow).toHaveAttribute("data-replay", "past");
    await expect(bookWindow.getByTestId("relay-limit-notice")).toHaveCount(0);
    await expect(tradesWindow.getByTestId("relay-limit-notice")).toHaveCount(0);

    await chartReplayToggle(page).click();
    await expect(bookWindow).not.toHaveAttribute("data-replay");
    await expect(tradesWindow).not.toHaveAttribute("data-replay");
    await expect(bookWindow.getByTestId("relay-limit-notice")).toHaveText(line);
    await expect(tradesWindow.getByTestId("relay-limit-notice")).toHaveText(line);
  });

  test("200종목 몫을 넘은 종목은 몫 초과 문구를 보이고 거절이 풀리면 사라진다", async ({ page, scenario, hub, rejects }) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    rejects.set(CODE, "subscription_limit");
    marketWindows(scenario);
    await showTab(page, /^체결/, "trades-window");
    await expect.poll(() => subscribes(hub, TRADES).length).toBe(1);
    await expect(page.getByTestId("trades-window").getByTestId("relay-limit-notice")).toHaveText("실시간 아님 · 실시간은 200종목까지입니다 · 처음 받은 값만 보입니다");

    rejects.delete(CODE);
    await page.reload();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await activateWindow(page, /^체결/);
    await expect.poll(() => subscribes(hub, TRADES).length).toBe(2);
    await expect(page.getByTestId("trades-window")).toBeVisible();
    await expect(page.getByTestId("relay-limit-notice")).toHaveCount(0);
  });

  test("거래소별 호가도 실시간이므로 제한 안내를 보이지 않는다", async ({ page, scenario, hub }) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    marketWindows(scenario);
    scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } });
    await showTab(page, /^10호가/, "book-window");
    await expect.poll(() => subscribes(hub, BOOK).length).toBe(1);
    await expect(page.getByTestId("relay-limit-notice")).toHaveCount(0);

    for (const [label, venue] of [["KRX", "krx"], ["NXT", "nxt"]] as const) {
      await pickDesktopVenue(page, label);
      await expect.poll(() => subscribes(hub, { ...BOOK, venue }).length).toBe(1);
      hub.push({ ...BOOK, venue }, { channel: "book", data: { atMs: at("10:00:05"), asks: [{ price: 71_500, quantity: 321 }], bids: [{ price: 71_400, quantity: 654 }], totalAskQuantity: venue === "krx" ? 4_321 : 1_234, totalBidQuantity: 8_765, expected: null } });
      await expect(page.getByTestId("book-total-ask")).toHaveText(venue === "krx" ? "4,321" : "1,234");
      await expect(page.getByTestId("relay-limit-notice")).toHaveCount(0);
    }
  });

  test("허브가 4029로 연결을 닫으면 15초 뒤 위 막대 경고가 상한을 알린다", async ({ page, context, scenario, hub }) => {
    await disableSharedWorker(context);
    hub.rejectConnectionLimit = true;
    scenario.publicMode.enable(PUBLIC_SESSION);
    marketWindows(scenario);
    await page.clock.install({ time: scenario.now });
    await showTab(page, /^체결/, "trades-window");
    await expect.poll(() => hub.connections.length).toBe(1);
    await page.clock.runFor(16_000);
    await expect(shellAlert(page)).toHaveText("실시간 멈춤");
    await expect(await openShellAlert(page)).toContainText("동시 연결 상한을 넘었습니다");
  });
  test.describe("장외 시간", () => {
    test.use({ clockStart: "20261109154500" });

    test("시간외 잔량은 키 없는 사용자에게도 보인다", async ({ page, scenario, hub }) => {
      scenario.publicMode.enable(PUBLIC_SESSION);
      const state = scenario.documents.uiState();
      scenario.documents.saveUiState({ ...state, venue: "krx", revision: state.revision + 1 });
      marketWindows(scenario);
      await page.clock.setFixedTime(new Date(scenario.now));
      await showTab(page, /^10호가/, "book-window");
      await expect.poll(() => subscribes(hub, { ...BOOK, venue: "krx" }).length).toBe(1);

      hub.push({ channel: "after_hours", venue: "combined", symbol: CODE }, { channel: "after_hours", data: { atMs: at("15:45:00"), totalAsk: 12_340, totalBid: 56_780 } });
      await expect(page.getByTestId("book-total-ask")).toHaveAttribute("data-source", "after-hours");
      await expect(page.getByTestId("relay-limit-notice")).toHaveCount(0);
      await expect(page.getByTestId("book-total-ask")).toHaveText("12,340");
      await expect(page.getByTestId("book-total-bid")).toHaveText("56,780");
    });
  });
});
