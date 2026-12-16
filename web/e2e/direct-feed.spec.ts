import { bookFrame, exchangeBookFrame, indexFrame, IP_REJECTED, TOKEN_OK, tradeFrame } from "./fixtures/kiwoom-direct/synthetic";
import { APP_ORIGIN, appFrameCount, CODE, hubStreams, kstMs, marketLayout, OTHER, postToEngine, registeredSymbols, seedVaultKeys, sendTo, showDirectMeta, test, timedTrade } from "./fixtures/direct-app";
import { fingerprintOf, KEY_ONE } from "./fixtures/vault-engine";
import { activateWindow, cell, expect, pickDesktopVenue } from "./harness";

void APP_ORIGIN;

const BOOK_KEY = `book|combined|${CODE}`;
const chip = (page: import("@playwright/test").Page) => page.getByTestId("relay-limit-chip");

async function open(page: import("@playwright/test").Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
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

test("KRX·NXT 호가도 통합 등록 하나로 직결에서 받고, 잔량이 없는 거래소의 마지막 호가는 지워지지 않는다", async ({ page, context, scenario, kiwoom, hub }) => {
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

  await pickDesktopVenue(page, "KRX");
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
  send({ ask: 41, bid: 42 }, { ask: 51, bid: 52 });
  await expect(ask).toHaveText("510");
  await expect(bid).toHaveText("520");
  await expect(book.getByTestId("price-ladder")).toContainText("51");
  send({ ask: 0, bid: 0 }, { ask: 0, bid: 0 });
  await expect(ask).toHaveText("0");
  await expect(book.getByTestId("feed-rejected")).toHaveCount(0);
  await expect(book.getByTestId("feed-down")).toHaveCount(0);

  const registered = kiwoom.liveSockets().flatMap((socket) => kiwoom.registered(socket)).filter((entry) => entry.startsWith("0D:") && entry.includes(CODE));
  expect(registered).toEqual([`0D:${CODE}_AL`]);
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
  await expect(row.getByTestId("not-realtime-badge")).toHaveCount(0);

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

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 73_100, { "11": "+3100", "13": "1600000" }));
  await expect(row).toContainText("73,100");
  expect(scenario.requests.filter((r) => new URL(r.url()).pathname === "/api/quotes")).toHaveLength(1);
});

test("키 사용자의 직결 자리를 넘친 종목을 허브도 거절하면 초기 값과 실시간 자리 없음을 보인다", async ({ page, context, scenario, kiwoom, hub }) => {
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
  await expect(overflowRow.getByTestId("not-realtime-badge")).toContainText("실시간 자리 없음");
  await expect(seatedRow.getByTestId("not-realtime-badge")).toHaveCount(0);
});

test("재접속 중인 관심종목은 실시간 아님이고 직결이 다시 붙으면 체결이 없어도 배지와 경고 점이 사라진다", async ({ page, context, scenario, kiwoom, hub }) => {
  hub.rejects.set(CODE, "not_collected");
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE] }] });
  scenario.on((url) => url.pathname === "/api/quotes", () => ({
    body: [{ symbol: CODE, price: 70_000, change: 0, changeRate: 0, volume: 1_000_000, t: kstMs("09:59:50") / 1000, source: "polled", venue: "combined" }],
  }));
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);

  const row = page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${CODE}"]`);
  const badge = row.getByTestId("not-realtime-badge");
  const warningDot = row.locator(".bg-warning");
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect(row).toContainText("70,000");
  await expect(badge).toHaveCount(0);

  kiwoom.onWsMessage = (message) => {
    if (message.trnm === "LOGIN") for (const socket of kiwoom.liveSockets()) socket.close();
  };
  for (const socket of kiwoom.liveSockets()) socket.close();
  await expect(badge).toContainText("실시간 아님");
  await expect(warningDot).toHaveCount(1);
  await expect(page.getByTestId("direct-seat-warning")).toHaveCount(0);

  kiwoom.onWsMessage = undefined;
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE), { timeout: 30_000 }).toBe(true);
  await expect(badge).toHaveCount(0);
  await expect(warningDot).toHaveCount(0);
  await expect(row).toContainText("70,000");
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

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 73_200, { "11": "+3200", "13": "1650000" }));
  await expect(row).toContainText("73,200");
});

