import type { Page } from "@playwright/test";
import type { FreshWallsPage } from "../src/api/generated/FreshWallsPage";
import type { MoveReasons } from "../src/api/generated/MoveReasons";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { ProgramSeriesPage } from "../src/api/generated/ProgramSeriesPage";
import type { QuoteTotalsPage } from "../src/api/generated/QuoteTotalsPage";
import type { VisitorAccess } from "../src/api/generated/contract/VisitorAccess";
import type { FeedFrame } from "../src/api/generated/contract/FeedFrame";
import { VI_STREAM_SYMBOL } from "../src/feed/frame";
import type { StreamRef } from "../src/feed/protocol";
import { chartReplayBar } from "./book-replay-seed";
import { chartHead, chartPriceRow, chartSymbol } from "./chart-head";
import { installChartProbe } from "./chart-probe";
import { disableSharedWorker, FakeFeedHub, showFeedHubMeta } from "./fixtures/feed-hub";
import { isPublicHomeRead, isVisitorRead } from "./fixtures/public-mode-data";
import { rankingRows, serveRankings } from "./fixtures/ranking-data";
import { historyDay, serveMoveReasonHistory, tradingDates } from "./move-reason-data";
import { canvasWindow, chartFrame, chartPeriods, DEFAULT_LAYOUT_ID, expect, openChart, pickChartPeriod, reloadChart, shellAlert, test as base, windowHeaderById, type Scenario } from "./harness";
import { addInput, closeAdd, kindOption, openAdd, switchOn } from "./indicator-ui";
import { at as replayAt, hoverCollectedBar, seedReplayScenario } from "./replay-tick-fixture";
import { dragHeadTo, headSymbol } from "./window-grab";

const SAMSUNG = "005930";
const HYNIX = "000660";
const FIRE = "000810";
const WINDOW_IDS = ["cell-0", "cell-1", "book", "trades", "program", "ranking"] as const;
const SESSION = { provider: "google" as const, createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const at = (clock: string): number => Date.parse(`2026-11-09T${clock}+09:00`);

const test = base.extend<{ hub: FakeFeedHub }>({
  hub: async ({ context }, use) => {
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await hub.routeApi(context);
    await use(hub);
    await hub.close();
  },
});

const symbolOf = (url: URL): string => decodeURIComponent(url.pathname.split("/")[3] ?? "");
const symbolRead = (name: string) => (url: URL) => new RegExp(`^/api/symbols/[^/]+/${name}$`).test(url.pathname);

const bookOf = (symbol: string): OrderBook => ({
  symbol,
  asks: Array.from({ length: 10 }, (_, i) => ({ price: 193_600 + 100 * i, quantity: 1_000 + i })),
  bids: Array.from({ length: 10 }, (_, i) => ({ price: 193_500 - 100 * i, quantity: 2_000 + i })),
  totalAskQuantity: 12_345,
  totalBidQuantity: 23_456,
  afterHoursAskQuantity: null,
  afterHoursBidQuantity: null,
  bookTime: null,
  expected: null,
});

function serveMarket(scenario: Scenario): void {
  serveRankings(scenario);
  scenario.on(symbolRead("order-book"), (request) => ({ body: bookOf(symbolOf(new URL(request.url()))) }));
  scenario.on(symbolRead("trades"), (request) => ({ body: { symbol: symbolOf(new URL(request.url())), venue: "combined", trades: [{ time: "10:00:02", price: 193_500, quantity: 15, exchange: "krx" }], skippedRows: 0 } }));
  scenario.on(symbolRead("program-trades"), (request) => ({ body: { symbol: symbolOf(new URL(request.url())), points: [{ time: "09:30:00", price: 193_500, buyQuantity: 100, sellQuantity: 60, netQuantity: 40, buyAmount: 0, sellAmount: 0, netAmount: 0 }], skippedRows: 0 } }));
}

function serveMinuteSeries(scenario: Scenario): void {
  const bars = (symbol: string) => {
    const page = scenario.market.page({ symbol, period: "15m", venue: "combined" });
    return page.current ? [...page.bars, page.current] : page.bars;
  };
  scenario.on(symbolRead("quote-totals"), (request) => {
    const symbol = symbolOf(new URL(request.url()));
    const points = bars(symbol).map((bar) => ({ t: bar.t, ask: 61_000, bid: 110_000, askWon: 12_300_000_000, bidWon: 22_100_000_000, askBandWon: 4_000_000_000, bidBandWon: 6_000_000_000, askSpanPpm: 5_000, bidSpanPpm: 5_000 }));
    return { body: { available: true, venue: "combined", days: [{ date: "2026-11-09", state: "closed" }], points } satisfies QuoteTotalsPage };
  });
  scenario.on(symbolRead("program-series"), (request) => {
    const symbol = symbolOf(new URL(request.url()));
    const points = bars(symbol).map((bar) => ({ t: bar.t, netBuyAmountMillionWon: 240, netBuyQty: 3_000, buyAmountMillionWon: 500, sellAmountMillionWon: 260, programSharePct: 12 }));
    return { body: { symbol, period: "15m", state: "ready", points } satisfies ProgramSeriesPage };
  });
}

async function visit(page: Page, scenario: Scenario, access: VisitorAccess, address = "/chart"): Promise<void> {
  scenario.publicMode.enable(null);
  scenario.publicMode.visitorAccess = access;
  serveMarket(scenario);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openChart(page, address);
}

const pathsOf = (scenario: Scenario) => scenario.requests.map((request) => new URL(request.url()).pathname);
const documentRequests = (scenario: Scenario) => pathsOf(scenario).filter((path) => path.startsWith("/v1/documents"));
const loginDialog = (page: Page) => page.getByRole("dialog", { name: "로그인", exact: true });
const loginButton = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "로그인", exact: true });

