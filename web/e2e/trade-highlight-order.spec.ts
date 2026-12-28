import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DEFAULT_LAYOUT_ID, expect, pollSaved } from "./harness";
import { orderConnected, ordersOn, pinQuote, test, tradingApi } from "./order-window";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };

test("직결 주문창의 호가 사다리도 체결창·10호가와 함께 체결 하이라이트를 받고 팝오버로 끄면 함께 사라진다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await page.clock.setFixedTime(new Date(scenario.now));
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "trades", link: "a", kind: "trades" },
    { id: "book", link: "a", kind: "book" },
    { id: "order", link: "a", kind: "order", venue: "krx" },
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
            second: {
              kind: "split",
              dir: "row",
              ratio: 0.5,
              first: { kind: "group", id: "g-book", tabs: ["book"], active: "book" },
              second: { kind: "group", id: "g-order", tabs: ["order"], active: "order" },
            },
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
  await orderConnected(page);

  await pollSaved(() => scenario.live.messages.filter((m) => m.type === "subscribe_feed" && m.kind === "trades" && m.symbol === "005930").length).toBeGreaterThanOrEqual(1);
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
  await expect(page.getByTestId("order-window").getByTestId("ladder-trade").first()).toHaveAttribute("data-hl", "");

  await page.getByTestId("trades-settings-button").click();
  await page.getByTestId("trades-settings").getByRole("group", { name: "큰 체결 강조" }).getByRole("button", { name: "끔" }).click();
  await expect(page.getByTestId("order-window").getByTestId("ladder-trade").first()).not.toHaveAttribute("data-hl");
  await expect(page.getByTestId("book-window").getByTestId("ladder-trade").first()).not.toHaveAttribute("data-hl");
});
