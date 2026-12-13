import { expect, test } from "./harness";
import { openOrderWindow, status, win } from "./order-window";

const routeButton = (page: import("@playwright/test").Page) => page.getByTestId("order-settings-button");

test("모든 경로를 지원하는 계좌는 경로 칸이 그대로이고 안내가 없다", async ({ page, scenario }) => {
  await openOrderWindow(page, scenario, false, "combined");
  await expect(win(page)).toHaveAttribute("data-venue", "combined");
  await expect(status(page)).toHaveCount(0);
  await routeButton(page).click();
  await expect(page.getByTestId("order-settings").getByRole("group", { name: "주문 경로" }).getByRole("button")).toHaveText(["SOR", "KRX", "NXT"]);
});
