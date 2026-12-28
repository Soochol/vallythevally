import type { Page } from "@playwright/test";
import type { ClientMessage } from "../src/api/generated/ClientMessage";
import type { FeedTrade } from "../src/api/generated/FeedTrade";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { TapeVelocityPage } from "../src/api/generated/TapeVelocityPage";
import type { TradePrint } from "../src/api/generated/TradePrint";
import type { Venue } from "../src/api/generated/Venue";
import { type Scenario, activateWindow, canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, pickDesktopVenue, test, pollSaved } from "./harness";
import { expectOverlayScrollbar } from "./overlay-scrollbar";
import { pinQuote } from "./order-window";
import { addWindow } from "./workspace-overview";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const at = (clock: string): number => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
const print = (time: string, price: number, quantity: number, exchange: Venue | null): TradePrint => ({ time, price, quantity, exchange });
const live = (clock: string, price: number, qty: number, venue: Venue | null = "krx", strength: number | null = null): FeedTrade => ({ t: at(clock), price, qty, venue, strength });

const TODAY: TradePrint[] = [
  print("10:00:03", 71_300, -20, "nxt"),
  print("10:00:02", 71_200, 15, "krx"),
  print("10:00:01", 71_100, 700, "krx"),
  print("09:59:59", 71_000, -9, "nxt"),
];

const tradesOf = (scenario: Scenario, venue: Venue) => scenario.on(
  (url) => url.pathname === "/api/symbols/005930/trades",
  (request) => {
    const params = new URL(request.url()).searchParams;
    const asked = params.get("venue") as Venue;
    const minAmount = Number(params.get("min_amount") ?? "0");
    const byVenue = asked === "combined" ? TODAY : TODAY.filter((t) => t.exchange === asked);
    const trades = minAmount > 0 ? byVenue.filter((t) => t.price * Math.abs(t.quantity) >= minAmount) : byVenue;
    return { body: { symbol: "005930", venue: asked === "nxt" && venue === "combined" ? "combined" : asked, trades, skippedRows: 0 } };
  },
);

const rows = (page: Page) => page.getByTestId("trade-row");
type FeedRequest = Extract<ClientMessage, { type: "subscribe_feed" }>;
const feedRequests = (scenario: Scenario): FeedRequest[] => scenario.live.messages.filter((m): m is FeedRequest => m.type === "subscribe_feed" && m.kind === "trades");
const feedSub = (scenario: Scenario): string | undefined => feedRequests(scenario).at(-1)?.sub;

async function openTradesWindow(page: Page, scenario: Scenario): Promise<string> {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [{ id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS }, ...layout.windows.filter((w) => w.kind !== "chart")];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addWindow(page, /^체결/);
  await expect(page.getByTestId("trades-window")).toBeVisible();
  await page.mouse.move(2, 2);
  await pollSaved(() => feedSub(scenario)).toBeDefined();
  return feedSub(scenario)!;
}

const emit = (scenario: Scenario, sub: string, trades: FeedTrade[]) => scenario.live.emit({ type: "feed_trades", sub, seq: 1, trades });

test("당일 체결을 먼저 구독한 뒤 조회하고 겹치는 행은 실시간만 남기며 새 체결이 맨 위에 붙는다", async ({ page, scenario }) => {
  tradesOf(scenario, "combined");
  scenario.reply((url) => url.pathname === "/api/symbols/005930/day-summary", {
    body: { symbol: "005930", venue: "combined", price: 71_300, previousClose: 71_200, open: 71_000, high: 71_500, low: 70_900, volume: 125_000, tradeValueWon: 8_900_000_000, t: at("10:00:03") },
  });
  const sub = await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(4);
  await page.getByTestId("trade-figure-toggle").click();
  await expect(page.getByTestId("trade-cumulative")).toHaveText("125,000");
  await expect(rows(page).first()).toContainText("10:00:03");
  expect(feedRequests(scenario)[0]).toMatchObject({ symbol: "005930", kind: "trades", venue: "combined" });

  emit(scenario, sub, [live("10:00:02", 71_250, 30, "krx", 112.34), live("10:00:04", 71_400, -5, "krx", 113.5)]);
  await expect(rows(page)).toHaveCount(4);
  await expect(page.getByTestId("trade-cumulative")).toHaveText("125,035");
  await expect(page.getByTestId("trades-window")).not.toContainText("10:00:03");
  await expect(rows(page).nth(0)).toContainText("10:00:04");
  await expect(rows(page).nth(0)).toContainText("71,400");
  await expect(rows(page).nth(1)).toContainText("10:00:02");
  await expect(rows(page).nth(2)).toContainText("10:00:01");
  await expect(rows(page).nth(3)).toContainText("09:59:59");
  await page.getByTestId("trade-figure-toggle").click();
  await expect(page.getByTestId("trade-strength")).toHaveText("113.50%");
  await expect(rows(page).nth(0)).toHaveAttribute("data-side", "sell");

  emit(scenario, sub, [live("10:00:05", 71_500, 400, "krx")]);
  await expect(rows(page).first()).toContainText("10:00:05");
  await expect(rows(page).first()).not.toHaveAttribute("data-hl");
  await expect(rows(page).first().locator(".tr-qty")).toHaveCSS("font-weight", "400");
  await expect(rows(page).first().locator(".tr-qty")).toHaveText("400");

  emit(scenario, sub, [live("10:00:06", 71_500, 500, "krx")]);
  await expect(rows(page).first()).toContainText("10:00:06");
  await expect(rows(page).first()).not.toContainText("대량");
  await expect(rows(page).first()).toHaveAttribute("data-hl", "");
  await expect(rows(page).first().locator(".tr-qty")).toHaveCSS("font-weight", "600");
  await expect(rows(page).first().locator(".tr-qty")).toHaveText("500");
  await expect(page.locator(".tr-qty-bar, .tr-big, [data-big]")).toHaveCount(0);
});

test("체결강도 추이선은 하루 분별 자료에 실시간 값을 이어 그리고 색은 체결강도와 같다", async ({ page, scenario }, info) => {
  const minuteStrengths = [150, 132, 118, 124, 109, 96, 88, 93, 101, 97];
  const body: TapeVelocityPage = {
    symbol: "005930",
    period: "1m",
    state: "ready",
    points: minuteStrengths.map((strength, index) => ({ t: at("09:00:00") + index * 360, tps: 1, turnoverMillionWon: 1, buyRatioPct: 50, strength })),
  };
  tradesOf(scenario, "combined");
  scenario.reply((url) => url.pathname === "/api/symbols/005930/tape-velocity", { body });
  const sub = await openTradesWindow(page, scenario);
  emit(scenario, sub, [live("10:00:04", 71_400, 5, "krx", 95)]);
  const trend = page.getByRole("img", { name: "체결강도 추이" });
  const vertices = () => trend.locator("polyline").getAttribute("points").then((points) => points!.split(" ").length);
  await expect(trend).toHaveAttribute("data-direction", "down");
  await expect.poll(vertices).toBe(minuteStrengths.length + 1);

  emit(scenario, sub, [live("10:00:05", 71_500, 400, "krx", 104.5)]);
  await expect(trend).toHaveAttribute("data-direction", "up");
  await expect.poll(vertices).toBe(minuteStrengths.length + 2);
  await page.getByTestId("trades-window").screenshot({ path: info.outputPath("strength-trend.png") });
});

test("큰 체결 강조 기준을 넘은 줄만 방향 색 띠가 깔리고 체결량이 600 굵기다", async ({ page, scenario }) => {
  tradesOf(scenario, "combined");
  await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(4);
  const paints = await rows(page).evaluateAll((nodes) => nodes.map((node) => {
    const style = getComputedStyle(node);
    const qty = node.querySelector<HTMLElement>(".tr-qty")!;
    const time = node.querySelector<HTMLElement>(".tr-time")!;
    const price = node.children[1] as HTMLElement;
    const probe = document.createElement("i");
    const tone = node.getAttribute("data-side") === "buy" ? "--up" : "--down";
    probe.style.boxShadow = `inset 0 0 0 100vmax color-mix(in srgb, var(${tone}) var(--hl-strong), transparent)`;
    document.body.append(probe);
    const expectedBand = getComputedStyle(probe).boxShadow;
    probe.remove();
    return {
      expectedBand,
      highlighted: node.hasAttribute("data-hl"),
      shadow: style.boxShadow,
      background: style.backgroundColor,
      qtyWeight: getComputedStyle(qty).fontWeight,
      timeWeight: getComputedStyle(time).fontWeight,
      priceWeight: getComputedStyle(price).fontWeight,
    };
  }));
  expect(paints.filter((paint) => paint.highlighted)).toHaveLength(1);
  for (const paint of paints) {
    expect(paint.background).toBe("rgba(0, 0, 0, 0)");
    expect(paint.timeWeight).not.toBe("600");
    expect(paint.priceWeight).not.toBe("600");
    if (paint.highlighted) {
      expect(paint.shadow).toContain("inset");
      expect(paint.shadow).toBe(paint.expectedBand);
      expect(paint.qtyWeight).toBe("600");
    } else {
      expect(paint.shadow).toBe("none");
      expect(paint.qtyWeight).not.toBe("600");
    }
  }
});