test("KRX와 NXT 관심종목은 자리가 남으면 각 거래소 체결만 반영하고 다른 거래소 가격과 통합 거래량을 섞지 않는다", async ({ page, context, scenario, kiwoom, hub }) => {
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE] }] });
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, watchColumns: ["price", "volume"], revision: ui.revision + 1 });
  scenario.on((url) => url.pathname === "/api/quotes", (request) => {
    const venue = new URL(request.url()).searchParams.get("venue") ?? "combined";
    const price = venue === "krx" ? 70_100 : venue === "nxt" ? 70_200 : 70_000;
    const volume = venue === "krx" ? 320_000 : venue === "nxt" ? 180_000 : 1_000_000;
    return {
      body: [{ symbol: CODE, price, change: 0, changeRate: 0, volume, t: kstMs("09:59:50") / 1000, source: "polled", venue }],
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
  await expect(row).toContainText("32만");
  await expect(row.getByTestId("not-realtime-badge")).toHaveCount(0);

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 74_900, { "11": "+4900", "13": "1990000", "9081": "NXT" }));
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 71_400, { "11": "+1400", "13": "2000000", "9081": "KRX" }));
  await expect(row).toContainText("71,400");
  await expect(row).toContainText("32만");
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
  await expect(row).toContainText("32만");

  kiwoom.tokenBody = (appKey, attempt) => TOKEN_OK(`SYNTH-TOKEN-${appKey}-${attempt}`);
  await postToEngine(page, { type: "command", id: 911, command: { type: "reconnect" } });
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);

  await pickDesktopVenue(page, "NXT");
  await expect(row).toContainText("70,200");
  await expect(row).toContainText("18만");
  await expect(row.getByTestId("not-realtime-badge")).toHaveCount(0);

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 75_500, { "11": "+5500", "13": "2500000", "9081": "KRX" }));
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 72_600, { "11": "+2600", "13": "2600000", "9081": "NXT" }));
  await expect(row).toContainText("72,600");
  await expect(row).toContainText("18만");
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
  await expect(row).toContainText("18만");
});

test("통합·KRX·NXT 모두에서 지수 줄은 실시간 자리 없음 없이 허브 지수 프레임으로 갱신된다", async ({ page, context, scenario, kiwoom, hub }) => {
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: ["IDX:001", "IDX:101", CODE] }] });
  scenario.on((url) => url.pathname === "/api/quotes", (request) => {
    const requested = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
    const venue = new URL(request.url()).searchParams.get("venue") ?? "combined";
    return {
      body: requested.map((symbol) =>
        symbol === "IDX:001"
          ? { symbol, price: 2500.0, change: 0, changeRate: 0, volume: 100_000, t: kstMs("09:59:50") / 1000, source: "polled", venue: null }
          : symbol === "IDX:101"
            ? { symbol, price: 850.0, change: 0, changeRate: 0, volume: 80_000, t: kstMs("09:59:50") / 1000, source: "polled", venue: null }
            : { symbol, price: 70_000, change: 0, changeRate: 0, volume: 1_000_000, t: kstMs("09:59:50") / 1000, source: "polled", venue },
      ),
    };
  });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);

  const watch = page.getByRole("complementary", { name: "관심종목" });
  const kospiRow = watch.locator('li[data-code="IDX:001"]');
  const kosdaqRow = watch.locator('li[data-code="IDX:101"]');
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect.poll(() => hubStreams(hub).includes("index|combined|IDX:001") && hubStreams(hub).includes("index|combined|IDX:101")).toBe(true);

  const venues: readonly { label: "통합" | "KRX" | "NXT"; kospiCenti: number; kospiText: string; kosdaqCenti: number; kosdaqText: string; at: string }[] = [
    { label: "통합", kospiCenti: 251_025, kospiText: "2,510.25", kosdaqCenti: 85_510, kosdaqText: "855.10", at: "10:00:01" },
    { label: "KRX", kospiCenti: 252_150, kospiText: "2,521.50", kosdaqCenti: 86_025, kosdaqText: "860.25", at: "10:00:02" },
    { label: "NXT", kospiCenti: 253_475, kospiText: "2,534.75", kosdaqCenti: 86_550, kosdaqText: "865.50", at: "10:00:03" },
  ];

  for (const step of venues) {
    if (step.label !== "통합") await pickDesktopVenue(page, step.label);
    await expect(kospiRow.getByTestId("not-realtime-badge")).toHaveCount(0);
    await expect(kosdaqRow.getByTestId("not-realtime-badge")).toHaveCount(0);
    hub.push({ channel: "index", venue: "combined", symbol: "IDX:001" }, { channel: "index", data: { atMs: kstMs(step.at), levelCenti: step.kospiCenti, changeCenti: step.kospiCenti - 250_000, cumulativeVolume: 120_000 } });
    hub.push({ channel: "index", venue: "combined", symbol: "IDX:101" }, { channel: "index", data: { atMs: kstMs(step.at), levelCenti: step.kosdaqCenti, changeCenti: step.kosdaqCenti - 85_000, cumulativeVolume: 90_000 } });
    await expect(kospiRow).toContainText(step.kospiText);
    await expect(kosdaqRow).toContainText(step.kosdaqText);
  }
});

