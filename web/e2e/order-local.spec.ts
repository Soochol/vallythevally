import { expect, test } from "./harness";
import { BASE, CODE, openOrderWindow, snapshot, win } from "./order-window";

const FORBIDDEN_COPY = /키움|한투|한국투자|점검|장애/;

test("로컬 모드에서 주문창은 실시간 호가를 보이고 주문만 막으며 /api/trading 요청을 보내지 않는다", async ({ page, scenario }) => {
  await openOrderWindow(page, scenario, false, "krx", { upper: 91_000, lower: 49_000 }, false, undefined, (w) => w, false);

  const window = win(page);
  await expect(window).toBeVisible();
  await expect(window.locator(".mw-lr")).toHaveCount(20);
  const notice = window.getByTestId("orders-off");
  await expect(notice).toHaveText("이 서버에서는 주문할 수 없습니다");
  await expect(notice.getByRole("button")).toHaveCount(0);
  await expect(window.getByRole("button", { name: /^(매수|매도|일괄 취소)/ })).toHaveCount(0);
  expect(await window.innerText()).not.toMatch(FORBIDDEN_COPY);

  const bookSubs = () => scenario.live.messages.flatMap((m) => (m.type === "subscribe_feed" && m.kind === "book" && m.symbol === CODE ? [m.sub] : []));
  await expect.poll(() => bookSubs().length).toBeGreaterThan(0);
  const levels = (side: "asks" | "bids") => snapshot(BASE)[side].map(({ price, quantity }) => ({ price, qty: quantity + 4_000 }));
  for (const sub of bookSubs()) scenario.live.emit({ type: "feed_book", sub, book: { t: scenario.now / 1000 + 1, asks: levels("asks"), bids: levels("bids"), totalAskQty: 41_450, totalBidQty: 42_450, expected: null } });
  await expect(window.locator(`.mw-lr[data-price="${BASE}"] .mw-qty[data-side="bid"]`)).toContainText("4,020");
  await expect(window.getByTestId("order-total-bid")).toHaveText("42,450");

  await window.locator(`[data-order-cell][data-side="buy"][data-price="${BASE}"]`).dblclick();
  await expect(notice).toHaveAttribute("data-nudged", "");

  const paths = scenario.requests.map((request) => new URL(request.url()).pathname);
  expect(paths.filter((path) => path.startsWith("/api/trading"))).toEqual([]);
  expect(paths.filter((path) => path.startsWith("/api/system/orders"))).toEqual([]);
});
