import type { Page } from "@playwright/test";
import { setVisible, type FakeFeedHub } from "./fixtures/feed-hub";
import { bookFrame, exchangeBookFrame, IP_REJECTED, type SyntheticKiwoom, TOKEN_OK, tradeFrame } from "./fixtures/kiwoom-direct/synthetic";
import { APP_ORIGIN, appFrameCount, CODE, hubStreams, kstMs, marketLayout, OTHER, postToEngine, registeredSymbols, seedVaultKeys, sendTo, showDirectMeta, test, timedTrade, tradingMs, tradingStamp } from "./fixtures/direct-app";
import { fingerprintOf, KEY_ONE } from "./fixtures/vault-engine";
import { activateWindow, cell, DEFAULT_LAYOUT_ID, expect, fixedWait, pickDesktopVenue, type Scenario, shellAlert, openShellAlert } from "./harness";

void APP_ORIGIN;

const BOOK_KEY = `book|combined|${CODE}`;
const chip = (page: import("@playwright/test").Page) => page.getByTestId("relay-limit-chip");

async function open(page: import("@playwright/test").Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function openWithKey(page: import("@playwright/test").Page, book: boolean) {
  await seedVaultKeys(page, [KEY_ONE]);
  await open(page);
  if (book) {
    await activateWindow(page, /^10호가/);
    await expect(page.getByTestId("book-window")).toBeVisible();
  }
}

const hexOf = async (appKey: string) => Buffer.from(await fingerprintOf(appKey), "base64url").toString("hex");

test("키 하나가 주인이 되면 직결로 호가를 받고 허브에는 그 종목 구독이 남지 않는다", async ({ page, context, scenario, kiwoom, hub, owners }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await seedVaultKeys(page, [KEY_ONE]);
  await open(page);
  await activateWindow(page, /^10호가/);
  await expect(page.getByTestId("book-total-ask")).toHaveText("1,000");

  await expect.poll(() => owners.of("claim").length).toBe(1);
  expect(owners.of("claim")[0]!.body).toMatchObject({ broker: "kiwoom", keyFingerprint: await hexOf(KEY_ONE.appKey), place: "web", takeover: false });
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  expect(kiwoom.liveSockets().flatMap((socket) => kiwoom.registered(socket))).toContain(`0D:${CODE}_AL`);

  sendTo(kiwoom, KEY_ONE.appKey, bookFrame(CODE, 70_000));
  await expect(page.getByTestId("book-total-ask")).toHaveText("5,100");
  await expect(page.getByTestId("book-total-bid")).toHaveText("4,200");
  await expect.poll(() => hubStreams(hub).includes(BOOK_KEY)).toBe(false);
  await expect(chip(page)).toHaveCount(0);
});

test("다른 화면에 가거나 탭을 가렸다 돌아와도 직결 등록과 소켓을 지키고 허브를 거치지 않는다", async ({ page, context, scenario, kiwoom, hub }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, true);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  sendTo(kiwoom, KEY_ONE.appKey, bookFrame(CODE, 70_000));
  await expect(page.getByTestId("book-total-ask")).toHaveText("5,100");
  await expect.poll(() => hubStreams(hub).includes(BOOK_KEY)).toBe(false);
  const sockets = kiwoom.sockets.length;
  const removals = () => kiwoom.sockets.flatMap((socket) => socket.received).filter((message) => message.trnm === "REMOVE").length;
  const rail = page.getByRole("navigation", { name: "옆 막대" });

  await rail.getByRole("link", { name: "히트맵", exact: true }).click();
  await expect(page).toHaveURL(/\/heatmap/);
  await setVisible(page, false);
  await fixedWait(page, 1_000, "등록 해제는 50ms 묶음으로 나가므로 해제가 오지 않는지 보려면 실제 시간이 지나야 한다");
  expect(registeredSymbols(kiwoom).has(CODE)).toBe(true);
  sendTo(kiwoom, KEY_ONE.appKey, exchangeBookFrame(CODE, 70_000, { ask: 21, bid: 22 }, { ask: 31, bid: 32 }));
  await setVisible(page, true);
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "차트", exact: true }).click();

  await expect(page.getByTestId("book-total-ask")).not.toHaveText("5,100");
  expect(hubStreams(hub)).not.toContain(BOOK_KEY);
  expect(removals()).toBe(0);
  expect(kiwoom.sockets.length).toBe(sockets);
});