const SESSION_PATHS = new Set(["/api/server-mode", "/v1/session", "/v1/login-methods", "/v1/visitor-tickets"]);

function closedReads(scenario: Scenario, access: VisitorAccess): string[] {
  return scenario.requests.flatMap((request) => {
    const url = new URL(request.url());
    if (SESSION_PATHS.has(url.pathname) || isPublicHomeRead(request.method(), url) || isVisitorRead(request.method(), url, access)) return [];
    return [`${request.method()} ${url.pathname}`];
  });
}

async function typeSymbol(page: Page, code: string): Promise<void> {
  await page.keyboard.type(code);
  await expect(page.getByRole("option").filter({ hasText: code }).first()).toBeVisible();
  await page.keyboard.press("Enter");
}

async function viewSymbol(page: Page, code: string): Promise<void> {
  await chartHead(page, 1).locator("[data-inline-symbol-trigger]").click();
  await typeSymbol(page, code);
}

test("등급이 꺼진 서버에서는 로그인하지 않은 /chart가 첫 화면으로 가고 방문자 요청이 없다", async ({ page, scenario, hub }) => {
  scenario.publicMode.enable(null);
  await page.goto("/chart?symbol=000660");

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  expect(documentRequests(scenario)).toEqual([]);
  expect(pathsOf(scenario)).not.toContain("/v1/visitor-tickets");
  expect(hub.connections).toHaveLength(0);
});

test("열린 등급의 /chart는 일봉·15분봉·10호가·체결·프로그램 체결·순위를 정해진 자리에 연다", async ({ page, scenario, hub }, testInfo) => {
  serveMinuteSeries(scenario);
  await visit(page, scenario, "realtime");
  await expect(page).toHaveURL(/\/chart/);
  for (const id of WINDOW_IDS) await expect(canvasWindow(page, id)).toBeVisible();
  await expect(page.locator("[data-canvas-window]")).toHaveCount(WINDOW_IDS.length);
  await expect.poll(() => hub.messages().length).toBeGreaterThan(0);

  const box = async (id: (typeof WINDOW_IDS)[number]) => (await canvasWindow(page, id).boundingBox())!;
  const [daily, minute, book, trades, program, ranking] = await Promise.all([box("cell-0"), box("cell-1"), box("book"), box("trades"), box("program"), box("ranking")]);
  expect(minute.y).toBeGreaterThanOrEqual(daily.y + daily.height);
  expect(book.x).toBeGreaterThanOrEqual(daily.x + daily.width);
  expect(trades.y).toBeGreaterThanOrEqual(book.y + book.height);
  expect(program.x).toBeGreaterThanOrEqual(trades.x + trades.width);
  expect(program.y).toBe(trades.y);
  expect(ranking.x).toBeGreaterThanOrEqual(program.x + program.width);
  expect(ranking.x).toBeGreaterThanOrEqual(book.x + book.width);

  const left = daily.x;
  const width = ranking.x + ranking.width - left;
  const share = (from: number, to: number) => Math.round(((to - from) / width) * 1000) / 10;
  const columns = [share(left, book.x), share(book.x, ranking.x), share(ranking.x, left + width)];
  const rows = [daily.height, minute.height].map((height) => Math.round((height / (daily.height + minute.height)) * 1000) / 10);
  expect([Math.round(width), Math.round(ranking.height)]).toEqual([1920 - 116, 1080 - 76]);
  expect(columns[0]).toBeGreaterThan(52);
  expect(columns[1]).toBeGreaterThan(19);
  expect(columns[1]).toBeLessThan(26);
  expect(columns[2]).toBeGreaterThan(19);
  expect(rows[0]).toBeGreaterThan(43);
  expect(rows[0]).toBeLessThan(47);
  await expect(page.getByTestId("ranking-row").first()).toBeVisible();
  await expect(page.getByTestId("trade-row").first()).toBeVisible();
  await expect(page.getByTestId("program-row").first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("signed-out-1920.png") });
});

test("실시간 등급 방문자의 10호가에 VI가 보인다", async ({ page, scenario, hub }) => {
  await visit(page, scenario, "realtime");
  await expect.poll(() => hub.messages().some((message) => message.type === "subscribe" && message.channel === "vi")).toBe(true);

  hub.push({ channel: "vi", venue: "combined", symbol: VI_STREAM_SYMBOL }, {
    channel: "vi",
    data: { reset: true, rows: [{ code: SAMSUNG, market: "krx", active: true, direction: "up", triggerPrice: 193_600, base: 176_000, triggeredAtMs: at("10:00:01"), releasedAtMs: null }] },
  });

  await expect(canvasWindow(page, "book").getByText("상승 VI")).toBeVisible();
});

test("종목을 지정한 차트 주소는 그 종목으로 모든 창을 연다", async ({ page, scenario, hub }) => {
  await visit(page, scenario, "realtime", "/chart?symbol=000660&period=D");

  await expect(chartSymbol(page, 1)).toContainText("SK하이닉스");
  await expect(chartSymbol(page, 2)).toContainText("SK하이닉스");
  for (const id of ["book", "trades", "program"]) await expect(headSymbol(page, id)).toHaveText("SK하이닉스");
  await expect.poll(() => hub.messages().some((message) => message.channel === "book" && message.symbol === HYNIX)).toBe(true);
});