test("허브가 지수 구독을 거절해도 직결 0J 폴백으로 통합·KRX·NXT 모두에서 지수 줄이 실시간 갱신된다", async ({ page, context, scenario, kiwoom, hub }) => {
  hub.rejects.set("IDX:001", "subscription_limit");
  hub.rejects.set("IDX:101", "subscription_limit");
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: ["IDX:001", "IDX:101", CODE] }] });
  scenario.on((url) => url.pathname === "/api/quotes", (request) => {
    const requested = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
    const venue = new URL(request.url()).searchParams.get("venue") ?? "combined";
    return {
      body: requested.map((symbol) =>
        symbol === "IDX:001"
          ? { symbol, price: 2500.0, change: 0, changeRate: 0, volume: 100_000, t: kstMs("09:59:50") / 1000, source: "polled", venue: null }
          : symbol === "IDX:101"
            ? { symbol, price: 850.0, change: 0, changeRate: 0, volume: 80_000, t: kstMs("09:59:50") / 1000, source: "polled", venue: null }
            : { symbol, price: 70_000, change: 0, changeRate: 0, volume: 1_000_000, t: kstMs("09:59:50") / 1000, source: "polled", venue },
      ),
    };
  });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);

  const watch = page.getByRole("complementary", { name: "관심종목" });
  const kospiRow = watch.locator('li[data-code="IDX:001"]');
  const kosdaqRow = watch.locator('li[data-code="IDX:101"]');
  await expect.poll(() => {
    const reg = kiwoom.liveSockets().flatMap((socket) => kiwoom.registered(socket));
    return reg.includes("0J:001") && reg.includes("0J:101");
  }).toBe(true);

  const venues: readonly { label: "통합" | "KRX" | "NXT"; kospi: string; kospiChange: string; kospiText: string; kosdaq: string; kosdaqChange: string; kosdaqText: string }[] = [
    { label: "통합", kospi: "+2540.12", kospiChange: "+40.12", kospiText: "2,540.12", kosdaq: "+870.34", kosdaqChange: "+20.34", kosdaqText: "870.34" },
    { label: "KRX", kospi: "+2551.25", kospiChange: "+51.25", kospiText: "2,551.25", kosdaq: "+875.50", kosdaqChange: "+25.50", kosdaqText: "875.50" },
    { label: "NXT", kospi: "+2562.75", kospiChange: "+62.75", kospiText: "2,562.75", kosdaq: "+881.20", kosdaqChange: "+31.20", kosdaqText: "881.20" },
  ];

  for (const step of venues) {
    if (step.label !== "통합") await pickDesktopVenue(page, step.label);
    await expect(kospiRow.getByTestId("not-realtime-badge")).toHaveCount(0);
    await expect(kosdaqRow.getByTestId("not-realtime-badge")).toHaveCount(0);
    sendTo(kiwoom, KEY_ONE.appKey, indexFrame("IDX:001", step.kospi, step.kospiChange));
    sendTo(kiwoom, KEY_ONE.appKey, indexFrame("IDX:101", step.kosdaq, step.kosdaqChange));
    await expect(kospiRow).toContainText(step.kospiText);
    await expect(kosdaqRow).toContainText(step.kosdaqText);
  }
});