test("큰 체결 줄은 창의 왼쪽 끝부터 오른쪽 끝까지 곧은 면이고 글자는 12px에 있으며 연동 창은 종목 줄이 없다", async ({ page, scenario }) => {
  tradesOf(scenario, "combined");
  await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(4);
  const win = page.getByTestId("trades-window");
  const look = await win.evaluate((root) => {
    const box = root.getBoundingClientRect();
    const row = root.querySelector("[data-testid=trade-row][data-hl]")!;
    const rowBox = row.getBoundingClientRect();
    const textBox = row.firstElementChild!.getBoundingClientRect();
    return {
      left: rowBox.left - box.left,
      right: box.right - rowBox.right,
      textLeft: textBox.left - box.left,
      radius: getComputedStyle(row).borderTopLeftRadius,
      hasToolbar: root.querySelector(".win-toolbar") !== null,
    };
  });
  expect(look.left).toBe(0);
  expect(look.right).toBe(0);
  expect(look.textLeft).toBe(12);
  expect(look.radius).toBe("0px");
  expect(look.hasToolbar).toBe(false);
});

test("체결 설정 미리보기는 실제 체결 창처럼 가격은 기본 글자색이고 체결량에만 방향 색이 있다", async ({ page, scenario }) => {
  tradesOf(scenario, "combined");
  await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(4);
  await page.getByTestId("trades-settings-button").click();
  const preview = page.locator(".ts-prev");
  await expect(preview).toBeVisible();
  const look = await page.evaluate(() => {
    const colorOf = (token: string) => {
      const probe = document.createElement("i");
      probe.style.color = `var(${token})`;
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    const cells = (row: Element) => [...row.children].map((cell) => getComputedStyle(cell).color);
    const real = document.querySelector("[data-testid=trade-row]")!;
    const sample = [...document.querySelectorAll(".ts-prev-r")].map((row) => ({ qtyDir: row.querySelector(".ts-prev-qty")!.getAttribute("data-dir"), price: cells(row)[1], qty: cells(row)[2], text: cells(row)[0] }));
    return { text: colorOf("--text"), up: colorOf("--up"), down: colorOf("--down"), realPrice: getComputedStyle(real.querySelector(".tr-price")!).color, sample };
  });
  const note = JSON.stringify(look);
  expect(look.sample.length, note).toBe(4);
  expect(look.realPrice, note).toBe(look.text);
  for (const row of look.sample) {
    expect(row.price, note).toBe(look.text);
    expect(row.qty, note).toBe(row.qtyDir === "up" ? look.up : row.qtyDir === "down" ? look.down : look.text);
  }
  expect(look.sample.map((row) => row.qtyDir), note).toEqual(["up", null, "up", "down"]);
});

test("KRX를 고르면 NXT 체결이 보이지 않는다", async ({ page, scenario }) => {
  tradesOf(scenario, "combined");
  const sub = await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(4);
  await expect(page.getByText("−20")).toHaveCount(0);

  await pickDesktopVenue(page, "KRX");
  await pollSaved(() => feedRequests(scenario).at(-1)).toMatchObject({ venue: "krx" });
  await expect(rows(page)).toHaveCount(2);
  const krxSub = feedSub(scenario)!;
  expect(krxSub).not.toBe(sub);

  emit(scenario, krxSub, [live("10:00:04", 71_400, 5, "nxt"), live("10:00:05", 71_500, 6, "krx")]);
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).first()).toContainText("71,500");
  await expect(page.getByTestId("trades-window")).not.toContainText("71,400");
  await expect(page.getByTestId("trade-integrated-only")).toHaveCount(0);
});

test("선택한 거래소로 조회되지 않아 통합으로 왔으면 띠에 알린다", async ({ page, scenario }) => {
  tradesOf(scenario, "combined");
  await openTradesWindow(page, scenario);
  await pickDesktopVenue(page, "NXT");
  await expect(page.getByTestId("trade-integrated-only")).toHaveText("통합 기준");
});

test("장중에 끊겼다 이어져도 목록에 끊김을 표시하지 않고 최소 금액을 고르면 작은 체결을 감춘다", async ({ page, scenario }) => {
  tradesOf(scenario, "combined");
  const sub = await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(4);

  scenario.live.emit({ type: "feed_link", sub, live: false, at: at("10:00:10") });
  scenario.live.emit({ type: "feed_link", sub, live: true, at: at("10:00:40") });
  scenario.live.emit({ type: "feed_trades", sub, seq: 1, trades: [{ t: at("10:00:41"), price: 70_100, qty: 1, venue: null, strength: null }] });
  await expect(rows(page)).toHaveCount(5);
  await expect(page.getByTestId("trade-gap")).toHaveCount(0);

  await page.getByTestId("trades-settings-button").click();
  await page.getByTestId("trades-settings").getByRole("group", { name: "최소 체결 금액" }).getByRole("button", { name: "3천만" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("trade-filter-chip")).toContainText("3천만↑");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("71,100");
});

const TRADES_PATH = "/api/symbols/005930/trades";
const isFirstPage = (url: URL) => url.pathname === TRADES_PATH && url.searchParams.get("pages") === "1";
const isOlderPage = (url: URL) => url.pathname === `${TRADES_PATH}/older`;
const FIRST_PAGE: TradePrint[] = [print("10:00:03", 71_300, 20, "krx"), print("10:00:02", 71_200, 15, "krx")];
const firstPageBody = { body: { symbol: "005930" as const, venue: "combined" as const, trades: FIRST_PAGE, skippedRows: 0, nextUntilSec: 36_001, nextCursor: "c1" } };
const olderPageBody = { body: { symbol: "005930" as const, venue: "combined" as const, coverage: "collected" as const, trades: TODAY.slice(2), nextUntilSec: null, gaps: [] } };

test("첫 쪽이 오면 바로 행을 그리고 나머지는 그다음부터 이어 받는다", async ({ page, scenario }) => {
  const older = scenario.hold(isOlderPage);
  scenario.reply(isFirstPage, firstPageBody);
  await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(2);
  await older.received;
  await expect(page.getByTestId("trade-older")).toHaveAttribute("data-state", "loading");
  expect(scenario.requests.map((request) => new URL(request.url())).filter((url) => url.pathname === TRADES_PATH && !isFirstPage(url))).toHaveLength(0);

  older.reply(olderPageBody);
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).last()).toContainText("09:59:59");
});

test("이어 받기가 실패하면 첫 쪽 행을 남기고 다시 시도할 수 있다", async ({ page, scenario }) => {
  scenario.reply(isFirstPage, firstPageBody);
  scenario.reply(isOlderPage, { status: 503, body: { error: { code: "internal", message: "서버가 응답하지 못했습니다", reason: null, retryAt: null, manualActionRequired: false } } });
  await openTradesWindow(page, scenario);
  const older = page.getByTestId("trade-older");
  await expect(older).toHaveAttribute("data-state", "failed");
  await expect(rows(page)).toHaveCount(2);

  scenario.reply(isOlderPage, olderPageBody);
  await older.getByRole("button", { name: "다시 시도" }).click();
  await expect(rows(page)).toHaveCount(4);
});

test("첫 쪽을 받은 뒤 종목을 바꾸면 앞 종목의 이어 받기 응답이 풀려도 새 종목 체결창에 들어가지 않는다", async ({ page, scenario }) => {
  const older = scenario.hold(isOlderPage);
  scenario.reply(isFirstPage, firstPageBody);
  scenario.reply((url) => url.pathname === "/api/symbols/000660/trades", { body: { symbol: "000660", venue: "combined", trades: [print("10:00:01", 190_000, 5, "krx")], skippedRows: 0 } });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = (id: string, symbol: string): LayoutWindow => ({ id, link: null, kind: "chart", symbol, venue: "combined", period: "D", chartSettings: SETTINGS });
  const windows: LayoutWindow[] = [chart("cell-0", "005930"), chart("cell-1", "000660"), ...layout.windows.filter((w) => w.kind !== "chart"), { id: "trades", link: null, kind: "trades" }];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "체결");
  await expect(page.getByTestId("trades-window")).toHaveAttribute("data-symbol", "005930");
  await expect(rows(page)).toHaveCount(2);
  await older.received;

  await cell(page, 2).click();
  await expect(page.getByTestId("trades-window")).toHaveAttribute("data-symbol", "000660");
  await expect(rows(page)).toHaveCount(1);
  older.reply(olderPageBody);
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByTestId("trades-window")).not.toContainText("71,");
});

test("체결창은 /api/quotes 대신 당일 요약을 한 번 읽고 10초가 지나도 다시 부르지 않으며 전일 종가 대비 색을 보인다", async ({ page, scenario }) => {
  tradesOf(scenario, "combined");
  scenario.reply((url) => url.pathname === "/api/symbols/005930/day-summary", { body: { symbol: "005930", venue: "combined", price: 71_300, previousClose: 71_200, open: null, high: null, low: null, volume: null, tradeValueWon: null, t: null } });
  await page.clock.install({ time: scenario.now });
  await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(4);
  const count = (path: string) => scenario.requests.filter((r) => new URL(r.url()).pathname === path).length;
  const stockQuotes = () =>
    scenario.requests.filter((r) => {
      const url = new URL(r.url());
      return url.pathname === "/api/quotes" && (url.searchParams.get("symbols") ?? "").split(",").includes("005930");
    }).length;
  await pollSaved(() => count("/api/symbols/005930/day-summary")).toBe(1);
  const quotesBySearch = stockQuotes();
  await expect(rows(page).first().locator(".tr-price")).toHaveAttribute("data-dir", "up");
  await expect(rows(page).nth(3).locator(".tr-price")).toHaveAttribute("data-dir", "down");
  await page.clock.fastForward(10_000);
  expect(count("/api/symbols/005930/day-summary")).toBe(1);
  expect(stockQuotes()).toBe(quotesBySearch);
});

