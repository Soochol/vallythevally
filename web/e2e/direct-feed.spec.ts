import { bookFrame, IP_REJECTED } from "./fixtures/kiwoom-direct/synthetic";
import { APP_ORIGIN, appFrameCount, BROKER_BROWSER_ARGS, CODE, hubStreams, kstMs, marketLayout, OTHER, postToEngine, registeredSymbols, sendTo, showDirectMeta, storeVaultKey, test, timedTrade } from "./fixtures/direct-app";
import { fingerprintOf, KEY_ONE } from "./fixtures/vault-engine";
import { activateWindow, cell, expect } from "./harness";

void APP_ORIGIN;
test.use({ launchOptions: { chromiumSandbox: true, args: BROKER_BROWSER_ARGS } });

const BOOK_KEY = `book|combined|${CODE}`;
const chip = (page: import("@playwright/test").Page) => page.getByTestId("relay-limit-chip");

async function open(page: import("@playwright/test").Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function openWithKey(page: import("@playwright/test").Page, book: boolean) {
  await open(page);
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  if (book) {
    await activateWindow(page, /^10호가/);
    await expect(page.getByTestId("book-window")).toBeVisible();
  }
}

const hexOf = async (appKey: string) => Buffer.from(await fingerprintOf(appKey), "base64url").toString("hex");

test("키 하나가 주인이 되면 직결로 호가를 받고 허브에는 그 종목 구독이 남지 않는다", async ({ page, context, scenario, kiwoom, hub, owners }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await open(page);
  await storeVaultKey(page, KEY_ONE);
  expect(kiwoom.tokenRequests).toHaveLength(0);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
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
  await postToEngine(page, { type: "engine_command", id: 900, command: { type: "want_symbols", symbols: [CODE, ...fillers, OTHER] } });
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
  await postToEngine(page, { type: "engine_command", id: 901, command: { type: "reconnect" } });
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
