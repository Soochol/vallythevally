import type { Page } from "@playwright/test";
import { type Scenario, expect, test } from "./harness";
import { ACCOUNT, BASE, chipAt, cellAt, commandOf, openOrder, openOrderWindow, ordersOn, tradingApi } from "./order-window";

const ORDER_NO = "0000001";

async function ready(page: Page, scenario: Scenario) {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder(ORDER_NO, "buy", BASE, 10)]);
  await openOrderWindow(page, scenario);
  await expect(chipAt(page, "buy", BASE)).toHaveText("10");
  return api;
}

const emitFill = (scenario: Scenario, quantity: number, cumulativeQuantity: number) =>
  scenario.live.emit({ type: "trading_account_changed", accountRef: ACCOUNT, fill: { orderNo: ORDER_NO, quantity, cumulativeQuantity } });

test("부분 체결이면 칩에 체결 비율 막대가 붙는다", async ({ page, scenario }) => {
  const api = await ready(page, scenario);
  const chip = chipAt(page, "buy", BASE);
  await expect(chip).not.toHaveAttribute("data-fill", /.+/);
  api.open[0] = { ...api.open[0]!, openQuantity: 4 };
  emitFill(scenario, 6, 6);
  await expect(chip).toHaveAttribute("data-fill", "partial");
  await expect(chip).toHaveText("4");
  expect(await chip.evaluate((element) => element.style.getPropertyValue("--fill-ratio"))).toBe("0.6");
});

test("완전 체결이면 칩이 체결 표시로 한 번 바뀐 뒤 사라진다", async ({ page, scenario }) => {
  const api = await ready(page, scenario);
  api.open.length = 0;
  emitFill(scenario, 10, 10);
  await expect(chipAt(page, "buy", BASE)).toHaveAttribute("data-fill", "full");
  await expect(chipAt(page, "buy", BASE)).toHaveCount(0);
});

test("체결 알림 없이 사라진 주문은 체결로 그리지 않는다", async ({ page, scenario }) => {
  const api = await ready(page, scenario);
  api.open.length = 0;
  scenario.live.emit({ type: "trading_account_changed", accountRef: ACCOUNT });
  await expect(chipAt(page, "buy", BASE)).toHaveCount(0);
});

test("접수 응답이 오면 칩이 한 번 접수 표시를 보인 뒤 가라앉는다", async ({ page, scenario }) => {
  const api = await ready(page, scenario);
  const place = scenario.hold((url) => url.pathname === "/api/trading/commands/place");
  await cellAt(page, "buy", BASE + 100).dblclick();
  await place.received;
  const chip = chipAt(page, "buy", BASE + 100);
  await expect(chip).toHaveAttribute("data-pending", "sending");
  api.open.push(openOrder("0000099", "buy", BASE + 100, 10));
  place.reply({ body: commandOf("buy", { orderNo: "0000099" }) });
  await expect(chip).toHaveAttribute("data-settled", "");
  await expect(chip).not.toHaveAttribute("data-settled");
});