test("15분봉에는 거래량·총잔량·프로그램 수급이 켜져 있고 받은 자료를 그린다", async ({ page, scenario, hub }) => {
  serveMinuteSeries(scenario);
  await visit(page, scenario, "charts");

  const row = (name: string) => chartFrame(page, 2).locator("[data-indicator-row]").filter({ hasText: name }).locator("[data-indicator-values]");
  await expect(chartFrame(page, 2).locator("[data-indicator-row]").filter({ hasText: "거래량" })).toHaveCount(1);
  await expect(row("총잔량")).toHaveText("−5만호가비0.55배");
  await expect(row("프로그램 수급")).toContainText("억");
  expect(hub.connections).toHaveLength(0);
});

test("순위에서 종목을 누르면 같은 연동 그룹의 모든 창이 그 종목으로 바뀐다", async ({ page, scenario, hub }) => {
  await visit(page, scenario, "realtime");
  const picked = rankingRows(3)[1]!;

  await page.getByTestId("ranking-row").filter({ hasText: picked.name }).first().click();

  await expect(chartSymbol(page, 1)).toContainText(picked.name);
  await expect(chartSymbol(page, 2)).toContainText(picked.name);
  for (const id of ["book", "trades", "program"]) await expect(headSymbol(page, id)).toHaveText(picked.name);
  await expect(loginDialog(page)).toHaveCount(0);
  await expect.poll(() => hub.messages().some((message) => message.type === "subscribe" && message.symbol === picked.code)).toBe(true);
});

test("창 자리·봉 간격·지표·종목을 바꿔도 계정 문서 요청이 없고 새로고침하면 그대로다", async ({ page, scenario }) => {
  await visit(page, scenario, "charts");
  const ranking = canvasWindow(page, "ranking");
  const before = (await ranking.boundingBox())!;
  await dragHeadTo(page, windowHeaderById(page, "ranking"), { x: before.x - 300, y: before.y + 200 });
  await expect.poll(async () => (await ranking.boundingBox())!.x).toBeLessThan(before.x - 100);
  const moved = (await ranking.boundingBox())!;
  await chartPeriods(page, 1).getByRole("button", { name: "주", exact: true }).click();
  const dialog = await openAdd(page);
  await dialog.getByRole("option", { name: "RSI", exact: true }).click();
  await page.keyboard.press("Escape");
  const rsi = chartFrame(page, 1).locator("[data-indicator-row]").filter({ hasText: "RSI" });
  await expect(rsi).toHaveCount(1);
  await viewSymbol(page, HYNIX);
  await expect(chartSymbol(page, 2)).toContainText("SK하이닉스");

  await reloadChart(page);

  await expect(chartPeriods(page, 1).getByRole("button", { name: "주", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(chartSymbol(page, 1)).toContainText("SK하이닉스");
  await expect(rsi).toHaveCount(1);
  expect(Math.abs((await ranking.boundingBox())!.x - moved.x)).toBeLessThan(2);
  await expect(shellAlert(page)).toHaveCount(0);
  expect(documentRequests(scenario)).toEqual([]);
});

for (const access of ["charts", "realtime"] as const) {
  test(`${access} 등급의 처음 화면은 방문자에게 열린 조회만 보낸다`, async ({ page, scenario, hub }) => {
    serveMinuteSeries(scenario);
    await visit(page, scenario, access);
    await expect(page.getByTestId("ranking-row").first()).toBeVisible();
    await expect(chartPriceRow(page, 2)).toBeVisible();
    if (access === "realtime") await expect.poll(() => hub.messages().length).toBeGreaterThan(3);

    expect(closedReads(scenario, access)).toEqual([]);
  });
}

test("차트만 연 등급은 허브에 붙지 않고 10호가·체결·프로그램 체결에 로그인 안내를 보인다", async ({ page, scenario, hub }) => {
  await visit(page, scenario, "charts");
  await expect(page.getByTestId("ranking-row").first()).toBeVisible();

  for (const id of ["book", "trades", "program"]) await expect(canvasWindow(page, id)).toContainText("로그인하면 실시간으로 볼 수 있습니다");
  expect(closedReads(scenario, "charts")).toEqual([]);
  expect(pathsOf(scenario)).not.toContain("/v1/visitor-tickets");
  expect(hub.connections).toHaveLength(0);

  await canvasWindow(page, "book").getByRole("button", { name: "로그인", exact: true }).click();
  await expect(loginDialog(page)).toBeVisible();
});

test("연동 그룹을 나눠 세 종목을 함께 열어도 로그인 창 없이 모두 실시간으로 바뀐다", async ({ page, scenario, hub }) => {
  await visit(page, scenario, "realtime");
  const linkTo = async (id: string, color: RegExp) => {
    await canvasWindow(page, id).locator(".link-dot").click();
    await page.getByRole("menu", { name: "연동 그룹" }).getByRole("menuitemradio", { name: color }).click();
    await expect(page.getByRole("menu", { name: "연동 그룹" })).toHaveCount(0);
  };
  await linkTo("cell-1", /^2 /);
  await chartHead(page, 2).locator("[data-inline-symbol-trigger]").click();
  await typeSymbol(page, HYNIX);
  await linkTo("book", /^3 /);
  await headSymbol(page, "book").click();
  await typeSymbol(page, FIRE);
  await expect(chartSymbol(page, 1)).toContainText("삼성전자");
  await expect(chartSymbol(page, 2)).toContainText("SK하이닉스");
  await expect(headSymbol(page, "book")).toHaveText("삼성화재");

  const stream = (channel: StreamRef["channel"], symbol: string): StreamRef => ({ channel, venue: "combined", symbol });
  const subscribed = (ref: StreamRef) => hub.open().some((connection) => connection.streams.has(`${ref.channel}|${ref.venue}|${ref.symbol}`));
  const minute: FeedFrame["body"] = { channel: "bars", data: { coveredFromMs: at("09:00:00"), bars: [{ startMs: at("10:00:00"), open: 700_000, high: 777_000, low: 700_000, close: 777_000, volume: 10 }] } };
  for (const ref of [stream("trades", SAMSUNG), stream("bars", HYNIX), stream("book", FIRE)]) await expect.poll(() => subscribed(ref)).toBe(true);
  hub.push(stream("trades", SAMSUNG), { channel: "trades", data: [{ atMs: at("10:00:05"), price: 194_400, quantity: 5, side: "buy", venue: "krx" }] });
  hub.push(stream("bars", HYNIX), minute);
  hub.push(stream("book", FIRE), { channel: "book", data: { atMs: at("10:00:05"), asks: [{ price: 193_600, quantity: 1 }], bids: [{ price: 193_500, quantity: 1 }], totalAskQuantity: 4_321, totalBidQuantity: 8_765, expected: null } });

  await expect(page.getByTestId("trade-row").first()).toContainText("194,400");
  await expect(chartPriceRow(page, 2)).toContainText("777,000");
  await expect(page.getByTestId("book-total-ask")).toHaveText("4,321");
  await expect(loginDialog(page)).toHaveCount(0);
  expect(hub.open()).toHaveLength(1);
  expect(hub.bindings).toHaveLength(0);
});

test("방문자 상한에 걸리면 받은 값은 남고 상태 줄에 방문자 많음과 로그인 단추가 보인다", async ({ page, context, scenario, hub }) => {
  hub.rejectConnectionLimit = true;
  await disableSharedWorker(context);
  await page.clock.install({ time: scenario.now });
  await visit(page, scenario, "realtime");

  const status = page.locator("footer.status-bar");
  await page.clock.runFor(16_000);
  await expect(status).toContainText("실시간 멈춤 · 방문자 많음");
  await expect(page.getByTestId("book-total-ask")).toHaveText("12,345");
  await expect(page.getByTestId("trade-row").first()).toContainText("193,500");
  await expect(shellAlert(page)).toHaveCount(0);
  await expect(page.getByText("다른 탭을 닫으면")).toHaveCount(0);
  await status.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(loginDialog(page)).toBeVisible();
});

test("방문자 탭이 남아 있어도 로그인한 탭은 방문자 연결을 쓰지 않고 자기 입장권으로 붙는다", async ({ page, context, scenario, hub }) => {
  await visit(page, scenario, "realtime");
  await expect.poll(() => hub.open().length).toBe(1);

  scenario.publicMode.session = SESSION;
  const member = await context.newPage();
  await member.setViewportSize({ width: 1920, height: 1080 });
  await openChart(member, "/chart");

  await expect.poll(() => hub.open().map((connection) => connection.ticket.replace(/-\d+$/, "")).sort()).toEqual(["rt-ticket", "visitor-ticket"]);
});

test("휴대폰 폭의 방문자는 /chart에서 첫 화면으로 가고 창 폭을 휴대폰으로 줄여도 첫 화면이 열린다", async ({ page, scenario, hub }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await visit(page, scenario, "realtime");
  await expect(page.getByTestId("ranking-row").first()).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "오늘 돈은 어디로 갔을까요" })).toBeVisible();
  await page.goto("/chart?symbol=000660");

  await expect(page).toHaveURL(/\/$/);
  expect(errors).toEqual([]);
  expect(hub.bindings).toEqual([]);
});

