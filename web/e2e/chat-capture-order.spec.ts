import type { TradingHolding } from "../src/api/generated/TradingHolding";
import { card, colorsIn, editor, layer, openChat, startCapture } from "./chat-capture";
import { CommunityFixture } from "./fixtures/community";
import { canvasWindow, expect } from "./harness";
import { BASE, CODE, openOrderWindow, ordersOn, test, tradingApi } from "./order-window";

const HELD: TradingHolding = { code: CODE, name: "삼성전자", quantity: 120, sellableQuantity: 120, averagePrice: 70_040, currentPrice: BASE, evaluationProfit: -4_800, profitRateCenti: -57 };

test("주문 창을 찍으면 수량과 금액을 덮고, 금액 가림을 끄면 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario).holdings = [HELD];
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, true, 480);
  await page.setViewportSize({ width: 1440, height: 900 });
  new CommunityFixture(scenario, { accountId: "acct-me", nickname: "내계정" });
  const order = (await canvasWindow(page, "order").boundingBox())!;
  const quantity = (await page.getByTestId("summary-quantity").boundingBox())!;
  await openChat(page);
  await startCapture(page);

  await page.mouse.move(order.x + order.width / 2, order.y + 300);
  await expect(layer(page)).toContainText("삼성전자 호가주문수량과 금액은 가립니다");
  await page.mouse.down();
  await page.mouse.up();
  await expect(card(page)).toContainText("삼성전자 호가주문");
  await expect(layer(page)).toHaveCount(0);

  const quantityColors = async (): Promise<number> => {
    await card(page).getByRole("button", { name: "그림 다듬기" }).click();
    const shown = (await editor(page).locator("canvas").boundingBox())!;
    const scale = shown.width / order.width;
    const colors = await colorsIn(page, {
      x: shown.x + (quantity.x - order.x + 6) * scale,
      y: shown.y + (quantity.y - order.y + 6) * scale,
      width: (quantity.width - 12) * scale,
      height: (quantity.height - 12) * scale,
    });
    await page.keyboard.press("Escape");
    await expect(editor(page)).toHaveCount(0);
    return colors;
  };
  const hide = card(page).getByRole("button", { name: "금액 가림" });
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  expect(await quantityColors()).toBeLessThanOrEqual(2);
  await hide.click();
  await expect(hide).toHaveAttribute("aria-pressed", "false");
  expect(await quantityColors()).toBeGreaterThan(4);
});
