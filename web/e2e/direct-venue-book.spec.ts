import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { directVenueBookFrame, exchangeBookFrame, splitExchangeBookFrame, type SyntheticKiwoom, tradeFrame } from "./fixtures/kiwoom-direct/synthetic";
import { CODE, hubStreams, marketLayout, registeredSymbols, seedVaultKeys, sendTo, showDirectMeta, test, tradingMs, tradingStamp } from "./fixtures/direct-app";
import { KEY_ONE } from "./fixtures/vault-engine";
import { activateWindow, cell, DEFAULT_LAYOUT_ID, expect, fixedWait, pickDesktopVenue, type Scenario } from "./harness";

test.use({ clockStart: tradingStamp("10:00:00") });

const EMPTY_FUNDAMENTALS = {
  marketCap: null,
  listedShares: null,
  per: null,
  pbr: null,
  roe: null,
  eps: null,
  bps: null,
  foreignExhaustionRate: null,
  high52w: null,
  low52w: null,
};

async function openDesktop(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

function configureHighPriceBook(scenario: Scenario) {
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE] }] });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, {
    body: { symbol: CODE, upperLimit: 230_000, lowerLimit: 130_000, ...EMPTY_FUNDAMENTALS },
  });
  scenario.on((url) => url.pathname === "/api/quotes", (request) => {
    const venue = new URL(request.url()).searchParams.get("venue") ?? "combined";
    return {
      body: [{ symbol: CODE, price: 181_500, change: 1_500, changeRate: 0.83, volume: 1_000_000, t: tradingMs("09:59:50") / 1000, source: "polled", venue }],
    };
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, {
    body: {
      symbol: CODE,
      asks: Array.from({ length: 10 }, (_, index) => ({ price: 181_500 + index * 100, quantity: 10 })),
      bids: Array.from({ length: 10 }, (_, index) => ({ price: 181_400 - index * 100, quantity: 20 })),
      totalAskQuantity: 100,
      totalBidQuantity: 200,
      afterHoursAskQuantity: null,
      afterHoursBidQuantity: null,
      bookTime: null,
      expected: null,
    },
  });
}

function liveBookRegistrations(kiwoom: SyntheticKiwoom, code: string): Set<string> {
  const live = new Set<string>();
  for (const socket of kiwoom.liveSockets()) {
    for (const message of socket.received) {
      if (message.trnm !== "REG" && message.trnm !== "REMOVE") continue;
      for (const entry of (message.data as { type: string[]; item: string[] }[]) ?? []) {
        if (entry.type[0] !== "0D") continue;
        for (const item of entry.item) {
          if (!item.includes(code)) continue;
          const key = `0D:${item}`;
          if (message.trnm === "REG") live.add(key);
          else live.delete(key);
        }
      }
    }
  }
  return live;
}

const ladderSideCell = (book: Locator, price: number, side: "ask" | "bid"): Locator =>
  book.locator(`.mw-lr[data-price="${price}"] .mw-qty[data-side="${side}"]`);