test("한 번도 앞에 나오지 않은 창의 종목도 작업 영역에 있으면 직결로 등록되고, 창을 누르면 허브를 거치지 않는다", async ({ page, context, scenario, kiwoom, hub }) => {
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [OTHER] }] });
  marketLayout(scenario, { chart: { symbol: OTHER, period: "D" } });
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...saved, windows: saved.windows.filter((window) => window.kind !== "trades"), revision: saved.revision + 1 });
  let releaseBookWindowCode: () => void = () => {};
  const bookWindowCodeGate = new Promise<void>((resolve) => { releaseBookWindowCode = resolve; });
  let bookWindowCodeAsked = false;
  await page.route(/\/assets\/BookWindow-[^/]+\.js$/, async (route) => {
    bookWindowCodeAsked = true;
    await bookWindowCodeGate;
    await route.continue();
  });
  await openWithKey(page, false);
  await expect.poll(() => bookWindowCodeAsked).toBe(true);
  await expect(page.getByTestId("book-window")).toHaveCount(0);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);

  releaseBookWindowCode();
  await activateWindow(page, /^10호가/);
  await expect(page.getByTestId("book-total-ask")).toHaveText("1,000");
  sendTo(kiwoom, KEY_ONE.appKey, bookFrame(CODE, 70_000));
  await expect(page.getByTestId("book-total-ask")).toHaveText("5,100");
  expect(hubStreams(hub)).not.toContain(BOOK_KEY);
});

test("KRX·NXT 10호가창은 거래소별 0D를 추가 등록하고, 도착 전 추출 호가와 빈 거래소 유지도 동작한다", async ({ page, context, scenario, kiwoom, hub }) => {
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE] }] });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } });
  await openWithKey(page, true);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  const book = page.getByTestId("book-window");
  const ask = book.getByTestId("book-total-ask");
  const bid = book.getByTestId("book-total-bid");
  const send = (krx: { ask: number; bid: number }, nxt: { ask: number; bid: number }) => sendTo(kiwoom, KEY_ONE.appKey, exchangeBookFrame(CODE, 70_000, krx, nxt));
  const registeredBooks = () =>
    new Set(kiwoom.liveSockets().flatMap((socket) => kiwoom.registered(socket)).filter((entry) => entry.startsWith("0D:") && entry.includes(CODE)));

  await pickDesktopVenue(page, "KRX");
  await expect.poll(registeredBooks).toEqual(new Set([`0D:${CODE}_AL`, `0D:${CODE}`]));
  await expect.poll(() => hubStreams(hub).some((stream) => stream.startsWith("book|"))).toBe(false);
  send({ ask: 21, bid: 22 }, { ask: 31, bid: 32 });
  await expect(ask).toHaveText("210");
  await expect(bid).toHaveText("220");
  send({ ask: 0, bid: 0 }, { ask: 33, bid: 34 });
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 71_400, { "11": "+1400", "9081": "KRX" }));
  await expect(page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${CODE}"]`)).toContainText("71,400");
  await expect(ask).toHaveText("210");
  await expect(bid).toHaveText("220");

  await pickDesktopVenue(page, "NXT");
  await expect.poll(registeredBooks).toEqual(new Set([`0D:${CODE}_AL`, `0D:${CODE}`, `0D:${CODE}_NX`]));
  send({ ask: 41, bid: 42 }, { ask: 51, bid: 52 });
  await expect(ask).toHaveText("510");
  await expect(bid).toHaveText("520");
  await expect(book.getByTestId("price-ladder")).toContainText("51");
  send({ ask: 41, bid: 42 }, { ask: 61, bid: 62 });
  await expect(ask).toHaveText("610");
  await expect(bid).toHaveText("620");
  send({ ask: 0, bid: 0 }, { ask: 0, bid: 0 });
  await expect(ask).toHaveText("0");
  await expect(book.getByTestId("feed-rejected")).toHaveCount(0);

  expect(hubStreams(hub).filter((stream) => stream.startsWith("book|"))).toEqual([]);
});

test("claim이 409 key_in_use면 토큰을 받지 않고 호가는 허브에서 온다", async ({ page, context, scenario, kiwoom, hub, owners }) => {
  await showDirectMeta(context);
  owners.answers.claim = { status: 409, body: { code: "key_in_use", place: "app", sinceMs: 1_700_000_000_000 } };
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, true);
  await expect.poll(() => owners.of("claim").length).toBeGreaterThan(0);
  await expect.poll(() => hubStreams(hub).includes(BOOK_KEY)).toBe(true);
  hub.push({ channel: "book", venue: "combined", symbol: CODE }, { channel: "book", data: { atMs: kstMs("10:00:05"), asks: [{ price: 71_500, quantity: 321 }], bids: [{ price: 71_400, quantity: 654 }], totalAskQuantity: 4_321, totalBidQuantity: 8_765, expected: null } });
  await expect(page.getByTestId("book-total-ask")).toHaveText("4,321");
  expect(kiwoom.tokenRequests).toHaveLength(0);
  expect(kiwoom.sockets).toHaveLength(0);
  await expect(chip(page)).toBeVisible();
});