test("작업 영역 복귀 중 당일 체결 응답 전에 받은 실시간 체결도 누적에 더한다", async ({ page, scenario }) => {
  tradesOf(scenario, "combined");
  let summaryVolume = 125_000;
  scenario.on((url) => url.pathname === "/api/symbols/005930/day-summary", () => ({
    body: { symbol: "005930", venue: "combined", price: 71_300, previousClose: 71_200, open: 71_000, high: 71_500, low: 70_900, volume: summaryVolume, tradeValueWon: 8_900_000_000, t: at("10:00:03") },
  }));
  await page.clock.install({ time: scenario.now });
  const sub = await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(4);
  await page.getByTestId("trade-figure-toggle").click();
  await expect(page.getByTestId("trade-cumulative")).toHaveText("125,000");
  emit(scenario, sub, [live("10:00:04", 71_400, 35, "krx")]);
  await expect(page.getByTestId("trade-cumulative")).toHaveText("125,035");

  await page.getByRole("navigation").getByRole("link", { name: "히트맵" }).click();
  await expect(page.getByTestId("trades-window")).toBeHidden();
  await page.clock.fastForward(61_000);
  summaryVolume = 125_035;
  const refetch = scenario.hold((url) => url.pathname === "/api/symbols/005930/trades");
  const summaryResponse = page.waitForResponse((r) => r.url().includes("/api/symbols/005930/day-summary"));
  const beforeReturn = feedRequests(scenario).length;
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "차트", exact: true }).click();
  await refetch.received;
  await summaryResponse;
  await pollSaved(() => feedRequests(scenario).length).toBeGreaterThan(beforeReturn);
  await expect(page.getByTestId("trade-cumulative")).toHaveText("125,035");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  emit(scenario, feedSub(scenario)!, [live("10:00:10", 71_500, 7, "krx")]);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  refetch.reply({ body: { symbol: "005930", venue: "combined", trades: TODAY, skippedRows: 0 } });
  await expect(rows(page).first()).toContainText("10:00:10");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByTestId("trade-cumulative")).toHaveText("125,042");
});

test("다른 페이지로 이동하면 체결 실시간 구독을 해제하고 돌아오면 다시 구독한다", async ({ page, scenario }) => {
  tradesOf(scenario, "combined");
  const firstSub = await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(4);

  await page.getByRole("navigation").getByRole("link", { name: "히트맵" }).click();
  await pollSaved(() => scenario.live.messages.some((m) => m.type === "unsubscribe" && m.sub === firstSub)).toBe(true);

  const beforeReturn = feedRequests(scenario).length;
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "차트", exact: true }).click();
  await pollSaved(() => feedRequests(scenario).length).toBeGreaterThan(beforeReturn);
  await expect(rows(page)).toHaveCount(4);
});

test("작업 영역으로 돌아오면 당일 체결을 다시 받는 동안 보던 체결을 그대로 두고 응답이 오면 바꾼다", async ({ page, scenario }) => {
  tradesOf(scenario, "combined");
  await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(4);

  await page.getByRole("navigation").getByRole("link", { name: "히트맵" }).click();
  await expect(page.getByTestId("trades-window")).toBeHidden();
  const refetch = scenario.hold((url) => url.pathname === "/api/symbols/005930/trades");
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "차트", exact: true }).click();
  await refetch.received;
  await expect(page.getByTestId("trades-window")).toBeVisible();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await rows(page).count()).toBe(4);

  refetch.reply({ body: { symbol: "005930", venue: "combined", trades: TODAY.slice(0, 3), skippedRows: 0 } });
  await expect(rows(page)).toHaveCount(3);
});

test.describe("장 마감 뒤", () => {
  test.use({ clockStart: "20261109211503" });

  test("재접속이 되풀이돼도 끊김 줄을 남기지 않는다", async ({ page, scenario }) => {
    tradesOf(scenario, "combined");
    const sub = await openTradesWindow(page, scenario);
    await expect(rows(page)).toHaveCount(4);
    for (const clock of ["21:15:03", "21:17:12", "21:19:50"]) {
      scenario.live.emit({ type: "feed_subscribed", sub, kind: "trades" });
      scenario.live.emit({ type: "feed_link", sub, live: false, at: at(clock) });
    }
    scenario.live.emit({ type: "feed_trades", sub, seq: 1, trades: [{ t: at("19:59:59"), price: 70_100, qty: 1, venue: null, strength: null }] });
    await expect(rows(page).first()).toContainText("19:59:59");
    await expect(page.getByTestId("trade-gap")).toHaveCount(0);
  });
});

test("체결 구독 거절은 바닥 상태 자리에 표시하고 링크 끊김은 표시하지 않는다", async ({ page, scenario }) => {
  tradesOf(scenario, "combined");
  const sub = await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(4);

  const slot = page.getByTestId("trades-status-slot");
  scenario.live.emit({ type: "sub_error", sub, code: "realtime_limit" });
  await expect(slot.getByTestId("feed-rejected")).toContainText("실시간 종목 수를 넘어 체결이 갱신되지 않습니다");

  scenario.live.emit({ type: "feed_subscribed", sub, kind: "trades" });
  await expect(slot.getByTestId("feed-rejected")).toHaveCount(0);

  scenario.live.emit({ type: "feed_link", sub, live: false, at: at("10:00:10") });
  scenario.live.emit({ type: "feed_trades", sub, seq: 1, trades: [{ t: at("10:00:11"), price: 70_100, qty: 1, venue: null, strength: null }] });
  await expect(rows(page)).toHaveCount(5);
  await expect(page.getByTestId("trades-window")).not.toContainText(/끊김|다시 잇는 중/);
});

