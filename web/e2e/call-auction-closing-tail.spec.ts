import type { Page } from "@playwright/test";
import type { FeedBook } from "../src/api/generated/FeedBook";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, type Scenario } from "./harness";
import { BASE, CODE, FUNDAMENTAL_FIGURES, nxtTraded, orderConnected, ordersOn, pinQuote, SETTINGS, snapshot, test, tradingApi } from "./order-window";

function liveBook(base: number, t: number, expected: { price: number; qty: number } | null): FeedBook {
  return {
    t,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: base + 100 * (i + 1), qty: 50 + i * 10 })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: base - 100 * i, qty: 60 + i * 10 })),
    totalAskQty: 950,
    totalBidQty: 1050,
    expected,
  };
}

function singlePriceBook(base: number, t: number, expected: { price: number; qty: number } | null): FeedBook {
  return {
    t,
    asks: Array.from({ length: 3 }, (_, i) => ({ price: base + 100 * (i + 1), qty: 120 + i * 30 })),
    bids: Array.from({ length: 3 }, (_, i) => ({ price: base - 100 * i, qty: 150 + i * 30 })),
    totalAskQty: 450,
    totalBidQty: 540,
    expected,
  };
}

async function openOrderAndBook(page: Page, scenario: Scenario, nxtEnabled: boolean): Promise<void> {
  ordersOn(scenario);
  tradingApi(scenario);
  pinQuote(scenario, CODE, BASE);
  nxtTraded(scenario, nxtEnabled);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, {
    body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshot(BASE) });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
    body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 },
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "order", link: "a", kind: "order", venue: "krx" },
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
          ratio: 0.34,
          first: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" },
          second: {
            kind: "split",
            dir: "row",
            ratio: 0.55,
            first: { kind: "group", id: "g2", tabs: ["order"], active: "order" },
            second: { kind: "group", id: "g3", tabs: ["book"], active: "book" },
          },
        },
        floats: [],
      },
      canvas: null,
    },
    revision: layout.revision + 1,
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await orderConnected(page);
  await expect(page.getByTestId("order-window").getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
  await expect(page.getByTestId("book-window").getByTestId("price-ladder").locator(".mw-lr").first()).toBeVisible();
}

async function feedSubs(scenario: Scenario, kind: "book" | "trades", minCount = 1): Promise<string[]> {
  let subs: string[] = [];
  await pollSaved(() => {
    subs = [
      ...new Set(
        scenario.live.messages
          .filter((m) => m.type === "subscribe_feed" && m.kind === kind && m.symbol === CODE)
          .map((m) => (m.type === "subscribe_feed" ? m.sub : ""))
          .filter((s) => s !== ""),
      ),
    ];
    return subs.length;
  }).toBeGreaterThanOrEqual(minCount);
  return subs;
}