test("방문자는 작업 화면에서 시장으로 갔다가 순위의 종목으로 다시 차트를 연다", async ({ page, scenario }) => {
  await visit(page, scenario, "charts");
  await page.getByRole("link", { name: "retrading" }).click();
  await expect(page).toHaveURL(/\/$/);
  const picked = rankingRows(3)[1]!;

  await page.locator("[data-section='ranking']").getByText(picked.name, { exact: true }).click();

  await expect(page).toHaveURL(/\/chart/);
  await expect(chartSymbol(page, 1)).toContainText(picked.name);
  await expect(page.locator("[data-canvas-window]")).toHaveCount(WINDOW_IDS.length);
});

test("등급이 꺼진 서버의 로그아웃 시장 순위는 종목을 눌러도 차트로 가지 않는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  serveMarket(scenario);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const picked = rankingRows(3)[1]!;

  await page.locator("[data-section='ranking']").getByText(picked.name, { exact: true }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
});

const addWindow = (name: string) => async (page: Page) => {
  await page.keyboard.press("/");
  const search = page.getByRole("dialog", { name: "종목 검색" });
  await search.getByRole("combobox", { name: "종목 검색" }).fill(name);
  await search.getByRole("option", { name: new RegExp(name) }).first().click();
};

const MEMBER_ACTIONS: readonly (readonly [string, (page: Page) => Promise<void>])[] = [
  ["관심종목 창", addWindow("관심종목")],
  ["조건검색 창", addWindow("조건검색")],
  ["호가주문 창", addWindow("호가주문")],
  ["일반주문 창", addWindow("일반주문")],
  ["레이아웃 펼쳐 보기", (page) => page.getByRole("button", { name: /^레이아웃:/ }).click()],
  ["레이아웃 저장 단축키", (page) => page.keyboard.press("Control+s")],
  ["그리기 도구", (page) => page.getByRole("button", { name: "추세선 고정 도구", exact: true }).click()],
  ["호가 복기", async (page) => {
    await chartFrame(page, 2).hover();
    await chartFrame(page, 2).getByRole("button", { name: "호가 복기" }).click();
  }],
];