test.describe("체결 창 도구 줄과 요약 줄 반응형", () => {
  const HEAD_HEIGHT = 40;
  const SUMMARY_HEIGHT = 28;
  const WINDOW_PAD_X = 12;
  const SHORT_WINDOW_HEIGHT = 250;
  const TALL_WINDOW_HEIGHT = 320;
  const NARROW_STRIP_WIDTHS = [220, 240, 280, 300, 330, 360, 420, 520];
  const LONG_STRENGTH = 123.45;
  const SPARK_MIN_WIDTH = 220;
  const SPARK_MIN_PX = 36;
  const SPARK_MAX_PX = 160;
  const LONG_QUANTITY = 12_000_000;
  const printOf = (second: number): TradePrint => ({ time: `10:00:${String(second).padStart(2, "0")}`, price: 71_000 + 100 * second, quantity: 10 + second, exchange: "krx" });

  async function openStripTradesWindow(page: Page, scenario: Scenario, link: LayoutWindow["link"] = null) {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const chart: LayoutWindow = { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS };
    const windows: LayoutWindow[] = [chart, ...layout.windows.filter((window) => window.kind !== "chart"), { id: "trades", link, kind: "trades" }];
    scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
    scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: Array.from({ length: 12 }, (_, index) => printOf(index + 1)), skippedRows: 0 } });
    pinQuote(scenario, "005930", 70_000, 1000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await activateWindow(page, "체결");
    await expect(page.getByTestId("trade-row").first()).toBeVisible();
  }

  const tradesLayout = (page: Page) =>
    page.getByTestId("trades-window").evaluate((window) => {
      const summary = window.querySelector<HTMLElement>(".win-summary")!.getBoundingClientRect();
      const body = window.querySelector<HTMLElement>(".tr-body")!.getBoundingClientRect();
      const visibleRows = [...window.querySelectorAll<HTMLElement>("[data-testid=trade-row]")].filter((row) => {
        const box = row.getBoundingClientRect();
        return box.height > 0 && box.bottom <= body.bottom + 0.5 && box.top >= body.top - 0.5;
      }).length;
      return { summary: Math.round(summary.height * 10) / 10, body: Math.round(body.height * 10) / 10, visibleRows };
    });

  async function expectRowsAt(page: Page, resize: (height: number) => Promise<void>, where: string) {
    for (const height of [SHORT_WINDOW_HEIGHT, TALL_WINDOW_HEIGHT]) {
      await resize(height);
      await expect.poll(async () => (await tradesLayout(page)).summary, { message: `${where} ${height}px 요약 줄` }).toBe(SUMMARY_HEIGHT);
      const layout = await tradesLayout(page);
      expect(layout.body, `${where} ${JSON.stringify(layout)}`).toBeGreaterThan(0);
      expect(layout.visibleRows, `${where} ${JSON.stringify(layout)}`).toBeGreaterThan(0);
    }
  }

  test("체결 창 요약 줄은 28px이고 창 높이와 무관하다", async ({ page, scenario }) => {
    await openStripTradesWindow(page, scenario);
    const frame = canvasWindow(page, "trades");
    await expectRowsAt(page, (height) => frame.evaluate((element, value) => {
      element.style.height = `${value}px`;
    }, height), "캔버스");
  });

  const stripFit = (page: Page) =>
    page.getByTestId("trades-window").evaluate((window, { padX, sparkMinWidth }) => {
      const win = window.getBoundingClientRect();
      const box = (selector: string) => window.querySelector<HTMLElement>(selector);
      const rectOf = (element: HTMLElement | null) => (element === null ? null : element.getBoundingClientRect());
      const headElement = window.closest("[data-canvas-window]")!.querySelector<HTMLElement>("[data-window-header]")!;
      const headBox = (selector: string) => headElement.querySelector<HTMLElement>(selector);
      const toolbar = rectOf(headElement);
      const summary = rectOf(box(".win-summary"))!;
      const within = (item: DOMRect | null, row: DOMRect | null) =>
        row !== null && item !== null && item.width > 0 && item.left >= row.left - 0.5 && item.right <= row.right + 0.5 && item.left >= win.left - 0.5 && item.right <= win.right + 0.5;
      const toolbarItems = {
        name: rectOf(headBox("[data-testid=window-head-symbol]")),
        spark: rectOf(headBox("[data-testid=trade-strength-trend]")),
        badge: rectOf(headBox("[data-testid=trade-integrated-only]")),
        chip: rectOf(headBox("[data-testid=trade-filter-chip]")),
        gear: rectOf(headBox("[data-testid=trades-settings-button]")),
      };
      const summaryItems = {
        figure: rectOf(box("[data-testid=trade-figure-toggle]")),
        spark: rectOf(box(".tr-summary [data-testid=trade-strength-trend]")),
      };
      const overlaps = (items: Record<string, DOMRect | null>) => {
        const present = Object.entries(items).filter((entry): entry is [string, DOMRect] => entry[1] !== null && entry[1].width > 0);
        const pairs: string[] = [];
        for (let i = 0; i < present.length; i += 1) {
          for (let j = i + 1; j < present.length; j += 1) {
            const [nameA, a] = present[i]!;
            const [nameB, b] = present[j]!;
            if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) pairs.push(`${nameA}/${nameB}`);
          }
        }
        return pairs;
      };
      const strength = box("[data-testid=trade-strength]");
      const cumulative = box("[data-testid=trade-cumulative]");
      const names = [...window.querySelectorAll<HTMLElement>(".tr-summary .win-figure-label")];
      return {
        toolbarHeight: toolbar?.height ?? null,
        summaryHeight: summary.height,
        nameInside: within(toolbarItems.name, toolbar),
        badgeInside: toolbarItems.badge === null ? null : within(toolbarItems.badge, toolbar),
        toolbarSparkPresent: toolbarItems.spark !== null,
        totalSparkCount: window.querySelectorAll("[data-testid=trade-strength-trend]").length,
        sparkInside: within(summaryItems.spark, summary),
        sparkWidth: summaryItems.spark === null ? null : Math.round(summaryItems.spark.width * 10) / 10,
        sparkAllowed: window.clientWidth >= sparkMinWidth,
        gearInside: within(toolbarItems.gear, toolbar),
        figureInside: within(summaryItems.figure, summary),
        toolbarOverlaps: overlaps(toolbarItems),
        summaryOverlaps: overlaps(summaryItems),
        symbolNameText: headBox("[data-testid=window-head-symbol]")?.textContent?.trim() ?? null,
        strengthText: strength?.textContent ?? null,
        strengthWhole: strength !== null && strength.scrollWidth <= strength.clientWidth,
        cumulativeText: cumulative?.textContent ?? null,
        cumulativeEllipsis: cumulative !== null && getComputedStyle(cumulative.parentElement!).textOverflow === "ellipsis",
        namesKept: names.length === 1 && names.every((name) => getComputedStyle(name).display !== "none" && (name.textContent ?? "").trim() !== ""),
        nameLabels: names.map((name) => name.textContent),
        summaryLeft: names[0] === undefined ? null : Math.round(names[0].getBoundingClientRect().left - win.left),
        toolbarLeft: toolbarItems.name === null ? null : Math.round(toolbarItems.name.left - win.left),
        padX,
      };
    }, { padX: WINDOW_PAD_X, sparkMinWidth: SPARK_MIN_WIDTH });

  const feedSubOf = (scenario: Scenario): string | undefined => {
    const request = scenario.live.messages.filter((message) => message.type === "subscribe_feed" && message.kind === "trades").at(-1);
    return request?.type === "subscribe_feed" ? request.sub : undefined;
  };

  async function feedLongFigures(page: Page, scenario: Scenario) {
    await pollSaved(() => feedSubOf(scenario)).toBeDefined();
    scenario.live.emit({ type: "feed_trades", sub: feedSubOf(scenario)!, seq: 1, trades: [{ t: scenario.now / 1000 + 1, price: 71_500, qty: 1, venue: null, strength: LONG_STRENGTH - 1 }, { t: scenario.now / 1000 + 2, price: 71_500, qty: LONG_QUANTITY, venue: null, strength: LONG_STRENGTH }] });
    await expect(page.getByTestId("trade-strength")).toHaveText("123.45%");
  }

  function expectSummarySparkFit(fit: Awaited<ReturnType<typeof stripFit>>, note: string) {
    expect(fit.toolbarSparkPresent, note).toBe(false);
    expect(fit.totalSparkCount, note).toBe(1);
    expect(fit.figureInside, note).toBe(true);
    expect(fit.sparkInside, note).toBe(fit.sparkAllowed);
    expect(fit.sparkWidth, note).not.toBeNull();
    expect(fit.sparkWidth!, note).toBeGreaterThanOrEqual(SPARK_MIN_PX);
    expect(fit.sparkWidth!, note).toBeLessThanOrEqual(SPARK_MAX_PX);
    expect(fit.summaryOverlaps, note).toEqual([]);
  }

  async function expectNarrowStrip(page: Page, where: string, integrated: boolean) {
    await expect.poll(async () => (await stripFit(page)).toolbarHeight, { message: where }).toBe(HEAD_HEIGHT);
    const settled = async () => { const fit = await stripFit(page); return fit.nameInside && fit.figureInside && fit.gearInside && fit.namesKept && (!integrated || fit.badgeInside === true); };
    await expect.poll(settled, { message: where }).toBe(true);
    const fit = await stripFit(page);
    const note = `${where} ${JSON.stringify(fit)}`;
    expect(fit.summaryHeight, note).toBe(SUMMARY_HEIGHT);
    expectSummarySparkFit(fit, note);
    expect(fit.symbolNameText, note).toBe("삼성전자");
    expect(fit.nameLabels, note).toEqual(["체결강도"]);
    expect(fit.toolbarOverlaps.filter((pair) => !pair.split("/").includes("gear")), note).toEqual([]);
    expect(fit.strengthText, note).toBe("123.45%");
    expect(fit.strengthWhole, note).toBe(true);
    expect(fit.summaryLeft, note).toBe(WINDOW_PAD_X);
    await page.getByTestId("trade-figure-toggle").click();
    await expect(page.getByTestId("trade-cumulative"), note).toHaveText(/^\d{1,2},\d{3},\d{3}$/);
    const cumulativeFit = await stripFit(page);
    const cumulativeNote = `${where} 누적 ${JSON.stringify(cumulativeFit)}`;
    expectSummarySparkFit(cumulativeFit, cumulativeNote);
    expect(cumulativeFit.cumulativeEllipsis, cumulativeNote).toBe(true);
    expect(cumulativeFit.nameLabels, cumulativeNote).toEqual(["누적"]);
    await page.getByTestId("trade-figure-toggle").click();
    await expect(page.getByTestId("trade-strength"), note).toHaveText("123.45%");
    if (integrated) {
      await expect(page.getByTestId("trade-integrated-only"), note).toBeVisible();
      expect((await page.getByTestId("trade-integrated-only").boundingBox())!.width, note).toBeGreaterThan(0);
      await expect(page.getByTestId("trade-integrated-only"), note).toHaveText("통합 기준");
    }
    return { strengthSparkWidth: fit.sparkWidth!, cumulativeSparkWidth: cumulativeFit.sparkWidth! };
  }

  test("연동한 체결 창은 가장 좁은 폭에서도 종목 줄을 숨기고 설정 단추를 창 머리에 둔다", async ({ page, scenario }) => {
    await openStripTradesWindow(page, scenario, "a");
    const frame = canvasWindow(page, "trades");
    await feedLongFigures(page, scenario);
    await frame.evaluate((element, size) => {
      element.style.width = `${size.width}px`;
      element.style.height = `${size.height}px`;
    }, { width: NARROW_STRIP_WIDTHS[0]!, height: SHORT_WINDOW_HEIGHT });
    await expect.poll(async () => (await page.getByTestId("trades-window").boundingBox())!.width).toBeLessThanOrEqual(NARROW_STRIP_WIDTHS[0]!);
    await expect(page.getByTestId("trades-window").locator(".win-toolbar")).toHaveCount(0);
    await expect(page.getByTestId("trades-window").getByTestId("market-symbol-name")).toHaveCount(0);
    await expect(frame.locator("[data-window-header]").getByTestId("trades-settings-button")).toBeVisible();
    await expect(frame.locator("[data-window-header] [data-testid=trade-strength-trend]")).toHaveCount(0);
    const spark = page.getByTestId("trades-window").locator(".tr-summary [data-testid=trade-strength-trend]");
    await expect(spark).toBeVisible();
    const strengthFit = await stripFit(page);
    const strengthNote = `연동 220px 체결강도 ${JSON.stringify(strengthFit)}`;
    expectSummarySparkFit(strengthFit, strengthNote);
    expect(strengthFit.sparkWidth!, strengthNote).toBeLessThan(SPARK_MAX_PX);

    await page.getByTestId("trade-figure-toggle").click();
    await expect(page.getByTestId("trade-cumulative")).toHaveText(/^\d{1,2},\d{3},\d{3}$/);
    await expect(spark).toBeVisible();
    const cumulativeFit = await stripFit(page);
    const cumulativeNote = `연동 220px 누적 ${JSON.stringify(cumulativeFit)}`;
    expectSummarySparkFit(cumulativeFit, cumulativeNote);
    expect(cumulativeFit.sparkWidth!, cumulativeNote).toBeLessThan(SPARK_MAX_PX);
  });

  test("체결 창 머리와 요약 줄은 좁은 폭에서도 겹치지 않고 값과 통합 기준을 보인다", async ({ page, scenario }) => {
    await openStripTradesWindow(page, scenario);
    const frame = canvasWindow(page, "trades");
    const resize = (width: number) => frame.evaluate((element, size) => {
      element.style.width = `${size.width}px`;
      element.style.height = `${size.height}px`;
    }, { width, height: SHORT_WINDOW_HEIGHT });

    await feedLongFigures(page, scenario);
    const sparkWidths = new Map<number, { strengthSparkWidth: number; cumulativeSparkWidth: number }>();
    for (const width of NARROW_STRIP_WIDTHS) {
      await resize(width);
      await expect.poll(async () => (await page.getByTestId("trades-window").boundingBox())!.width).toBeLessThanOrEqual(width);
      sparkWidths.set(width, await expectNarrowStrip(page, `캔버스 ${width}px`, false));
    }
    const width220 = sparkWidths.get(220)!;
    const width300 = sparkWidths.get(300)!;
    const width330 = sparkWidths.get(330)!;
    const width420 = sparkWidths.get(420)!;
    const width520 = sparkWidths.get(520)!;
    const widthNote = JSON.stringify(Object.fromEntries(sparkWidths));
    expect(width220.strengthSparkWidth, widthNote).toBeGreaterThanOrEqual(SPARK_MIN_PX);
    expect(width220.strengthSparkWidth, widthNote).toBeLessThan(SPARK_MAX_PX);
    expect(width220.cumulativeSparkWidth, widthNote).toBeGreaterThanOrEqual(SPARK_MIN_PX);
    expect(width220.cumulativeSparkWidth, widthNote).toBeLessThan(SPARK_MAX_PX);
    expect(width300.strengthSparkWidth, widthNote).toBeGreaterThan(width220.strengthSparkWidth);
    expect(width300.strengthSparkWidth, widthNote).toBeLessThanOrEqual(SPARK_MAX_PX);
    expect(width300.cumulativeSparkWidth, widthNote).toBeGreaterThan(width220.cumulativeSparkWidth);
    expect(Math.round(width330.strengthSparkWidth), widthNote).toBe(SPARK_MAX_PX);
    expect(Math.round(width330.cumulativeSparkWidth), widthNote).toBe(SPARK_MAX_PX);
    expect(Math.round(width420.strengthSparkWidth), widthNote).toBe(SPARK_MAX_PX);
    expect(Math.round(width420.cumulativeSparkWidth), widthNote).toBe(SPARK_MAX_PX);
    expect(Math.round(width520.strengthSparkWidth), widthNote).toBe(SPARK_MAX_PX);
    expect(Math.round(width520.cumulativeSparkWidth), widthNote).toBe(SPARK_MAX_PX);

    await pickDesktopVenue(page, "NXT");
    await expect(page.getByTestId("trade-integrated-only")).toHaveCount(1);
    await feedLongFigures(page, scenario);
    for (const width of NARROW_STRIP_WIDTHS) {
      await resize(width);
      await expect.poll(async () => (await page.getByTestId("trades-window").boundingBox())!.width).toBeLessThanOrEqual(width);
      await expectNarrowStrip(page, `캔버스 ${width}px 통합 기준`, true);
    }
  });
});

