import { BASE, expect, openNormalOrderRig, openOrder, ordersOn, test, tradingApi } from "./order-window";
import { canvasWindow } from "./harness";

test("10호가 창은 내가 낸 지정가 주문의 남은 수량을 그 호가 줄 끝에 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario, [openOrder("0000011", "buy", BASE - 100, 5), openOrder("0000012", "sell", BASE + 500, 12), openOrder("0000013", "sell", BASE + 500, 3)]);
  await openNormalOrderRig(page, scenario, true);
  const book = canvasWindow(page, "book");
  const own = book.getByTestId("ladder-own-order");
  await expect(own).toHaveText(["15", "5"]);
  await expect(own.nth(0)).toHaveAccessibleName("내 매도 주문 15주");
  await expect(own.nth(1)).toHaveAccessibleName("내 매수 주문 5주");
  await expect(book.locator(`.mw-lr[data-price="${BASE + 500}"] .mw-own`)).toHaveText("15");
  await expect(book.locator(`.mw-lr[data-price="${BASE - 100}"] .mw-own`)).toHaveText("5");
  const gaps = await own.evaluateAll((marks) => marks.map((mark) => {
    const cell = mark.parentElement!.getBoundingClientRect();
    const value = mark.parentElement!.querySelector(".mw-qty-value")!.getBoundingClientRect();
    const box = mark.getBoundingClientRect();
    return mark.getAttribute("data-side") === "ask" ? { edge: box.left - cell.left, value: value.left - box.right } : { edge: cell.right - box.right, value: box.left - value.right };
  }));
  for (const gap of gaps) {
    expect(Math.abs(gap.edge)).toBeLessThanOrEqual(1);
    expect(gap.value).toBeGreaterThanOrEqual(0);
  }
});