test("방문자의 옆 막대에는 로그인 없이 들어갈 수 있는 메뉴만 있다", async ({ page, scenario }) => {
  await visit(page, scenario, "charts");
  const rail = page.getByRole("navigation", { name: "옆 막대" });
  await expect(rail.getByRole("button", { name: /지표 코드/ })).toBeVisible();
  await expect(rail.getByRole("button", { name: /^레이아웃:/ })).toBeVisible();
  await expect(rail.getByRole("link")).toHaveText(["시장"]);
  await expect(rail.getByRole("button", { name: "채팅" })).toHaveCount(0);

  await rail.getByRole("link", { name: "시장" }).click();
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await expect(rail.getByRole("link")).toHaveText(["시장", "차트"]);
  await rail.getByRole("link", { name: "차트" }).click();
  await expect(page).toHaveURL(/\/chart/);
  await expect(page.locator("[data-canvas-window]")).toHaveCount(WINDOW_IDS.length);
});

for (const [name, act] of MEMBER_ACTIONS) {
  test(`방문자가 ${name}을 고르면 로그인 창이 뜨고 작업 화면은 그대로다`, async ({ page, scenario }) => {
    await visit(page, scenario, "charts");
    await expect(page.getByTestId("ranking-row").first()).toBeVisible();

    await act(page);

    await expect(loginDialog(page)).toBeVisible();
    await expect(page.locator("[data-canvas-window]")).toHaveCount(WINDOW_IDS.length);
    await expect(page).toHaveURL(/\/chart/);
  });
}

test("실시간 등급 방문자는 로그인 없이 호가 복기를 켜고 지난 시각의 호가와 체결을 재생한다", async ({ page, scenario, hub }) => {
  await page.addInitScript(installChartProbe);
  seedReplayScenario(scenario);
  await visit(page, scenario, "realtime", "/chart?symbol=005930");
  await expect(page.getByTestId("ranking-row").first()).toBeVisible();
  await expect.poll(() => hub.messages().length).toBeGreaterThan(3);
  await pickChartPeriod(page, "1분", 2);
  await chartFrame(page, 2).hover();
  await chartFrame(page, 2).getByRole("button", { name: "호가 복기" }).click();

  const bar = chartReplayBar(page);
  await expect(bar).toHaveAttribute("data-mode", "explore");
  await hoverCollectedBar(page, replayAt(9, 2), 2);
  await expect(bar.getByTestId("tick-replay-play")).toBeEnabled();
  await page.keyboard.press("Space");

  await expect(bar).toHaveAttribute("data-mode", "tick");
  await expect(canvasWindow(page, "book")).toContainText("71,400");
  await expect.poll(() => pathsOf(scenario).some((path) => path.endsWith("/book-replay/span"))).toBe(true);
  await expect(loginDialog(page)).toHaveCount(0);
  expect(closedReads(scenario, "realtime")).toEqual([]);
  expect(documentRequests(scenario)).toEqual([]);
});

test("방문자가 외국계 지표를 켜도 거래원 구독과 닫힌 조회를 보내지 않는다", async ({ page, scenario, hub }) => {
  await visit(page, scenario, "realtime");
  await expect(page.getByTestId("ranking-row").first()).toBeVisible();
  await chartFrame(page, 2).click({ position: { x: 300, y: 200 } });
  await switchOn(page, "외국계 추정 순매수");
  await closeAdd(page);

  await expect.poll(() => pathsOf(scenario).some((path) => path.endsWith("/foreign-broker-series"))).toBe(true);
  await expect.poll(() => hub.messages().some((message) => message.channel === "trades")).toBe(true);
  expect(hub.messages().filter((message) => message.channel === "brokers")).toEqual([]);
  expect(closedReads(scenario, "realtime")).toEqual([]);
});

test("차트만 연 등급에서 호가 지표를 켜면 로그인 창이 뜨고 호가 조회는 나가지 않는다", async ({ page, scenario }) => {
  await visit(page, scenario, "charts");
  await expect(page.getByTestId("ranking-row").first()).toBeVisible();
  await openAdd(page);
  await addInput(page).fill("새 호가 벽");
  await kindOption(page, "새 호가 벽").click();

  await expect(loginDialog(page)).toBeVisible();
  expect(closedReads(scenario, "charts")).toEqual([]);
});

test("등락 이유 뱃지와 문구는 로그인 없이 보이고 뉴스를 열면 로그인 창이 뜬다", async ({ page, scenario }) => {
  const since = Date.parse("2026-11-09T09:41:00+09:00") / 1000;
  scenario.on(symbolRead("move-reason"), (request) => ({
    body: { symbol: symbolOf(new URL(request.url())), direction: "up", items: [{ since, detail: { kind: "news", reason: "HBM 공급 계약", press: "이데일리", articleTime: "09:40:00", title: "[특징주] HBM 공급 계약에 강세" } }] } satisfies MoveReasons,
  }));
  await visit(page, scenario, "charts");

  const badge = chartHead(page, 1).getByTestId("move-reason-badge");
  await expect(badge).toHaveText("왜 올랐지?");
  await badge.click();
  await expect(page.getByRole("dialog", { name: "오른 이유" })).toContainText("HBM 공급 계약");
  await expect(loginDialog(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await addWindow("뉴스")(page);
  await expect(loginDialog(page)).toBeVisible();
  expect(pathsOf(scenario).filter((path) => path.startsWith("/api/news"))).toEqual([]);
});

test("지난 등락 이유도 로그인 없이 보인다", async ({ page, scenario }) => {
  const [date] = tradingDates(scenario, "005930", 1);
  serveMoveReasonHistory(scenario, [historyDay(date!, "down", "지난 증자 결정")]);
  await visit(page, scenario, "charts");

  await page.locator("[data-inline-symbol-trigger]").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "지난 이유" }).click();

  await expect(page.getByTestId("move-reason-day")).toContainText(["지난 증자 결정"]);
  await expect(loginDialog(page)).toHaveCount(0);
});