test("체결 하이라이트는 10호가·체결창에 함께 적용되고 팝오버로 끄면 사라지며 새로고침 후에도 유지된다", async ({ page, scenario }) => {
  await page.clock.setFixedTime(new Date(scenario.now));
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "trades", link: "a", kind: "trades" },
    { id: "book", link: "a", kind: "book" },
  ];
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.25,
          first: { kind: "group", id: "g-chart", tabs: ["cell-0"], active: "cell-0" },
          second: {
            kind: "split",
            dir: "row",
            ratio: 0.34,
            first: { kind: "group", id: "g-trades", tabs: ["trades"], active: "trades" },
            second: { kind: "group", id: "g-book", tabs: ["book"], active: "book" },
          },
        },
        floats: [],
      },
      canvas: null,
    },
    revision: layout.revision + 1,
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", {
    body: {
      symbol: "005930",
      asks: Array.from({ length: 10 }, (_, i) => ({ price: 100_100 + 100 * i, quantity: 10 + i })),
      bids: Array.from({ length: 10 }, (_, i) => ({ price: 100_000 - 100 * i, quantity: 20 + i })),
      totalAskQuantity: 1_000,
      totalBidQuantity: 2_000,
      afterHoursAskQuantity: null,
      afterHoursBidQuantity: null,
      bookTime: null,
      expected: null,
    },
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", {
    body: { symbol: "005930", upperLimit: 130_000, lowerLimit: 70_000, marketCap: 600_000_000_000_000, listedShares: 5_900_000_000 },
  });
  pinQuote(scenario, "005930", 100_000, 1_000);
  await page.clock.setFixedTime(new Date(scenario.now));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");

  await expect(page.getByTestId("trades-window")).toBeVisible();
  await expect(page.getByTestId("book-window")).toBeVisible();

  await pollSaved(() => scenario.live.messages.filter((m) => m.type === "subscribe_feed" && m.kind === "trades" && m.symbol === "005930").length).toBeGreaterThanOrEqual(2);
  const subs = scenario.live.messages.flatMap((m) => (m.type === "subscribe_feed" && m.kind === "trades" && m.symbol === "005930" ? [m.sub] : []));
  for (const sub of subs) {
    scenario.live.emit({
      type: "feed_trades",
      sub,
      seq: 1,
      trades: [{ t: scenario.now / 1000 + 1, price: 100_000, qty: 3_000, venue: "krx", strength: 120 }],
    });
  }

  await expect(page.getByTestId("trades-window").getByTestId("trade-row").first()).toHaveAttribute("data-hl", "");
  await expect(page.getByTestId("book-window").getByTestId("ladder-trade").first()).toHaveAttribute("data-hl", "");

  await page.getByTestId("trades-settings-button").click();
  const pop = page.getByTestId("trades-settings");
  await expect(pop).not.toContainText("10호가·호가주문·체결창");
  await expect(pop.getByRole("group", { name: "큰 체결 강조" })).toBeVisible();
  await expect(pop.getByRole("button", { name: "단계 추가" })).toHaveCount(0);
  await expect(pop.getByRole("button", { name: "단계 줄이기" })).toHaveCount(0);

  const hlField = pop.getByTestId("trade-highlight-field");
  const customBtn = hlField.getByRole("button", { name: "직접" });
  await customBtn.click();
  const thresholdInput = hlField.getByLabel("기준 금액");
  await expect(customBtn).toHaveAttribute("aria-pressed", "true");
  await expect(thresholdInput).toBeFocused();
  await thresholdInput.fill("5천만");
  await expect(hlField).toContainText("= 50,000,000원");
  await pollSaved(() => (scenario.documents.uiState() as { tradeHighlight?: { thresholdWon: number } }).tradeHighlight?.thresholdWon).toBe(50_000_000);

  await hlField.getByRole("button", { name: "1천만" }).click();
  await expect(hlField.getByRole("button", { name: "1천만" })).toHaveAttribute("aria-pressed", "true");
  await expect(thresholdInput).toHaveCount(0);

  await customBtn.click();
  await expect(customBtn).toHaveAttribute("aria-pressed", "true");
  await expect(thresholdInput).toHaveValue("5천만");
  await expect(thresholdInput).toBeFocused();

  await hlField.getByRole("button", { name: "3천만" }).click();
  await expect(hlField.getByRole("button", { name: "3천만" })).toHaveAttribute("aria-pressed", "true");

  const soundSwitch = hlField.getByRole("switch", { name: "큰 체결 소리" });
  await expect(soundSwitch).toHaveAttribute("aria-checked", "false");
  await soundSwitch.click();
  await expect(soundSwitch).toHaveAttribute("aria-checked", "true");
  await pollSaved(() => (scenario.documents.uiState() as { tradeHighlight?: { sound: boolean } }).tradeHighlight?.sound).toBe(true);

  await hlField.getByRole("switch", { name: "큰 체결 강조" }).click();

  await expect(page.getByTestId("trades-window").getByTestId("trade-row").first()).not.toHaveAttribute("data-hl");
  await expect(page.getByTestId("book-window").getByTestId("ladder-trade").first()).not.toHaveAttribute("data-hl");
  await pollSaved(() => (scenario.documents.uiState() as { tradeHighlight?: { enabled: boolean; thresholdWon: number; sound: boolean } }).tradeHighlight).toEqual({
    enabled: false,
    thresholdWon: 30_000_000,
    sound: true,
  });

  await page.reload();
  await expect(page.getByTestId("trades-window")).toBeVisible();
  await page.getByTestId("trades-settings-button").click();
  await expect(page.getByTestId("trades-settings").getByRole("switch", { name: "큰 체결 강조" })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("trades-settings").getByRole("switch", { name: "큰 체결 소리" })).toHaveAttribute("aria-checked", "true");
});