test("자리가 모자라 밀려난 종목은 허브로 가고 자리를 받은 종목은 직결로 간다", async ({ page, context, scenario, kiwoom, hub }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: OTHER, period: "D" } });
  await openWithKey(page, true);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE) && registeredSymbols(kiwoom).has(OTHER)).toBe(true);
  await expect.poll(() => hubStreams(hub).includes(BOOK_KEY)).toBe(false);
  await expect.poll(() => hubStreams(hub).includes(`bars|combined|${OTHER}`)).toBe(false);

  const fillers = Array.from({ length: 197 }, (_, index) => `${100_000 + index}`);
  await postToEngine(page, { type: "command", id: 900, command: { type: "want_symbols", symbols: [CODE, ...fillers, OTHER] } });
  await expect.poll(() => registeredSymbols(kiwoom).has(OTHER)).toBe(false);
  await expect.poll(() => hubStreams(hub).includes(`bars|combined|${OTHER}`)).toBe(true);
  expect(registeredSymbols(kiwoom).has(CODE)).toBe(true);
  expect(hubStreams(hub)).not.toContain(BOOK_KEY);
});

test("발급이 8050으로 막히면 모든 소켓이 닫히고 호가는 허브로 넘어가며 화면은 마지막 값을 지킨다", async ({ page, context, scenario, kiwoom, hub }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, true);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  sendTo(kiwoom, KEY_ONE.appKey, bookFrame(CODE, 70_000));
  await expect(page.getByTestId("book-total-ask")).toHaveText("5,100");

  kiwoom.tokenBody = () => IP_REJECTED;
  await postToEngine(page, { type: "command", id: 901, command: { type: "reconnect" } });
  await expect.poll(() => kiwoom.liveSockets().length).toBe(0);
  await expect(page.getByTestId("book-total-ask")).toHaveText("5,100");
  await expect.poll(() => hubStreams(hub).includes(BOOK_KEY)).toBe(true);
  hub.push({ channel: "book", venue: "combined", symbol: CODE }, { channel: "book", data: { atMs: kstMs("10:00:05"), asks: [{ price: 71_500, quantity: 321 }], bids: [{ price: 71_400, quantity: 654 }], totalAskQuantity: 4_321, totalBidQuantity: 8_765, expected: null } });
  await expect(page.getByTestId("book-total-ask")).toHaveText("4,321");
});

test("1분 차트는 씨앗 봉 위에 직결 체결로 고가·거래량을 바꾸고 다음 분 체결로 새 봉을 연다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "1m" }, bars: { history: 5, current: { o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 1_000 }, asOfClock: "09:30:10" } });
  await openWithKey(page, false);
  const chart = cell(page).locator("[data-bar-count]");
  await expect(chart).toHaveAttribute("data-bar-count", "6");
  await expect(chart).toHaveAttribute("data-last-volume", "1000");
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);

  sendTo(kiwoom, KEY_ONE.appKey, timedTrade(CODE, 70_900, "09:30:05", 50));
  sendTo(kiwoom, KEY_ONE.appKey, timedTrade(CODE, 71_300, "09:30:15", 5));
  sendTo(kiwoom, KEY_ONE.appKey, timedTrade(CODE, 71_500, "09:30:40", 3));
  await expect(chart).toHaveAttribute("data-last-close", "71500");
  await expect(chart).toHaveAttribute("data-last-volume", "1008");
  await expect(chart).toHaveAttribute("data-bar-count", "6");
  await expect(chart).toHaveAttribute("data-last-bar-t", String(kstMs("09:30:00") / 1000));

  sendTo(kiwoom, KEY_ONE.appKey, timedTrade(CODE, 71_600, "09:31:05", 4));
  await expect(chart).toHaveAttribute("data-last-bar-t", String(kstMs("09:31:00") / 1000));
  await expect(chart).toHaveAttribute("data-last-close", "71600");
  await expect(chart).toHaveAttribute("data-last-volume", "4");
  await expect(chart).toHaveAttribute("data-bar-count", "7");
});

for (const { label, exchange, other } of [{ label: "KRX", exchange: "KRX", other: "NXT" }, { label: "NXT", exchange: "NXT", other: "KRX" }] as const) {
  test(`${label} 1분 차트는 직결로 그 거래소 체결만 받아 바로 바뀌고 자리를 더 쓰지 않는다`, async ({ page, context, scenario, kiwoom }) => {
    await showDirectMeta(context);
    scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } });
    marketLayout(scenario, { chart: { symbol: CODE, period: "1m" }, bars: { history: 5, current: { o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 1_000 }, asOfClock: "09:30:10" } });
    await openWithKey(page, false);
    await pickDesktopVenue(page, label);
    const chart = cell(page).locator("[data-bar-count]");
    await expect(chart).toHaveAttribute("data-bar-count", "6");
    await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
    const trade = (venue: string, price: number, clock: string, quantity: number) => sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, price, { "20": clock.replaceAll(":", ""), "15": `+${quantity}`, "9081": venue }));

    trade(exchange, 71_300, "09:30:15", 5);
    trade(other, 79_000, "09:30:20", 700);
    trade(exchange, 71_500, "09:30:40", 3);
    await expect(chart).toHaveAttribute("data-last-close", "71500");
    await expect(chart).toHaveAttribute("data-last-volume", "1008");
    trade(other, 79_000, "09:31:01", 700);
    trade(exchange, 71_600, "09:31:05", 4);
    await expect(chart).toHaveAttribute("data-last-bar-t", String(kstMs("09:31:00") / 1000));
    await expect(chart).toHaveAttribute("data-last-close", "71600");
    await expect(chart).toHaveAttribute("data-last-volume", "4");
    await expect(chart).toHaveAttribute("data-bar-count", "7");
    const registered = kiwoom.sockets.flatMap((socket) => kiwoom.registered(socket)).filter((entry) => entry.startsWith("0B:") && entry.includes(CODE));
    expect(new Set(registered)).toEqual(new Set([`0B:${CODE}_AL`]));
  });
}