async function logIn(page: Page, scenario: Scenario): Promise<void> {
  await loginButton(page).click();
  await loginDialog(page).getByRole("button", { name: "Google로 로그인" }).click();
  await page.waitForURL(/\/v1\/session\/google\/start/);
  scenario.publicMode.session = SESSION;
  await page.goto("/");
}

test("레이아웃이 없는 계정으로 로그인하면 보던 종목으로 돌아와 방문자 배치를 이어 저장한다", async ({ page, scenario }) => {
  scenario.publicMode.documents.omitLayouts();
  await visit(page, scenario, "charts");
  await viewSymbol(page, HYNIX);
  await expect(chartSymbol(page, 2)).toContainText("SK하이닉스");

  await logIn(page, scenario);

  await expect(page).toHaveURL(/\/chart/);
  await expect(chartSymbol(page, 1)).toContainText("SK하이닉스");
  for (const id of WINDOW_IDS) await expect(canvasWindow(page, id)).toBeVisible();
  await expect.poll(() => (scenario.publicMode.documents.body("layouts", DEFAULT_LAYOUT_ID) as { windows?: unknown[] } | undefined)?.windows?.length).toBe(WINDOW_IDS.length);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("vv.visitor.workspace"))).toBeNull();
});

test("레이아웃이 있는 계정으로 로그인하면 자기 레이아웃이 열리고 활성 차트만 보던 종목이 된다", async ({ page, scenario }) => {
  await visit(page, scenario, "charts");
  await viewSymbol(page, HYNIX);
  await expect(chartSymbol(page, 2)).toContainText("SK하이닉스");

  await logIn(page, scenario);

  await expect(page).toHaveURL(/\/chart/);
  await expect(chartSymbol(page, 1)).toContainText("SK하이닉스");
  await expect(canvasWindow(page, "watchlist")).toBeVisible();
  await expect(canvasWindow(page, "book")).toHaveCount(0);
  await expect(canvasWindow(page, "ranking")).toHaveCount(0);
});

test("로그아웃 시장 화면의 순위에서 종목을 누르면 그 종목의 차트가 열린다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  scenario.publicMode.visitorAccess = "charts";
  serveMarket(scenario);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const picked = rankingRows(3)[1]!;

  await page.locator("[data-section='ranking']").getByText(picked.name, { exact: true }).click();

  await expect(page).toHaveURL(/\/chart/);
  await expect(chartSymbol(page, 1)).toContainText(picked.name);
});

test("처음 화면을 열고 종목을 10번 바꾸는 동안 조회가 방문자 한도 안이다", async ({ page, context, scenario, hub }) => {
  const seen: { at: number; path: string }[] = [];
  context.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/") && pathname !== "/api/server-mode") seen.push({ at: Date.now(), path: pathname });
  });
  serveMinuteSeries(scenario);
  const listed = new Map(rankingRows(11).map((row) => [row.code, row.name]));
  scenario.on((url) => /^\/api\/symbols\/[^/]+$/.test(url.pathname), (request) => {
    const code = symbolOf(new URL(request.url()));
    return { body: { code, name: listed.get(code) ?? code, kind: "common", market: "kospi", nxtEnabled: true } };
  });
  const startedAt = Date.now();
  await visit(page, scenario, "realtime");
  await expect(page.getByTestId("ranking-row").first()).toBeVisible();

  for (const row of rankingRows(11).slice(1, 11)) {
    await page.getByTestId("ranking-row").filter({ has: page.getByText(row.name, { exact: true }) }).click();
    await expect(headSymbol(page, "book")).toHaveText(row.name);
    await expect.poll(() => seen.some((request) => request.path === `/api/symbols/${row.code}/program-trades`)).toBe(true);
  }

  const operator = /^\/api\/(bars|bars\/jump|quotes|symbols\/[^/]+\/(program-series|day-summary|krx-close|fundamentals|order-book|trades|trades\/older|program-trades|investor-net-shares))$/;
  const lowestTokens = (requests: typeof seen, perSecond: number, burst: number) => {
    let tokens = burst;
    let lowest = burst;
    let last = startedAt;
    for (const request of requests) {
      tokens = Math.min(burst, tokens + ((request.at - last) / 1000) * perSecond) - 1;
      last = request.at;
      lowest = Math.min(lowest, tokens);
    }
    return lowest;
  };
  expect(lowestTokens(seen.filter((request) => operator.test(request.path)), 10, 150)).toBeGreaterThan(0);
  expect(lowestTokens(seen.filter((request) => !operator.test(request.path)), 15, 150)).toBeGreaterThan(0);
  expect(hub.open()).toHaveLength(1);
});