test("직결 NXT 10호가창은 추출 호가의 범위 밖을 -로 표시하고 직접 0D 도착 후 통합 0D에 덮이지 않는다", async ({ page, context, scenario, kiwoom }, testInfo) => {
  await showDirectMeta(context);
  configureHighPriceBook(scenario);
  await seedVaultKeys(page, [KEY_ONE]);
  await openDesktop(page);
  await activateWindow(page, /^10호가/);
  const book = page.getByTestId("book-window");
  await expect(book).toBeVisible();

  await pickDesktopVenue(page, "NXT");
  await expect.poll(() => liveBookRegistrations(kiwoom, CODE)).toEqual(new Set([`0D:${CODE}_AL`, `0D:${CODE}_NX`]));

  const extractedAsks = [
    { price: 181_400, krx: 300, nxt: 0 },
    { price: 181_500, krx: 200, nxt: 150 },
    { price: 181_600, krx: 250, nxt: 0 },
    { price: 181_700, krx: 100, nxt: 170 },
    { price: 181_800, krx: 100, nxt: 180 },
    { price: 181_900, krx: 100, nxt: 190 },
    { price: 182_000, krx: 100, nxt: 200 },
    { price: 182_100, krx: 100, nxt: 210 },
    { price: 182_200, krx: 100, nxt: 220 },
    { price: 182_300, krx: 100, nxt: 230 },
  ];
  const extractedBids = Array.from({ length: 10 }, (_, index) => ({ price: 181_300 - index * 100, krx: 100, nxt: 120 }));
  sendTo(kiwoom, KEY_ONE.appKey, splitExchangeBookFrame({ code: CODE, asks: extractedAsks, bids: extractedBids }));

  const outOfRangeAsk = ladderSideCell(book, 182_400, "ask");
  const inRangeBlankAsk = ladderSideCell(book, 181_600, "ask");
  await expect(outOfRangeAsk).toHaveAttribute("data-unreceived", "");
  await expect(outOfRangeAsk).toHaveText("-");
  await expect(inRangeBlankAsk).not.toHaveAttribute("data-unreceived", "");
  await expect(inRangeBlankAsk.locator(".mw-qty-value")).toHaveCount(0);
  await expect(inRangeBlankAsk).toHaveText("");

  for (const level of extractedAsks.filter((item) => item.nxt > 0)) {
    await expect(ladderSideCell(book, level.price, "ask").locator(".mw-qty-value")).toHaveText(String(level.nxt));
  }

  if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
    await book.screenshot({ path: testInfo.outputPath("direct-unreceived.png") });
  }

  const directAsks = Array.from({ length: 10 }, (_, index) => ({ price: 181_500 + index * 100, quantity: 501 + index }));
  const directBids = Array.from({ length: 10 }, (_, index) => ({ price: 181_400 - index * 100, quantity: 601 + index }));
  sendTo(
    kiwoom,
    KEY_ONE.appKey,
    directVenueBookFrame({ item: `${CODE}_NX`, asks: directAsks, bids: directBids, totalAsk: 55_000, totalBid: 66_000 }),
  );

  await expect(book.getByTestId("book-total-ask")).toHaveText("55,000");
  await expect(book.getByTestId("book-total-bid")).toHaveText("66,000");
  await expect(book.locator("[data-unreceived]")).toHaveCount(0);
  await expect(book.locator(".mw-qty-value")).toHaveCount(20);
  await expect(ladderSideCell(book, 182_400, "ask").locator(".mw-qty-value")).toHaveText("510");

  sendTo(
    kiwoom,
    KEY_ONE.appKey,
    splitExchangeBookFrame({
      code: CODE,
      asks: Array.from({ length: 10 }, (_, index) => ({ price: 181_400 + index * 100, krx: 100, nxt: 999 })),
      bids: Array.from({ length: 10 }, (_, index) => ({ price: 181_300 - index * 100, krx: 100, nxt: 888 })),
      totalNxtAsk: 11_111,
      totalNxtBid: 22_222,
    }),
  );
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 181_900, { "11": "+1900", "9081": "NXT" }));
  await expect(page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${CODE}"]`)).toContainText("181,900");

  await expect(book.getByTestId("book-total-ask")).toHaveText("55,000");
  await expect(book.getByTestId("book-total-bid")).toHaveText("66,000");
  await expect(ladderSideCell(book, 182_400, "ask").locator(".mw-qty-value")).toHaveText("510");
  await expect(book.locator("[data-unreceived]")).toHaveCount(0);
});

test("NXT 미거래 종목은 KRX 10호가창에서도 통합 0D만 등록하고 거래소별 0D를 추가 등록하지 않는다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE] }] });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: false } });
  await seedVaultKeys(page, [KEY_ONE]);
  await openDesktop(page);
  await activateWindow(page, /^10호가/);
  const book = page.getByTestId("book-window");
  await expect(book).toBeVisible();
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);

  await pickDesktopVenue(page, "KRX");
  await fixedWait(page, 200, "SeatWants 50ms 묶음 뒤에도 NXT 미거래 종목에 거래소별 0D 등록이 나가지 않는지 확인한다");
  sendTo(kiwoom, KEY_ONE.appKey, exchangeBookFrame(CODE, 70_000, { ask: 21, bid: 22 }, { ask: 0, bid: 0 }));
  await expect(book.getByTestId("book-total-ask")).toHaveText("210");
  await expect(book.getByTestId("book-total-bid")).toHaveText("220");

  const registeredBooks = kiwoom.liveSockets().flatMap((socket) => kiwoom.registered(socket)).filter((entry) => entry.startsWith("0D:") && entry.includes(CODE));
  expect(new Set(registeredBooks)).toEqual(new Set([`0D:${CODE}_AL`]));
});