test("10호가창의 당일 요약은 직결 체결로 바로 바뀌고 허브 시세를 쓰지 않는다", async ({ page, context, scenario, kiwoom, hub }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, true);
  const info = (label: string) => page.getByTestId("ladder-info").and(page.locator(`[data-label="${label}"]`)).locator("b");
  await expect(info("거래량")).toHaveText("123만");
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect.poll(() => hubStreams(hub).includes(`quote|combined|${CODE}`)).toBe(false);
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 72_500, { "20": "100005", "11": "+2500", "13": "4560000", "14": "320000", "16": "+70300", "17": "+72700", "18": "-69800" }));
  await expect(info("시가")).toHaveText("70,300");
  await expect(info("고가")).toHaveText("72,700");
  await expect(info("저가")).toHaveText("69,800");
  await expect(info("거래량")).toHaveText("456만");
  await expect(info("거래대금")).toHaveText("3,200억");
});

test("60분 차트는 구간 도중에 열려도 직결 체결마다 마지막 봉이 현재가를 따라간다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "60m" }, bars: { history: 30, current: { o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 1_000 }, asOfClock: "09:30:10" } });
  await openWithKey(page, false);
  const chart = cell(page).locator("[data-bar-count]");
  await expect(chart).toHaveAttribute("data-bar-count", "2");
  await expect(chart).toHaveAttribute("data-last-volume", "4000");
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);

  sendTo(kiwoom, KEY_ONE.appKey, timedTrade(CODE, 71_500, "09:30:40", 3));
  await expect(chart).toHaveAttribute("data-last-close", "71500");
  await expect(chart).toHaveAttribute("data-last-volume", "4003");
  sendTo(kiwoom, KEY_ONE.appKey, timedTrade(CODE, 70_500, "09:31:05", 4));
  await expect(chart).toHaveAttribute("data-last-close", "70500");
  await expect(chart).toHaveAttribute("data-last-volume", "4007");
  await expect(chart).toHaveAttribute("data-last-bar-t", String(kstMs("09:00:00") / 1000));
  await expect(chart).toHaveAttribute("data-bar-count", "2");
});

test("meta tikk-direct가 없으면 숨은 금고 창도 claim도 토큰도 없고 호가는 허브에서 온다", async ({ page, scenario, kiwoom, hub, owners }) => {
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, true);
  await expect.poll(() => hubStreams(hub).includes(BOOK_KEY)).toBe(true);
  hub.push({ channel: "book", venue: "combined", symbol: CODE }, { channel: "book", data: { atMs: kstMs("10:00:05"), asks: [{ price: 71_500, quantity: 321 }], bids: [{ price: 71_400, quantity: 654 }], totalAskQuantity: 4_321, totalBidQuantity: 8_765, expected: null } });
  await expect(page.getByTestId("book-total-ask")).toHaveText("4,321");
  expect(await appFrameCount(page)).toBe(0);
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(owners.calls).toEqual([]);
  expect(kiwoom.tokenRequests).toHaveLength(0);
  expect(kiwoom.sockets).toHaveLength(0);
});