test("체결 최소 금액을 설정에서 직접 입력·↑↓·Esc로 고르면 머리 칩이 뜨고 칩 ✕나 빈 목록 필터 끄기로 끄며 새로고침 뒤에도 유지된다", async ({ page, scenario }) => {
  const tradesFor = (symbol: string, list: TradePrint[]) => {
    scenario.on(
      (url) => url.pathname === `/api/symbols/${symbol}/trades`,
      (request) => {
        const minAmount = Number(new URL(request.url()).searchParams.get("min_amount") ?? "0");
        const trades = minAmount > 0 ? list.filter((t) => t.price * Math.abs(t.quantity) >= minAmount) : list;
        return { body: { symbol, venue: "combined", trades, skippedRows: 0 } };
      },
    );
    scenario.on(
      (url) => url.pathname === `/api/symbols/${symbol}/trades/older` && !url.searchParams.has("collectedOnly"),
      (request) => {
        const minWon = Number(new URL(request.url()).searchParams.get("minWon") ?? "0");
        const trades = minWon > 0 ? list.filter((t) => t.price * Math.abs(t.quantity) >= minWon) : list;
        return { body: { symbol, venue: "combined", coverage: "collected", trades, nextUntilSec: null, gaps: [] } };
      },
    );
  };
  tradesFor("005930", [print("10:00:02", 71_000, 10, "krx"), print("10:00:01", 71_000, 2_000, "krx")]);
  tradesFor("000660", [print("10:00:02", 190_000, 5, "krx"), print("10:00:01", 190_000, 600, "krx")]);

  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = (id: string, symbol: string): LayoutWindow => ({ id, link: null, kind: "chart", symbol, venue: "combined", period: "D", chartSettings: SETTINGS });
  const windows: LayoutWindow[] = [chart("cell-0", "005930"), chart("cell-1", "000660"), ...layout.windows.filter((w) => w.kind !== "chart"), { id: "trades", link: null, kind: "trades" }];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "체결");
  await expect(page.getByTestId("trades-window")).toHaveAttribute("data-symbol", "005930");
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByTestId("trade-filter-chip")).toHaveCount(0);

  await page.getByTestId("trades-settings-button").click();
  const pop = page.getByTestId("trades-settings");
  const minField = pop.getByTestId("trade-min-field");
  await minField.getByRole("button", { name: "직접" }).click();
  const minInput = minField.getByLabel("최소 금액 직접 입력");
  await expect(minInput).toBeFocused();
  await minInput.fill("5천만");
  await expect(minField).toContainText("= 50,000,000원");
  await minInput.press("ArrowUp");
  await expect(minInput).toHaveValue("1억");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("2,000");
  await pollSaved(() => (scenario.documents.uiState() as { tradesMinWon?: number }).tradesMinWon).toBe(100_000_000);

  await minInput.fill("2억");
  await expect(page.getByTestId("trades-window")).toContainText("2억 원 이상 체결이 아직 없습니다");
  await minInput.press("Escape");
  await expect(pop).toBeVisible();
  await expect(minInput).toHaveValue("1억");
  await minInput.press("Escape");
  await expect(pop).toHaveCount(0);

  const chip = page.getByTestId("trade-filter-chip");
  await expect(chip).toContainText("1억↑");

  await cell(page, 2).click();
  await expect(page.getByTestId("trades-window")).toHaveAttribute("data-symbol", "000660");
  await expect(chip).toContainText("1억↑");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("190,000");

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "체결");
  await expect(page.getByTestId("trades-window")).toHaveAttribute("data-symbol", "005930");
  await expect(page.getByTestId("trade-filter-chip")).toContainText("1억↑");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("2,000");

  await page.getByTestId("trade-filter-chip").getByRole("button", { name: "1억↑" }).click();
  await expect(page.getByTestId("trades-settings")).toBeVisible();
  await expect(page.getByTestId("trades-settings").getByTestId("trade-min-field").getByRole("button", { name: "1억" })).toBeFocused();
  await page.getByTestId("trades-settings").getByTestId("trade-min-field").getByRole("button", { name: "직접" }).click();
  await page.getByTestId("trades-settings").getByTestId("trade-min-field").getByLabel("최소 금액 직접 입력").fill("5억");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("trade-filter-chip")).toContainText("5억↑");
  await page.getByTestId("trade-filter-chip").getByRole("button", { name: "5억↑" }).click();
  await expect(page.getByTestId("trades-settings").getByTestId("trade-min-field").getByLabel("최소 금액 직접 입력")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("trades-window")).toContainText("5억 원 이상 체결이 아직 없습니다");
  const emptyReset = page.getByTestId("trade-tape").getByRole("button", { name: "필터 끄기" });
  await expect(emptyReset).toHaveClass(/win-text-btn/);
  await emptyReset.click();
  await expect(page.getByTestId("trade-filter-chip")).toHaveCount(0);
  await expect(rows(page)).toHaveCount(2);
});

test("높은 minWon에서 빈 older가 start-of-day를 돌려줘도 필터를 전체로 낮추면 이전 체결을 다시 불러온다", async ({ page, scenario }) => {
  const initial: TradePrint[] = Array.from({ length: 80 }, (_, index) => print(clockOf(36_000 - index), 100_000, 1_500, "krx"));
  const olderQueries: { untilSec: number; minWon: number }[] = [];
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", {
    body: { symbol: "005930", venue: "combined", trades: initial, skippedRows: 0 },
  });
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/trades/older" && !url.searchParams.has("collectedOnly"),
    (request) => {
      const params = new URL(request.url()).searchParams;
      const untilSec = Number(params.get("untilSec"));
      const minWon = Number(params.get("minWon"));
      olderQueries.push({ untilSec, minWon });
      const trades = minWon >= 500_000_000 ? [] : [print("09:50:00", 100_000, 20, "krx")];
      return { body: { symbol: "005930", venue: "combined", coverage: "collected", trades, nextUntilSec: null, gaps: [] } };
    },
  );
  await openTradesWindow(page, scenario);
  await expect(rows(page).first()).toContainText("10:00:00");
  expect(olderQueries).toHaveLength(0);

  await page.getByTestId("trades-settings-button").click();
  const minField = page.getByTestId("trades-settings").getByTestId("trade-min-field");
  await minField.getByRole("button", { name: "직접" }).click();
  await minField.getByLabel("최소 금액 직접 입력").fill("5억");
  await pollSaved(() => olderQueries.some((q) => q.minWon === 500_000_000)).toBe(true);
  await expect(page.getByTestId("trade-older")).toHaveAttribute("data-state", "start-of-day");

  await minField.getByRole("button", { name: "전체" }).click();
  const expectedUntilSec = 36_000 - 79 - 1;
  await pollSaved(() => olderQueries.some((q) => q.minWon === 0 && q.untilSec === expectedUntilSec)).toBe(true);
  await page.getByTestId("trade-tape").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(page.getByTestId("trades-window")).toContainText("09:50:00");
});

test("전체에서 1억을 거쳐 전체로 돌아와도 이미 보인 큰 체결이 계속 보이고 /trades 요청이 늘지 않는다", async ({ page, scenario }) => {
  const mixed: TradePrint[] = [
    print("10:00:04", 100_000, 20, "krx"),
    print("10:00:03", 100_000, 1_500, "krx"),
    print("10:00:02", 100_000, 400, "nxt"),
    print("10:00:01", 100_000, 15, "krx"),
  ];
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: mixed, skippedRows: 0 } });
  await openTradesWindow(page, scenario);
  await expect(rows(page)).toHaveCount(4);

  const tradeRequestCount = () => scenario.requests.filter((r) => new URL(r.url()).pathname === "/api/symbols/005930/trades").length;
  await pollSaved(tradeRequestCount).toBe(1);

  await page.getByTestId("trades-settings-button").click();
  const minGroup = page.getByTestId("trades-settings").getByRole("group", { name: "최소 체결 금액" });
  await minGroup.getByRole("button", { name: "1억" }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("10:00:03");
  await expect(rows(page).first()).toContainText("1,500");

  await minGroup.getByRole("button", { name: "전체" }).click();
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).nth(1)).toContainText("10:00:03");
  expect(tradeRequestCount()).toBe(1);
});