test("10호가창 없이 차트만 연 NXT 종목은 KRX·NXT로 바꿔도 거래소별 0D를 추가 등록하지 않는다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE] }] });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } });
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...saved,
    revision: saved.revision + 1,
    windows: saved.windows.filter((window) => window.kind !== "book" && window.kind !== "tape_matrix"),
  });
  await seedVaultKeys(page, [KEY_ONE]);
  await openDesktop(page);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);

  await pickDesktopVenue(page, "KRX");
  await fixedWait(page, 200, "SeatWants 50ms 묶음 뒤에도 차트만 열린 상태에서 KRX 0D가 등록되지 않는지 확인한다");
  await pickDesktopVenue(page, "NXT");
  await fixedWait(page, 200, "SeatWants 50ms 묶음 뒤에도 차트만 열린 상태에서 NXT 0D가 등록되지 않는지 확인한다");

  const registeredBooks = kiwoom.liveSockets().flatMap((socket) => kiwoom.registered(socket)).filter((entry) => entry.startsWith("0D:") && entry.includes(CODE));
  expect(new Set(registeredBooks)).toEqual(new Set([`0D:${CODE}_AL`]));
});

test("호가 미니 그리드의 KRX·NXT 고정 칸은 각 거래소 직접 0D를 섞지 않고 통합 0D에 덮이지 않는다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE] }] });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } });
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    ...saved.windows.filter((window) => window.kind !== "book" && window.kind !== "trades" && window.kind !== "tape_matrix"),
    {
      id: "tape_matrix",
      link: null,
      kind: "tape_matrix",
      grid: { cols: 2, rows: 1, cells: [{ symbol: CODE, venue: "krx" }, { symbol: CODE, venue: "nxt" }] },
    },
  ];
  scenario.documents.saveLayout({
    ...saved,
    revision: saved.revision + 1,
    windows,
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "cell-0": { x: 0, y: 0, w: 0.25, h: 0.96 },
          tape_matrix: { x: 0.26, y: 0, w: 0.73, h: 0.96 },
        },
        order: ["cell-0", "tape_matrix"],
      },
    },
  });

  await seedVaultKeys(page, [KEY_ONE]);
  await openDesktop(page);
  const krxCell = page.getByTestId("tape-cell-0");
  const nxtCell = page.getByTestId("tape-cell-1");
  await expect(krxCell).toHaveAttribute("data-venue", "krx");
  await expect(nxtCell).toHaveAttribute("data-venue", "nxt");
  await expect.poll(() => liveBookRegistrations(kiwoom, CODE)).toEqual(new Set([`0D:${CODE}_AL`, `0D:${CODE}`, `0D:${CODE}_NX`]));

  const krxAsks = Array.from({ length: 10 }, (_, index) => ({ price: 71_100 + index * 100, quantity: 111 + index }));
  const krxBids = Array.from({ length: 10 }, (_, index) => ({ price: 71_000 - index * 100, quantity: 211 + index }));
  const nxtAsks = Array.from({ length: 10 }, (_, index) => ({ price: 73_100 + index * 100, quantity: 331 + index }));
  const nxtBids = Array.from({ length: 10 }, (_, index) => ({ price: 73_000 - index * 100, quantity: 431 + index }));
  sendTo(kiwoom, KEY_ONE.appKey, directVenueBookFrame({ item: CODE, asks: krxAsks, bids: krxBids, totalAsk: 33_100, totalBid: 44_200 }));
  sendTo(kiwoom, KEY_ONE.appKey, directVenueBookFrame({ item: `${CODE}_NX`, asks: nxtAsks, bids: nxtBids, totalAsk: 77_300, totalBid: 88_400 }));

  await expect(krxCell.getByTestId("tape-totals-0")).toContainText("33,100");
  await expect(krxCell.getByTestId("tape-totals-0")).toContainText("44,200");
  await expect(krxCell).toContainText("71,100");
  await expect(krxCell).toContainText("111");
  await expect(krxCell).toContainText("71,000");
  await expect(krxCell).toContainText("211");
  await expect(krxCell).not.toContainText("73,100");
  await expect(krxCell).not.toContainText("77,300");

  await expect(nxtCell.getByTestId("tape-totals-1")).toContainText("77,300");
  await expect(nxtCell.getByTestId("tape-totals-1")).toContainText("88,400");
  await expect(nxtCell).toContainText("73,100");
  await expect(nxtCell).toContainText("331");
  await expect(nxtCell).toContainText("73,000");
  await expect(nxtCell).toContainText("431");
  await expect(nxtCell).not.toContainText("71,100");
  await expect(nxtCell).not.toContainText("33,100");

  sendTo(
    kiwoom,
    KEY_ONE.appKey,
    splitExchangeBookFrame({
      code: CODE,
      asks: Array.from({ length: 10 }, (_, index) => ({ price: 75_100 + index * 100, krx: 901, nxt: 902 })),
      bids: Array.from({ length: 10 }, (_, index) => ({ price: 75_000 - index * 100, krx: 903, nxt: 904 })),
      totalKrxAsk: 12_345,
      totalKrxBid: 23_456,
      totalNxtAsk: 67_890,
      totalNxtBid: 78_901,
    }),
  );
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 71_800, { "11": "+1800", "9081": "KRX" }));
  await expect(page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${CODE}"]`)).toContainText("71,800");

  await expect(krxCell.getByTestId("tape-totals-0")).toContainText("33,100");
  await expect(krxCell.getByTestId("tape-totals-0")).toContainText("44,200");
  await expect(krxCell).toContainText("71,100");
  await expect(krxCell).not.toContainText("12,345");

  await expect(nxtCell.getByTestId("tape-totals-1")).toContainText("77,300");
  await expect(nxtCell.getByTestId("tape-totals-1")).toContainText("88,400");
  await expect(nxtCell).toContainText("73,100");
  await expect(nxtCell).not.toContainText("67,890");
});