test.describe("장후 동시호가 15:30 이후 체결 대기", () => {
  test.use({ clockStart: "20261118152950" });

  test("KRX 전용 종목은 15:30 이후 첫 KRX 체결 전까지 체결 대기를 유지하고 체결 시 종가 결과로 전환된다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario, false);

    const orderWin = page.getByTestId("order-window");
    const bookWin = page.getByTestId("book-window");
    const bSubs = await feedSubs(scenario, "book");
    const tSubs = await feedSubs(scenario, "trades");
    const startSec = Math.floor(scenario.now / 1000);

    for (const sub of bSubs) {
      scenario.live.emit({ type: "feed_book", sub, book: singlePriceBook(BASE, startSec, { price: 71_200, qty: 15_000 }) });
    }
    for (const win of [orderWin, bookWin]) {
      const btn = win.getByTestId("order-auction-top").locator("button.od-xhead-main");
      await expect(btn).toHaveAttribute("aria-label", /장후 동시호가 · KRX/);
    }

    await page.clock.fastForward(20_000);
    const waitSec = Math.floor((scenario.now + 20_000) / 1000);
    for (const sub of bSubs) {
      scenario.live.emit({ type: "feed_book", sub, book: singlePriceBook(BASE, waitSec, { price: 71_300, qty: 16_000 }) });
    }

    for (const win of [orderWin, bookWin]) {
      const top = win.getByTestId("order-auction-top");
      await expect(top).toBeVisible();
      const btn = top.locator("button.od-xhead-main");
      await expect(btn).toHaveAttribute("aria-label", /장후 동시호가 · KRX/);
      await expect(btn).toHaveAttribute("aria-label", /체결 대기/);
      const countdown = top.getByTestId("order-auction-countdown");
      await expect(countdown).toHaveAttribute("data-overtime", "");
      await expect(countdown).toHaveText(/^(체결 대기|대기)$/, { useInnerText: true });
      await expect(win.getByTestId("order-auction-expected-latest")).toContainText("71,300");
    }

    await page.clock.fastForward(10_000);
    const fillSec = Math.floor((scenario.now + 30_000) / 1000);
    for (const sub of tSubs) {
      scenario.live.emit({ type: "feed_trades", sub, seq: 1, trades: [{ t: fillSec, price: 71_400, qty: 500, venue: "krx", strength: 102 }] });
    }
    for (const sub of bSubs) {
      scenario.live.emit({ type: "feed_book", sub, book: liveBook(71_400, fillSec, null) });
    }

    for (const win of [orderWin, bookWin]) {
      const ended = win.getByTestId("order-expected-ended");
      await expect(ended).toBeVisible();
      await expect(ended).toContainText("종가");
      await expect(ended).toContainText("71,400");
      await expect(win.getByTestId("order-auction-top")).toHaveCount(0);
    }
  });
});

test.describe("NXT 가능 종목 통합 보기 15:30 이후 전환 지연", () => {
  test.use({ clockStart: "20261118153010" });

  test("KRX 체결 전에는 장후 동시호가와 10호가를 유지하고 체결 후 NXT 애프터와 3호가로 전환하며 이전 예상가를 숨긴다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await openOrderAndBook(page, scenario, true);

    const bookWin = page.getByTestId("book-window");
    const bSubs = await feedSubs(scenario, "book");
    const tSubs = await feedSubs(scenario, "trades");
    const startSec = Math.floor(scenario.now / 1000);

    for (const sub of bSubs) {
      scenario.live.emit({ type: "feed_book", sub, book: liveBook(BASE, startSec, { price: 71_300, qty: 16_000 }) });
    }

    const bookTop = bookWin.getByTestId("order-auction-top");
    const bookBtn = bookTop.locator("button.od-xhead-main");
    await expect(bookBtn).toHaveAttribute("aria-label", /장후 동시호가 · KRX/);
    await expect(bookBtn).toHaveAttribute("aria-label", /체결 대기/);
    await expect(bookBtn).not.toHaveAttribute("aria-label", /애프터 동시호가 · NXT/);
    await expect(bookWin.getByTestId("order-auction-expected-latest")).toContainText("71,300");
    await expect(bookWin.getByTestId("price-ladder").locator(".mw-lr:not([data-empty])")).toHaveCount(20);

    const fillSec = startSec + 10;
    for (const sub of tSubs) {
      scenario.live.emit({ type: "feed_trades", sub, seq: 1, trades: [{ t: fillSec, price: 71_400, qty: 500, venue: "krx", strength: 102 }] });
    }
    await page.clock.fastForward(10_000);

    await expect(bookBtn).toHaveAttribute("aria-label", /애프터 동시호가 · NXT/);
    await expect(bookWin.getByTestId("price-ladder").locator(".mw-lr:not([data-empty])")).toHaveCount(6);
    await expect(bookWin.getByTestId("order-auction-expected-latest")).toHaveCount(0);
    await expect(bookBtn).not.toHaveAttribute("aria-label", /71,300/);
  });
});
