import { bookFrame, IP_REJECTED, TOKEN_OK, tradeFrame } from "./fixtures/kiwoom-direct/synthetic";
import { APP_ORIGIN, appFrameCount, CODE, hubStreams, kstMs, marketLayout, OTHER, postToEngine, registeredSymbols, seedVaultKeys, sendTo, showDirectMeta, test, timedTrade } from "./fixtures/direct-app";
import { fingerprintOf, KEY_ONE } from "./fixtures/vault-engine";
import { activateWindow, cell, expect } from "./harness";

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