test("로그아웃 시장의 등락 분포에서 누른 종목의 차트가 열린다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  scenario.publicMode.visitorAccess = "charts";
  serveMarket(scenario);
  scenario.on((url) => /^\/api\/symbols\/[^/]+$/.test(url.pathname), (request) => {
    const code = symbolOf(new URL(request.url()));
    return { body: { code, name: code === SAMSUNG ? "삼성전자" : `분포 ${code}`, kind: "common", market: "kospi", nxtEnabled: true } };
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await page.locator("[data-section='breadth']").scrollIntoViewIfNeeded();
  const canvas = page.locator("canvas.home-swarm");
  await expect(canvas).toHaveAttribute("data-settled", "true", { timeout: 15_000 });
  const box = (await canvas.boundingBox())!;
  let picked = "";
  search: for (let y = 6; y < box.height; y += 8) {
    for (let x = 6; x < box.width; x += 10) {
      await page.mouse.move(box.x + x, box.y + y);
      if ((await canvas.getAttribute("data-hot")) !== "true") continue;
      picked = await canvas.locator("xpath=following-sibling::*[1]").innerText();
      if (picked.includes("삼성전자")) continue;
      await page.mouse.click(box.x + x, box.y + y);
      break search;
    }
  }

  await expect(page).toHaveURL(/\/chart/);
  await expect(page.getByTestId("ranking-row").first()).toBeVisible();
  expect(picked).not.toBe("");
  await expect(chartSymbol(page, 1)).toContainText("분포 ");
});

test("연동 그룹을 나눈 방문자 배치를 새 계정이 그대로 이어받는다", async ({ page, scenario }) => {
  scenario.publicMode.documents.omitLayouts();
  await visit(page, scenario, "charts");
  await canvasWindow(page, "cell-1").locator(".link-dot").click();
  await page.getByRole("menu", { name: "연동 그룹" }).getByRole("menuitemradio", { name: /^2 / }).click();
  await chartHead(page, 2).locator("[data-inline-symbol-trigger]").click();
  await typeSymbol(page, HYNIX);
  await expect(chartSymbol(page, 1)).toContainText("삼성전자");
  await expect(chartSymbol(page, 2)).toContainText("SK하이닉스");

  await logIn(page, scenario);

  await expect(page).toHaveURL(/\/chart$/);
  await expect(chartSymbol(page, 2)).toContainText("SK하이닉스");
  await expect(chartSymbol(page, 1)).toContainText("삼성전자");
});

test("실시간에서 켠 호가 지표가 남아도 차트만 연 등급은 닫힌 조회를 보내지 않는다", async ({ page, scenario }) => {
  scenario.on(symbolRead("fresh-walls"), (request) => {
    const url = new URL(request.url());
    return { body: { symbol: symbolOf(url), date: url.searchParams.get("date") ?? "", source: "store", windowMs: 600_000, walls: [] } satisfies FreshWallsPage };
  });
  await visit(page, scenario, "realtime");
  await expect(page.getByTestId("ranking-row").first()).toBeVisible();
  await chartFrame(page, 2).click({ position: { x: 300, y: 200 } });
  await switchOn(page, "새 호가 벽");
  await switchOn(page, "호가 잔량 히트맵");
  await closeAdd(page);
  await expect.poll(() => pathsOf(scenario).some((path) => path.endsWith("/fresh-walls"))).toBe(true);

  scenario.publicMode.visitorAccess = "charts";
  scenario.requests.length = 0;
  await reloadChart(page);

  await expect(chartFrame(page, 2).locator("[data-indicator-row]").filter({ hasText: "새 호가 벽" })).toContainText("로그인 필요");
  expect(closedReads(scenario, "charts")).toEqual([]);
});

const ACCESS_WATCH_MS = 30_000;
const LOGIN_NOTICE = "로그인하면 실시간으로 볼 수 있습니다";

const rankingLogosRead = (url: URL) => url.pathname === "/api/symbol-logos" && (url.searchParams.get("symbols") ?? "").split(",").includes(HYNIX);

async function visitLive(page: Page, scenario: Scenario, hub: FakeFeedHub): Promise<void> {
  await page.clock.install({ time: scenario.now });
  await Promise.all([page.waitForRequest((request) => rankingLogosRead(new URL(request.url()))), visit(page, scenario, "realtime")]);
  await expect(page.getByTestId("ranking-row").first()).toBeVisible();
  await expect.poll(() => hub.open().length).toBe(1);
}

async function passAccessWatch(page: Page): Promise<void> {
  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/server-mode");
  await page.clock.fastForward(ACCESS_WATCH_MS);
  await (await answered).finished();
}

async function changeAccessWithinMinute(page: Page, scenario: Scenario, access: VisitorAccess): Promise<void> {
  scenario.publicMode.visitorAccess = access;
  await passAccessWatch(page);
  await passAccessWatch(page);
}

async function expectNoClosedReads(page: Page, scenario: Scenario, hub: FakeFeedHub, access: VisitorAccess): Promise<void> {
  scenario.requests.length = 0;
  for (let watch = 0; watch < 2; watch += 1) {
    await page.clock.fastForward(20_000);
    await passAccessWatch(page);
  }
  expect(closedReads(scenario, access)).toEqual([]);
  expect(pathsOf(scenario)).not.toContain("/v1/visitor-tickets");
  expect(hub.open()).toHaveLength(0);
}

test("열린 화면은 범위를 차트만으로 낮추면 60초 안에 로그인 안내를 보이고 허브를 끊고, 다시 올리면 다시 잇는다", async ({ page, scenario, hub }) => {
  scenario.on(symbolRead("fresh-walls"), (request) => {
    const url = new URL(request.url());
    return { body: { symbol: symbolOf(url), date: url.searchParams.get("date") ?? "", source: "store", windowMs: 600_000, walls: [] } satisfies FreshWallsPage };
  });
  await visitLive(page, scenario, hub);
  await chartFrame(page, 2).click({ position: { x: 300, y: 200 } });
  await switchOn(page, "새 호가 벽");
  await switchOn(page, "호가 잔량 히트맵");
  await closeAdd(page);
  await expect.poll(() => pathsOf(scenario).some((path) => path.endsWith("/fresh-walls"))).toBe(true);

  await changeAccessWithinMinute(page, scenario, "charts");

  for (const id of ["book", "trades", "program"]) await expect(canvasWindow(page, id)).toContainText(LOGIN_NOTICE);
  await expect(chartFrame(page, 2).locator("[data-indicator-row]").filter({ hasText: "새 호가 벽" })).toContainText("로그인 필요");
  await expect.poll(() => hub.open().length).toBe(0);
  await expectNoClosedReads(page, scenario, hub, "charts");

  await changeAccessWithinMinute(page, scenario, "realtime");

  await expect(canvasWindow(page, "book")).not.toContainText(LOGIN_NOTICE);
  await expect.poll(() => hub.open().length).toBe(1);
  await expect.poll(() => hub.open()[0]?.streams.has(`book|combined|${SAMSUNG}`)).toBe(true);
});

test("호가 복기를 재생하는 중에 범위를 낮추면 복기를 끝내고 닫힌 조회를 되풀이하지 않는다", async ({ page, scenario, hub }) => {
  await page.addInitScript(installChartProbe);
  seedReplayScenario(scenario);
  await visitLive(page, scenario, hub);
  await pickChartPeriod(page, "1분", 2);
  await chartFrame(page, 2).hover();
  await chartFrame(page, 2).getByRole("button", { name: "호가 복기" }).click();
  const bar = chartReplayBar(page);
  await hoverCollectedBar(page, replayAt(9, 2), 2);
  await expect(bar.getByTestId("tick-replay-play")).toBeEnabled();
  await page.keyboard.press("Space");
  await expect(bar).toHaveAttribute("data-mode", "tick");

  await changeAccessWithinMinute(page, scenario, "charts");

  await expect(bar).toHaveCount(0);
  await expect(canvasWindow(page, "book")).toContainText(LOGIN_NOTICE);
  await expectNoClosedReads(page, scenario, hub, "charts");
});

test("열린 화면은 범위를 닫힘으로 낮추면 첫 화면으로 가고 허브를 끊는다", async ({ page, scenario, hub }) => {
  await visitLive(page, scenario, hub);

  await changeAccessWithinMinute(page, scenario, "closed");

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await expect.poll(() => hub.open().length).toBe(0);
  await expectNoClosedReads(page, scenario, hub, "closed");
});

for (const lowered of ["charts", "closed"] as const) {
  test(`시장 화면에 있는 방문자도 범위가 ${lowered}로 낮아지면 허브 연결을 잃는다`, async ({ page, scenario, hub }) => {
    await visitLive(page, scenario, hub);
    await page.getByRole("link", { name: "retrading" }).click();
    await expect(page).toHaveURL(/\/$/);
    expect(hub.open()).toHaveLength(1);

    await changeAccessWithinMinute(page, scenario, lowered);

    await expect.poll(() => hub.open().length).toBe(0);
    expect(pathsOf(scenario).filter((path) => path === "/v1/visitor-tickets")).toHaveLength(1);
  });
}

test("차트를 연 적 없는 시장 화면도 범위가 닫히면 60초 안에 차트 진입을 닫는다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  scenario.publicMode.enable(null);
  scenario.publicMode.visitorAccess = "realtime";
  serveMarket(scenario);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "상단 메뉴" });
  await expect(nav.getByRole("link", { name: "차트" })).toBeVisible();

  await changeAccessWithinMinute(page, scenario, "closed");

  await expect(nav).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "옆 막대" }).getByRole("link")).toHaveText(["시장"]);
  await expect(page).toHaveURL(/\/$/);
  expect(closedReads(scenario, "closed")).toEqual([]);
});