test("허브 모드 NXT 10호가창은 extractedRange 밖 미수신 행만 -로 표시하고 범위 안 0잔량 행은 비운다", async ({ page, scenario, hub }, testInfo) => {
  configureHighPriceBook(scenario);
  await openDesktop(page);
  await activateWindow(page, /^10호가/);
  const book = page.getByTestId("book-window");
  await expect(book).toBeVisible();

  await pickDesktopVenue(page, "NXT");
  await expect.poll(() => hubStreams(hub).includes(`book|nxt|${CODE}`)).toBe(true);

  hub.push(
    { channel: "book", venue: "nxt", symbol: CODE },
    {
      channel: "book",
      data: {
        atMs: tradingMs("10:00:05"),
        asks: [
          { price: 181_500, quantity: 150 },
          { price: 181_700, quantity: 170 },
          { price: 181_800, quantity: 180 },
          { price: 181_900, quantity: 190 },
          { price: 182_000, quantity: 200 },
          { price: 182_100, quantity: 210 },
          { price: 182_200, quantity: 220 },
          { price: 182_300, quantity: 230 },
        ],
        bids: [
          { price: 181_400, quantity: 140 },
          { price: 181_300, quantity: 130 },
          { price: 181_100, quantity: 110 },
          { price: 181_000, quantity: 100 },
          { price: 180_900, quantity: 90 },
          { price: 180_800, quantity: 80 },
          { price: 180_700, quantity: 70 },
          { price: 180_600, quantity: 60 },
        ],
        totalAskQuantity: 1_550,
        totalBidQuantity: 780,
        expected: null,
        extractedRange: { maxAsk: 182_300, minBid: 180_600 },
      },
    },
  );

  const outOfRangeAsk = ladderSideCell(book, 182_400, "ask");
  const inRangeBlankAsk = ladderSideCell(book, 181_600, "ask");
  const outOfRangeBid = ladderSideCell(book, 180_500, "bid");
  const inRangeBlankBid = ladderSideCell(book, 181_200, "bid");

  await expect(outOfRangeAsk).toHaveAttribute("data-unreceived", "");
  await expect(outOfRangeAsk).toHaveText("-");
  await expect(inRangeBlankAsk).not.toHaveAttribute("data-unreceived", "");
  await expect(inRangeBlankAsk.locator(".mw-qty-value")).toHaveCount(0);
  await expect(inRangeBlankAsk).toHaveText("");

  await expect(outOfRangeBid).toHaveAttribute("data-unreceived", "");
  await expect(outOfRangeBid).toHaveText("-");
  await expect(inRangeBlankBid).not.toHaveAttribute("data-unreceived", "");
  await expect(inRangeBlankBid.locator(".mw-qty-value")).toHaveCount(0);
  await expect(inRangeBlankBid).toHaveText("");

  await expect(ladderSideCell(book, 181_500, "ask").locator(".mw-qty-value")).toHaveText("150");
  await expect(ladderSideCell(book, 182_300, "ask").locator(".mw-qty-value")).toHaveText("230");
  await expect(ladderSideCell(book, 181_400, "bid").locator(".mw-qty-value")).toHaveText("140");
  await expect(ladderSideCell(book, 180_600, "bid").locator(".mw-qty-value")).toHaveText("60");

  if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
    await book.screenshot({ path: testInfo.outputPath("hub-unreceived.png") });
  }
});