test("아래로 스크롤해 hold 중일 때 실시간 체결이 와도 첫 보이는 줄이 고정되고 새 체결 단추를 누르면 맨 위로 올라온다", async ({ page, scenario }) => {
  const many: TradePrint[] = Array.from({ length: 80 }, (_, index) => {
    const sec = 36_000 - index;
    const hh = String(Math.floor(sec / 3600)).padStart(2, "0");
    const mm = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
    const ss = String(sec % 60).padStart(2, "0");
    return print(`${hh}:${mm}:${ss}`, 70_000 + index * 10, 10 + index, "krx");
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: many, skippedRows: 0 } });
  const sub = await openTradesWindow(page, scenario);
  await expect(rows(page).first()).toContainText("10:00:00");

  const tape = page.getByTestId("trade-tape");
  await tape.evaluate((element) => {
    element.scrollTop = 240;
  });
  await expect(tape).toHaveAttribute("data-held", "");

  const firstVisibleRow = () =>
    tape.evaluate((element) => {
      const head = element.ownerDocument.querySelector<HTMLElement>("[data-testid=trades-window] .tr-head")!.getBoundingClientRect();
      const visible = [...element.querySelectorAll<HTMLElement>("[data-testid=trade-row]")].find((row) => row.getBoundingClientRect().bottom > head.bottom + 1);
      return visible ? { time: visible.querySelector(".tr-time")?.textContent ?? "", price: visible.dataset.price ?? "" } : null;
    });
  const anchored = await firstVisibleRow();
  expect(anchored).not.toBeNull();

  emit(scenario, sub, [live("10:00:05", 75_100, 100, "krx"), live("10:00:06", 75_200, -50, "krx")]);
  const pill = page.getByTestId("trade-new-pill");
  await expect(pill).toHaveText("새 체결 2건 ▲");
  expect(await firstVisibleRow()).toEqual(anchored);
  const pillTop = (await pill.boundingBox())!.y;
  const headBottom = await page.getByTestId("trades-window").locator(".tr-head").evaluate((head) => head.getBoundingClientRect().bottom);
  expect(pillTop).toBeGreaterThanOrEqual(headBottom);

  await pill.click();
  await expect(pill).toHaveCount(0);
  await expect(tape).not.toHaveAttribute("data-held");
  await expect.poll(() => tape.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(rows(page).first()).toContainText("10:00:06");
  await expect(rows(page).first()).toHaveAttribute("data-price", "75200");
});

const clockOf = (sec: number): string => {
  const hh = String(Math.floor(sec / 3600)).padStart(2, "0");
  const mm = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
  const ss = String(sec % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
};

test("열 머리는 스크롤 상자 밖에 있어 스크롤바가 그 아래에서 시작하고, 스크롤바가 있든 없든 열 끝이 행과 맞는다", async ({ page, scenario }) => {
  const many: TradePrint[] = Array.from({ length: 30 }, (_, index) => print(clockOf(36_000 - index), 70_000 + index * 10, 10 + index, "krx"));
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: many, skippedRows: 0 } });
  await openTradesWindow(page, scenario);
  await expect(rows(page).first()).toContainText("10:00:00");

  const frame = canvasWindow(page, "trades");
  const measure = () => page.getByTestId("trades-window").evaluate((win) => {
    const tape = win.querySelector<HTMLElement>("[data-testid=trade-tape]")!;
    const head = win.querySelector<HTMLElement>(".tr-head")!;
    const row = tape.querySelector<HTMLElement>("[data-testid=trade-row]")!;
    const headCells = [...head.querySelectorAll<HTMLElement>("[role=columnheader]")].map((cell) => cell.getBoundingClientRect());
    const rowCells = [...row.querySelectorAll<HTMLElement>(":scope > span")].slice(0, 3).map((cell) => cell.getBoundingClientRect());
    return {
      overflowing: tape.scrollHeight > tape.clientHeight + 1,
      headInTape: tape.contains(head),
      tapeTopMinusHeadBottom: Math.round(tape.getBoundingClientRect().top - head.getBoundingClientRect().bottom),
      leftGap: Math.round(Math.abs(headCells[0]!.left - rowCells[0]!.left)),
      rightGaps: [1, 2].map((index) => Math.round(Math.abs(headCells[index]!.right - rowCells[index]!.right))),
    };
  });
  const aligned = { headInTape: false, tapeTopMinusHeadBottom: 0, leftGap: 0, rightGaps: [0, 0] };

  await frame.evaluate((element) => {
    element.style.width = "360px";
    element.style.height = "320px";
  });
  await expect.poll(measure).toEqual({ overflowing: true, ...aligned });

  await frame.evaluate((element) => {
    element.style.height = "860px";
  });
  await expect.poll(measure).toEqual({ overflowing: false, ...aligned });
});

test("바닥까지 스크롤하면 /trades/older를 이어 불러 시각이 단조 감소하고 중복 없이 장 시작 문구가 뜬다", async ({ page, scenario }) => {
  const initial: TradePrint[] = Array.from({ length: 120 }, (_, index) => print(clockOf(36_000 - index), 71_000 - index, 10, "krx"));
  const page1: TradePrint[] = Array.from({ length: 50 }, (_, index) => print(clockOf(35_881 - index), 70_500 - index, 20, "krx"));
  const page2: TradePrint[] = Array.from({ length: 10 }, (_, index) => print(clockOf(35_831 - index), 70_000 - index, 30, "krx"));
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: initial, skippedRows: 0 } });
  const olderQueries: { untilSec: string | null; minWon: string | null }[] = [];
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/trades/older" && !url.searchParams.has("collectedOnly"),
    (request) => {
      const params = new URL(request.url()).searchParams;
      olderQueries.push({ untilSec: params.get("untilSec"), minWon: params.get("minWon") });
      const untilSec = Number(params.get("untilSec"));
      if (untilSec >= 35_881) {
        return { body: { symbol: "005930", venue: "combined", coverage: "collected", trades: page1, nextUntilSec: 35_831, gaps: [] } };
      }
      return { body: { symbol: "005930", venue: "combined", coverage: "collected", trades: page2, nextUntilSec: null, gaps: [] } };
    },
  );

  await openTradesWindow(page, scenario);
  await expect(rows(page).first()).toContainText("10:00:00");
  expect(olderQueries).toHaveLength(0);

  const tape = page.getByTestId("trade-tape");
  await tape.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await pollSaved(() => olderQueries.length).toBeGreaterThanOrEqual(1);
  expect(olderQueries[0]).toEqual({ untilSec: "35881", minWon: "0" });

  await tape.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await pollSaved(() => olderQueries.length).toBeGreaterThanOrEqual(2);
  await expect(page.getByTestId("trade-older")).toHaveAttribute("data-state", "start-of-day");
  await expect(page.getByTestId("trade-older")).toContainText("09:00:00 장 시작까지 모두 봤습니다");

  const visibleTimes = await tape.evaluate((element) =>
    [...element.querySelectorAll<HTMLElement>("[data-testid=trade-row] .tr-time")].map((node) => node.textContent ?? ""),
  );
  expect(visibleTimes.length).toBeGreaterThan(0);
  for (let i = 1; i < visibleTimes.length; i++) {
    expect(visibleTimes[i]! <= visibleTimes[i - 1]!).toBe(true);
  }
  expect(new Set(visibleTimes).size).toBe(visibleTimes.length);
});

test("3천만 필터에서는 minWon=30000000으로 요청하고 1억으로 깊이 내린 뒤 전체로 바꾸면 막힌 지점부터 전체 기준으로 요청한다", async ({ page, scenario }) => {
  const initialBig: TradePrint[] = Array.from({ length: 120 }, (_, index) => print(clockOf(36_000 - index), 100_000, 1_200, "krx"));
  const olderQueries: { untilSec: number; minWon: number }[] = [];
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: initialBig, skippedRows: 0 } });
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/trades/older" && !url.searchParams.has("collectedOnly"),
    (request) => {
      const params = new URL(request.url()).searchParams;
      const untilSec = Number(params.get("untilSec"));
      const minWon = Number(params.get("minWon"));
      olderQueries.push({ untilSec, minWon });
      if (minWon === 100_000_000) {
        return {
          body: {
            symbol: "005930",
            venue: "combined",
            coverage: "collected",
            trades: Array.from({ length: 20 }, (_, i) => print(clockOf(untilSec - i), 100_000, 1_500, "krx")),
            nextUntilSec: untilSec - 20,
            gaps: [],
          },
        };
      }
      if (minWon === 30_000_000) {
        return { body: { symbol: "005930", venue: "combined", coverage: "collected", trades: [print(clockOf(untilSec), 100_000, 400, "krx")], nextUntilSec: untilSec - 5, gaps: [] } };
      }
      return { body: { symbol: "005930", venue: "combined", coverage: "collected", trades: [print(clockOf(untilSec), 100_000, 10, "krx")], nextUntilSec: null, gaps: [] } };
    },
  );

  scenario.documents.saveUiState({ ...scenario.documents.uiState(), tradesMinAmount: "100m" });
  await openTradesWindow(page, scenario);
  await expect(rows(page).first()).toContainText("10:00:00");
  expect(olderQueries).toHaveLength(0);

  const tape = page.getByTestId("trade-tape");
  await tape.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await pollSaved(() => olderQueries.some((q) => q.minWon === 100_000_000)).toBe(true);
  expect(olderQueries[0]).toEqual({ untilSec: 35_881, minWon: 100_000_000 });

  await page.getByTestId("trades-settings-button").click();
  const minGroup = page.getByTestId("trades-settings").getByRole("group", { name: "최소 체결 금액" });
  await minGroup.getByRole("button", { name: "3천만" }).click();
  await pollSaved(() => olderQueries.some((q) => q.minWon === 30_000_000)).toBe(true);
  expect(olderQueries.find((q) => q.minWon === 30_000_000)).toEqual({ untilSec: 86_399, minWon: 30_000_000 });

  await minGroup.getByRole("button", { name: "전체" }).click();
  await pollSaved(() => olderQueries.some((q) => q.minWon === 0)).toBe(true);
  expect(olderQueries.find((q) => q.minWon === 0)).toEqual({ untilSec: 86_399, minWon: 0 });
  await expect(page.getByTestId("trade-older")).toHaveAttribute("data-state", "start-of-day");
});