test("키 사용자의 관심종목은 직결 0B로 갱신되고 직결이 끊기면 허브 quote로 이어받았다가 복구되면 직결로 돌아온다", async ({ page, context, scenario, kiwoom, hub }) => {
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE] }] });
  scenario.on((url) => url.pathname === "/api/quotes", () => ({
    body: [{ symbol: CODE, price: 70_000, change: 0, changeRate: 0, volume: 1_000_000, t: kstMs("09:59:50") / 1000, source: "polled", venue: "combined" }],
  }));
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);

  const watch = page.getByRole("complementary", { name: "관심종목" });
  const row = watch.locator(`li[data-code="${CODE}"]`);
  const quoteKey = `quote|combined|${CODE}`;
  await expect(row).toContainText("70,000");
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect.poll(() => hubStreams(hub).includes(quoteKey)).toBe(false);

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 71_500, { "11": "+1500", "13": "1200000" }));
  await expect(row).toContainText("71,500");

  kiwoom.tokenBody = () => IP_REJECTED;
  await postToEngine(page, { type: "command", id: 902, command: { type: "reconnect" } });
  await expect.poll(() => kiwoom.liveSockets().length).toBe(0);
  await expect.poll(() => hubStreams(hub).includes(quoteKey)).toBe(true);

  hub.push(
    { channel: "quote", venue: "combined", symbol: CODE },
    {
      channel: "quote",
      data: {
        atMs: kstMs("10:00:05"),
        price: 72_300,
        previousClose: 70_000,
        open: 70_100,
        high: 72_400,
        low: 70_000,
        volume: 1_400_000,
        tradedWon: 101_000_000_000,
      },
    },
  );
  await expect(row).toContainText("72,300");

  kiwoom.tokenBody = (appKey, attempt) => TOKEN_OK(`SYNTH-TOKEN-${appKey}-${attempt}`);
  await postToEngine(page, { type: "command", id: 903, command: { type: "reconnect" } });
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect.poll(() => hubStreams(hub).includes(quoteKey)).toBe(false);

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 73_100, { "20": "100010", "11": "+3100", "13": "1600000" }));
  await expect(row).toContainText("73,100");
  expect(
    scenario.requests.filter((r) => {
      const url = new URL(r.url());
      return url.pathname === "/api/quotes" && (url.searchParams.get("symbols") ?? "").split(",").includes(CODE);
    }),
  ).toHaveLength(1);
});

test("키 사용자의 직결 자리를 넘친 종목을 허브도 거절하면 초기 값을 두고 자리 칩이 종목을 알린다", async ({ page, context, scenario, kiwoom, hub }) => {
  hub.rejects.set(OTHER, "not_collected");
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE, OTHER] }] });
  scenario.on((url) => url.pathname === "/api/quotes", (request) => {
    const requested = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
    return {
      body: requested.map((symbol) => ({
        symbol,
        price: symbol === OTHER ? 180_000 : 70_000,
        change: 0,
        changeRate: 0,
        volume: 1_000_000,
        t: kstMs("09:59:50") / 1000,
        source: "polled",
        venue: "combined",
      })),
    };
  });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);

  const watch = page.getByRole("complementary", { name: "관심종목" });
  const seatedRow = watch.locator(`li[data-code="${CODE}"]`);
  const overflowRow = watch.locator(`li[data-code="${OTHER}"]`);
  await expect(seatedRow).toContainText("70,000");
  await expect(overflowRow).toContainText("180,000");
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE) && registeredSymbols(kiwoom).has(OTHER)).toBe(true);

  const fillers = Array.from({ length: 199 }, (_, index) => `${100_000 + index}`);
  await postToEngine(page, { type: "command", id: 904, command: { type: "want_symbols", symbols: [CODE, ...fillers, OTHER] } });
  await expect.poll(() => registeredSymbols(kiwoom).has(OTHER)).toBe(false);

  await expect(overflowRow).toContainText("180,000");
  await expect(overflowRow).not.toContainText("실시간");
  await expect(shellAlert(page)).toHaveAttribute("data-alert", "overflow");
  const panel = await openShellAlert(page);
  await expect(panel.getByTestId("shell-alert-stopped")).toContainText("실시간으로 못 보는 종목");
});

test("직결이 끊기고 허브가 거절해도 관심종목 줄은 그대로이고, 15초 넘게 못 돌아오면 위 막대만 알렸다가 다시 붙으면 사라진다", async ({ page, context, scenario, kiwoom, hub }) => {
  hub.rejects.set(CODE, "not_collected");
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE] }] });
  scenario.on((url) => url.pathname === "/api/quotes", () => ({
    body: [{ symbol: CODE, price: 70_000, change: 0, changeRate: 0, volume: 1_000_000, t: kstMs("09:59:50") / 1000, source: "polled", venue: "combined" }],
  }));
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await page.clock.install({ time: new Date(kstMs("10:00:00")) });
  await openWithKey(page, false);

  const row = page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${CODE}"]`);
  const shownText = async () => (await row.innerText()).replace(/\s+/g, " ");
  const askedHub = () => hub.messages().some((m) => m.type === "subscribe" && m.channel === "quote" && m.symbol === CODE);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect(row).toContainText("70,000");
  const steady = await shownText();

  kiwoom.onWsMessage = (message) => {
    if (message.trnm === "LOGIN") for (const socket of kiwoom.liveSockets()) socket.close();
  };
  for (const socket of kiwoom.liveSockets()) socket.close();
  await expect.poll(askedHub).toBe(true);
  expect(await shownText()).toBe(steady);
  await expect(row.locator(".bg-warning")).toHaveCount(0);
  await expect(shellAlert(page)).toHaveCount(0);

  await page.clock.runFor(16_000);
  await expect(shellAlert(page)).toHaveText("실시간 멈춤");
  expect(await shownText()).toBe(steady);
  await expect((await openShellAlert(page)).getByTestId("shell-alert-stopped")).toContainText("삼성전자");
  await page.keyboard.press("Escape");

  kiwoom.onWsMessage = undefined;
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE), { timeout: 30_000 }).toBe(true);
  await expect(shellAlert(page)).toHaveCount(0);
  expect(await shownText()).toBe(steady);
});