test("허브가 방문자 한도를 2로 알리면 우선순위가 높은 두 종목만 구독하고 상태 줄과 창 안내가 2를 말한다", async ({ page, scenario, hub }) => {
  hub.visitorSymbolLimit = 2;
  await visit(page, scenario, "realtime");
  const linkTo = async (id: string, color: RegExp) => {
    await canvasWindow(page, id).locator(".link-dot").click();
    await page.getByRole("menu", { name: "연동 그룹" }).getByRole("menuitemradio", { name: color }).click();
    await expect(page.getByRole("menu", { name: "연동 그룹" })).toHaveCount(0);
  };
  await linkTo("cell-1", /^2 /);
  await chartHead(page, 2).locator("[data-inline-symbol-trigger]").click();
  await typeSymbol(page, HYNIX);
  await linkTo("trades", /^3 /);
  await headSymbol(page, "trades").click();
  await typeSymbol(page, FIRE);

  await expect(canvasWindow(page, "trades").getByTestId("relay-limit-notice")).toHaveText("실시간 아님 · 실시간은 2종목까지입니다 · 처음 받은 값만 보입니다");
  const openSymbols = () => [...new Set(hub.open().flatMap((connection) => [...connection.streams].map((key) => key.split("|")[2]!)))].filter((symbol) => /^\d{6}$/.test(symbol)).sort();
  await expect.poll(openSymbols).toEqual([HYNIX, SAMSUNG].sort());
  expect(hub.messages().filter((message) => message.type === "subscribe" && message.symbol === FIRE)).toEqual([]);

  const chip = page.getByTestId("relay-limit-chip");
  await expect(chip).toHaveText("실시간 2종목까지");
  await chip.click();
  await expect(page.getByRole("dialog", { name: "실시간 안내" })).toContainText("가운데 2종목까지입니다");
});