test("수집 안 된 종목은 안내 문구를 보이고 390px 폭에서 머리·새 체결 단추·상태 줄 가로 넘침이 없다", async ({ page, scenario }) => {
  const initial: TradePrint[] = Array.from({ length: 80 }, (_, index) => print(clockOf(36_000 - index), 71_000 - index, 10, "krx"));
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: initial, skippedRows: 0 } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades/older" && !url.searchParams.has("collectedOnly"), {
    body: { symbol: "005930", venue: "combined", coverage: "symbol_not_collected", trades: [], nextUntilSec: null, gaps: [] },
  });

  const sub = await openTradesWindow(page, scenario);
  await expect(rows(page).first()).toContainText("10:00:00");

  const frame = canvasWindow(page, "trades");
  await frame.evaluate((element) => {
    element.style.width = "390px";
    element.style.height = "420px";
  });

  const tape = page.getByTestId("trade-tape");
  await tape.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(tape).toHaveAttribute("data-held", "");
  await expect(page.getByTestId("trade-older")).toHaveAttribute("data-state", "unavailable");
  await expect(page.getByTestId("trade-older")).toContainText("이 종목은 자료가 없습니다");

  emit(scenario, sub, [live("10:00:10", 72_000, 50, "krx")]);
  await expect(page.getByTestId("trade-new-pill")).toHaveText("새 체결 1건 ▲");

  const overflow = await page.getByTestId("trades-window").evaluate((win) => {
    const winBox = win.getBoundingClientRect();
    const head = win.querySelector<HTMLElement>(".win-summary")!;
    const pill = win.querySelector<HTMLElement>("[data-testid=trade-new-pill]")!;
    const older = win.querySelector<HTMLElement>("[data-testid=trade-older]")!;
    const pillBox = pill.getBoundingClientRect();
    const olderBox = older.getBoundingClientRect();
    return {
      headOverflow: head.scrollWidth > head.clientWidth + 1,
      pillOverflow: pillBox.left < winBox.left - 1 || pillBox.right > winBox.right + 1,
      olderOverflow: older.scrollWidth > older.clientWidth + 1 || olderBox.right > winBox.right + 1,
    };
  });
  expect(overflow).toEqual({ headOverflow: false, pillOverflow: false, olderOverflow: false });
});

test("미수집 종목도 API 폴백 응답이면 cursor를 이어 보내 과거 체결을 끝까지 불러온다", async ({ page, scenario }) => {
  const initial: TradePrint[] = Array.from({ length: 120 }, (_, index) => print(clockOf(36_000 - index), 71_000 - index, 10, "krx"));
  const olderQueries: Array<{ untilSec: number; cursor: string | null }> = [];
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", {
    body: {
      symbol: "005930",
      venue: "combined",
      trades: initial,
      skippedRows: 0,
      nextCursor: "API_CURSOR_1",
      nextUntilSec: 35_881,
    },
  });
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/trades/older" && !url.searchParams.has("collectedOnly"),
    (request) => {
      const params = new URL(request.url()).searchParams;
      const untilSec = Number(params.get("untilSec"));
      const cursor = params.get("cursor");
      olderQueries.push({ untilSec, cursor });
      if (cursor === "API_CURSOR_1") {
        return {
          body: {
            symbol: "005930",
            venue: "combined",
            coverage: "symbol_not_collected",
            source: "api",
            trades: Array.from({ length: 60 }, (_, index) => print(clockOf(35_881 - index), 70_500 - index, 12, "krx")),
            nextUntilSec: 35_821,
            nextCursor: "API_CURSOR_2",
            gaps: [],
          },
        };
      }
      return {
        body: {
          symbol: "005930",
          venue: "combined",
          coverage: "symbol_not_collected",
          source: "api",
          trades: [print(clockOf(35_821), 70_400, 15, "krx"), print("09:00:00", 70_000, 20, "krx")],
          nextUntilSec: null,
          gaps: [],
        },
      };
    },
  );

  await openTradesWindow(page, scenario);
  await expect(rows(page).first()).toContainText("10:00:00");
  expect(olderQueries).toHaveLength(0);

  const tape = page.getByTestId("trade-tape");
  await tape.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await pollSaved(() => olderQueries.length >= 1).toBe(true);
  expect(olderQueries[0]).toEqual({ untilSec: 35_881, cursor: "API_CURSOR_1" });

  await tape.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await pollSaved(() => olderQueries.length >= 2).toBe(true);
  expect(olderQueries[1]).toEqual({ untilSec: 35_821, cursor: "API_CURSOR_2" });

  await expect(page.getByTestId("trade-older")).toHaveAttribute("data-state", "start-of-day");
  await expect(page.getByTestId("trade-older")).toContainText("09:00:00 장 시작까지 모두 봤습니다");
});

test("이전 체결 페이지가 0건을 돌려줘도 새 커서로 다음 페이지를 자동 이어 부른다", async ({ page, scenario }) => {
  const initial: TradePrint[] = Array.from({ length: 120 }, (_, index) => print(clockOf(36_000 - index), 100_000, 1_200, "krx"));
  const olderQueries: Array<{ untilSec: number; cursor: string | null }> = [];
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", {
    body: {
      symbol: "005930",
      venue: "combined",
      trades: initial,
      skippedRows: 0,
      nextCursor: "EMPTY_CURSOR_1",
      nextUntilSec: 35_880,
    },
  });
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/trades/older" && !url.searchParams.has("collectedOnly"),
    (request) => {
      const params = new URL(request.url()).searchParams;
      const untilSec = Number(params.get("untilSec"));
      const cursor = params.get("cursor");
      olderQueries.push({ untilSec, cursor });
      if (cursor === "EMPTY_CURSOR_1") {
        return {
          body: {
            symbol: "005930",
            venue: "combined",
            coverage: "symbol_not_collected",
            source: "api",
            trades: [],
            nextUntilSec: 35_880,
            nextCursor: "EMPTY_CURSOR_2",
            gaps: [],
          },
        };
      }
      return {
        body: {
          symbol: "005930",
          venue: "combined",
          coverage: "symbol_not_collected",
          source: "api",
          trades: [print("09:05:00", 100_000, 1_500, "krx")],
          nextUntilSec: null,
          gaps: [],
        },
      };
    },
  );

  await openTradesWindow(page, scenario);
  await expect(rows(page).first()).toContainText("10:00:00");

  const tape = page.getByTestId("trade-tape");
  await tape.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });

  await pollSaved(() => olderQueries.length).toBe(2);
  expect(olderQueries).toEqual([
    { untilSec: 35_880, cursor: "EMPTY_CURSOR_1" },
    { untilSec: 35_880, cursor: "EMPTY_CURSOR_2" },
  ]);
  await expect(page.getByTestId("trade-older")).toHaveAttribute("data-state", "start-of-day");
  await expect(page.getByTestId("trades-window")).toContainText("09:05:00");
});

test("최소 금액 필터가 저장된 상태로 진입해 초기 /trades가 0건이어도 다음 커서로 과거 체결을 불러온다", async ({ page, scenario }) => {
  const olderQueries: Array<{ untilSec: number; minWon: number; cursor: string | null }> = [];
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", {
    body: {
      symbol: "005930",
      venue: "combined",
      trades: [],
      skippedRows: 0,
      nextCursor: "FILTERED_INIT_1",
      nextUntilSec: 35_000,
    },
  });
  scenario.on(
    (url) => url.pathname === "/api/symbols/005930/trades/older" && !url.searchParams.has("collectedOnly"),
    (request) => {
      const params = new URL(request.url()).searchParams;
      const untilSec = Number(params.get("untilSec"));
      const minWon = Number(params.get("minWon"));
      const cursor = params.get("cursor");
      olderQueries.push({ untilSec, minWon, cursor });
      return {
        body: {
          symbol: "005930",
          venue: "combined",
          coverage: "symbol_not_collected",
          source: "api",
          trades: [print("09:15:00", 100_000, 1_500, "krx")],
          nextUntilSec: null,
          gaps: [],
        },
      };
    },
  );

  scenario.documents.saveUiState({ ...scenario.documents.uiState(), tradesMinAmount: "100m" });
  await openTradesWindow(page, scenario);

  await pollSaved(() => olderQueries.length).toBe(1);
  expect(olderQueries[0]).toEqual({ untilSec: 35_000, minWon: 100_000_000, cursor: "FILTERED_INIT_1" });
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("09:15:00");
  await expect(page.getByTestId("trade-older")).toHaveAttribute("data-state", "start-of-day");
});

test("체결 목록이 넘치면 마우스를 올릴 때만 막대가 겹쳐 뜨고 끌면 목록이 움직인다", async ({ page, scenario }) => {
  const initial: TradePrint[] = Array.from({ length: 200 }, (_, index) => print(clockOf(36_000 - index), 71_000 - index, 10, "krx"));
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: initial, skippedRows: 0 } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades/older" && !url.searchParams.has("collectedOnly"), {
    body: { symbol: "005930", venue: "combined", coverage: "symbol_not_collected", trades: [], nextUntilSec: null, gaps: [] },
  });
  await openTradesWindow(page, scenario);
  await expect(rows(page).first()).toContainText("10:00:00");
  await expectOverlayScrollbar(page, page.getByTestId("trade-tape"), page.getByTestId("trade-body").locator("[data-overlay-scrollbar]"));
});