test("키움 WebSocket이 직접 끊기면 8050 없이도 관심종목이 허브 quote로 넘어가고 재연결되면 직결로 돌아온다", async ({ page, context, scenario, kiwoom, hub }) => {
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE] }] });
  scenario.on((url) => url.pathname === "/api/quotes", () => ({
    body: [{ symbol: CODE, price: 70_000, change: 0, changeRate: 0, volume: 1_000_000, t: kstMs("09:59:50") / 1000, source: "polled", venue: "combined" }],
  }));
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);

  const watch = page.getByRole("complementary", { name: "관심종목" });
  const row = watch.locator(`li[data-code="${CODE}"]`);
  const quoteKey = `quote|combined|${CODE}`;
  await expect(row).toContainText("70,000");
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect.poll(() => hubStreams(hub).includes(quoteKey)).toBe(false);

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 71_500, { "11": "+1500", "13": "1200000" }));
  await expect(row).toContainText("71,500");

  for (const socket of kiwoom.liveSockets()) socket.close();
  await expect.poll(() => hubStreams(hub).includes(quoteKey)).toBe(true);

  hub.push(
    { channel: "quote", venue: "combined", symbol: CODE },
    {
      channel: "quote",
      data: {
        atMs: kstMs("10:00:05"),
        price: 72_400,
        previousClose: 70_000,
        open: 70_100,
        high: 72_500,
        low: 70_000,
        volume: 1_450_000,
        tradedWon: 104_000_000_000,
      },
    },
  );
  await expect(row).toContainText("72,400");

  await expect.poll(() => kiwoom.liveSockets().length > 0 && registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect.poll(() => hubStreams(hub).includes(quoteKey)).toBe(false);

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 73_200, { "20": "100010", "11": "+3200", "13": "1650000" }));
  await expect(row).toContainText("73,200");
});

test("KRX와 NXT 관심종목은 자리가 남으면 각 거래소 체결만 반영하고 다른 거래소 가격과 통합 거래대금을 섞지 않는다", async ({ page, context, scenario, kiwoom, hub }) => {
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE] }] });
  scenario.on((url) => url.pathname === "/api/quotes", (request) => {
    const venue = new URL(request.url()).searchParams.get("venue") ?? "combined";
    const price = venue === "krx" ? 70_100 : venue === "nxt" ? 70_200 : 70_000;
    const volume = venue === "krx" ? 320_000 : venue === "nxt" ? 180_000 : 1_000_000;
    const tradedMillionWon = venue === "krx" ? 22_400 : venue === "nxt" ? 12_600 : 70_000;
    return {
      body: [{ symbol: CODE, price, change: 0, changeRate: 0, volume, tradedMillionWon, t: kstMs("09:59:50") / 1000, source: "polled", venue }],
    };
  });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);

  const watch = page.getByRole("complementary", { name: "관심종목" });
  const row = watch.locator(`li[data-code="${CODE}"]`);
  await expect(row).toContainText("70,000");
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);

  await pickDesktopVenue(page, "KRX");
  await expect(row).toContainText("70,100");
  await expect(row).toContainText("224억");

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 74_900, { "11": "+4900", "13": "1990000", "9081": "NXT" }));
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 71_400, { "11": "+1400", "13": "2000000", "9081": "KRX" }));
  await expect(row).toContainText("71,400");
  await expect(row).toContainText("224억");
  await expect(row).not.toContainText("74,900");
  await expect(row).not.toContainText("200만");

  kiwoom.tokenBody = () => IP_REJECTED;
  await postToEngine(page, { type: "command", id: 910, command: { type: "reconnect" } });
  await expect.poll(() => kiwoom.liveSockets().length).toBe(0);
  await expect.poll(() => hubStreams(hub).includes(`quote|krx|${CODE}`)).toBe(true);
  hub.push(
    { channel: "quote", venue: "krx", symbol: CODE },
    { channel: "quote", data: { atMs: kstMs("10:00:05"), price: 71_800, previousClose: 70_000, open: 0, high: 0, low: 0, volume: 0, tradedWon: 0 } },
  );
  await expect(row).toContainText("71,800");
  await expect(row).toContainText("224억");

  kiwoom.tokenBody = (appKey, attempt) => TOKEN_OK(`SYNTH-TOKEN-${appKey}-${attempt}`);
  await postToEngine(page, { type: "command", id: 911, command: { type: "reconnect" } });
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);

  await pickDesktopVenue(page, "NXT");
  await expect(row).toContainText("70,200");
  await expect(row).toContainText("126억");

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 75_500, { "11": "+5500", "13": "2500000", "9081": "KRX" }));
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 72_600, { "11": "+2600", "13": "2600000", "9081": "NXT" }));
  await expect(row).toContainText("72,600");
  await expect(row).toContainText("126억");
  await expect(row).not.toContainText("75,500");
  await expect(row).not.toContainText("260만");

  kiwoom.tokenBody = () => IP_REJECTED;
  await postToEngine(page, { type: "command", id: 912, command: { type: "reconnect" } });
  await expect.poll(() => kiwoom.liveSockets().length).toBe(0);
  await expect.poll(() => hubStreams(hub).includes(`quote|nxt|${CODE}`)).toBe(true);
  hub.push(
    { channel: "quote", venue: "nxt", symbol: CODE },
    { channel: "quote", data: { atMs: kstMs("10:00:10"), price: 72_900, previousClose: 70_000, open: 0, high: 0, low: 0, volume: 0, tradedWon: 0 } },
  );
  await expect(row).toContainText("72,900");
  await expect(row).toContainText("126억");
});

test.describe("지수 실시간", () => {
  test.use({ clockStart: tradingStamp("10:00:00") });

  const INDEX_CLOSES: Readonly<Record<string, number>> = { "IDX:001": 2_500, "IDX:101": 850 };
  const VENUES = ["통합", "KRX", "NXT"] as const;

  function indexScreen(scenario: Scenario): void {
    scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: ["IDX:001", "IDX:101", CODE] }] });
    marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    scenario.documents.saveLayout({ ...layout, windows: [...layout.windows, { id: "index_intraday", link: null, kind: "index_intraday", series: ["kospi", "kosdaq"] }], revision: layout.revision + 1 });
    scenario.on((url) => url.pathname === "/api/quotes", (request) => {
      const query = new URL(request.url()).searchParams;
      const venue = query.get("venue") ?? "combined";
      return {
        body: (query.get("symbols") ?? "").split(",").filter(Boolean).map((symbol) => {
          const close = INDEX_CLOSES[symbol];
          return { symbol, price: close ?? 70_000, change: 0, changeRate: 0, volume: 100_000, t: tradingMs("09:29:50") / 1000, source: "polled", venue: close === undefined ? venue : null };
        }),
      };
    });
    scenario.on((url) => url.pathname === "/api/bars" && (url.searchParams.get("symbol") ?? "") in INDEX_CLOSES, (request) => {
      const query = new URL(request.url()).searchParams;
      const symbol = query.get("symbol")!;
      const period = query.get("period") ?? "D";
      const close = INDEX_CLOSES[symbol]!;
      const t = tradingMs("09:00:00") / 1000 - (period === "1m" ? 0 : 33 * 3_600);
      return { body: { symbol, venue: null, period, bars: [{ t, o: close, h: close, l: close, c: close, v: 1_000 }], current: null, nextBefore: null, seq: null } };
    });
  }

  const indexRow = (page: Page, code: string) => page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${code}"]`);
  const kiwoomRegistrations = (kiwoom: SyntheticKiwoom) => kiwoom.liveSockets().flatMap((socket) => kiwoom.registered(socket));
  const hubIndexes = (hub: FakeFeedHub) => hubStreams(hub).filter((stream) => stream.startsWith("index|"));

  test("관심종목 지수와 지수 당일 차트는 거래소 선택과 관계없이 직결 좌석을 쓰지 않고 허브 값으로 바뀐다", async ({ page, context, scenario, kiwoom, hub }) => {
    await showDirectMeta(context);
    indexScreen(scenario);
    await openWithKey(page, false);
    await expect.poll(() => hubIndexes(hub).toSorted()).toEqual(["index|combined|IDX:001", "index|combined|IDX:101", "index|combined|IDX:201"]);
    await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
    expect(kiwoomRegistrations(kiwoom).filter((entry) => entry.startsWith("0J:"))).toEqual([]);

    for (const [step, venue] of VENUES.entries()) {
      if (venue !== "통합") await pickDesktopVenue(page, venue);
      hub.push(
        { channel: "index", venue: "combined", symbol: "IDX:001" },
        { channel: "index", data: { atMs: tradingMs(`10:00:0${step + 1}`), levelCenti: (2_525 + 25 * step) * 100, changeCenti: (25 + 25 * step) * 100, cumulativeVolume: 250_000 } },
      );
      hub.push(
        { channel: "index", venue: "combined", symbol: "IDX:101" },
        { channel: "index", data: { atMs: tradingMs(`10:00:0${step + 1}`), levelCenti: (867 + 17 * step) * 100, changeCenti: (17 + 17 * step) * 100, cumulativeVolume: 150_000 } },
      );
      await expect(indexRow(page, "IDX:001")).toContainText(`2,${525 + 25 * step}.00`);
      await expect(indexRow(page, "IDX:101")).toContainText(`${867 + 17 * step}.00`);
    }

    await activateWindow(page, /^지수 당일/);
    const kospi = page.locator('[data-index-intraday-window] [data-series-label="kospi"]');
    await expect(kospi).toHaveAttribute("data-value", "+3.00%");
    hub.push(
      { channel: "index", venue: "combined", symbol: "IDX:001" },
      { channel: "index", data: { atMs: tradingMs("10:00:10"), levelCenti: 260_000, changeCenti: 10_000, cumulativeVolume: 260_000 } },
    );
    await expect(kospi).toHaveAttribute("data-value", "+4.00%");
    expect(kiwoomRegistrations(kiwoom).filter((entry) => entry.startsWith("0J:"))).toEqual([]);
  });

  test("키 사용자의 지수 분봉은 직결 좌석을 쓰지 않고 허브 지수 값으로 종가와 거래량이 바로 바뀐다", async ({ page, context, scenario, kiwoom, hub }) => {
    await showDirectMeta(context);
    const t = (clock: string) => tradingMs(clock) / 1000;
    const bar = (clock: string) => ({ t: t(clock), o: 2_500, h: 2_501, l: 2_499, c: 2_500, v: 100 });
    marketLayout(scenario, { chart: { symbol: "IDX:001", period: "1m" } });
    scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "IDX:001", () => ({ body: { symbol: "IDX:001", venue: null, period: "1m", bars: [bar("09:58:00"), bar("09:59:00")], current: bar("10:00:00"), nextBefore: null, seq: null } }));
    await openWithKey(page, false);
    const chart = cell(page).locator("[data-bar-count]");
    await expect(chart).toHaveAttribute("data-bar-count", "3");
    await expect.poll(() => hubIndexes(hub)).toContain("index|combined|IDX:001");
    await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
    expect(kiwoomRegistrations(kiwoom).filter((entry) => entry.startsWith("0J:"))).toEqual([]);

    hub.push(
      { channel: "index", venue: "combined", symbol: "IDX:001" },
      { channel: "index", data: { atMs: tradingMs("10:00:40"), levelCenti: 250_321, changeCenti: 321, cumulativeVolume: 250_000 } },
    );
    await expect(chart).toHaveAttribute("data-last-close", "2503.21");
    await expect(chart).toHaveAttribute("data-last-volume", "100");
    await expect(chart).toHaveAttribute("data-last-bar-t", String(t("10:00:00")));
    hub.push(
      { channel: "index", venue: "combined", symbol: "IDX:001" },
      { channel: "index", data: { atMs: tradingMs("10:00:55"), levelCenti: 250_380, changeCenti: 380, cumulativeVolume: 250_035 } },
    );
    await expect(chart).toHaveAttribute("data-last-close", "2503.8");
    await expect(chart).toHaveAttribute("data-last-volume", "135");
    hub.push(
      { channel: "index", venue: "combined", symbol: "IDX:001" },
      { channel: "index", data: { atMs: tradingMs("10:01:00"), levelCenti: 250_455, changeCenti: 455, cumulativeVolume: 250_042 } },
    );
    await expect(chart).toHaveAttribute("data-last-close", "2504.55");
    await expect(chart).toHaveAttribute("data-last-volume", "7");
    await expect(chart).toHaveAttribute("data-last-bar-t", String(t("10:01:00")));
    expect(kiwoomRegistrations(kiwoom).filter((entry) => entry.startsWith("0J:"))).toEqual([]);
  });

  test("직결이 끊겨도 지수는 직결 좌석을 쓰지 않고 허브 값으로 계속 이어진다", async ({ page, context, scenario, kiwoom, hub }) => {
    await showDirectMeta(context);
    indexScreen(scenario);
    await openWithKey(page, false);
    await expect.poll(() => hubIndexes(hub).toSorted()).toEqual(["index|combined|IDX:001", "index|combined|IDX:101", "index|combined|IDX:201"]);
    await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
    hub.push({ channel: "index", venue: "combined", symbol: "IDX:001" }, { channel: "index", data: { atMs: tradingMs("10:00:00"), levelCenti: 252_500, changeCenti: 2_500, cumulativeVolume: 250_000 } });
    await expect(indexRow(page, "IDX:001")).toContainText("2,525.00");

    kiwoom.tokenBody = () => IP_REJECTED;
    await postToEngine(page, { type: "command", id: 903, command: { type: "reconnect" } });
    await expect.poll(() => kiwoom.liveSockets().length).toBe(0);
    await expect(indexRow(page, "IDX:001")).toContainText("2,525.00");
    hub.push({ channel: "index", venue: "combined", symbol: "IDX:001" }, { channel: "index", data: { atMs: tradingMs("10:00:01"), levelCenti: 255_000, changeCenti: 5_000, cumulativeVolume: 260_000 } });
    await expect(indexRow(page, "IDX:001")).toContainText("2,550.00");
    expect(kiwoomRegistrations(kiwoom).filter((entry) => entry.startsWith("0J:"))).toEqual([]);
  });
});
