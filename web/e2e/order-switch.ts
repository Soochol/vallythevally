import type { Page } from "@playwright/test";
import { expect } from "./harness";

export const orderSwitch = (page: Page) => page.getByTestId("gateway-orders").getByRole("switch", { name: "주문 사용" });

export const orderDialog = (page: Page) => page.getByRole("dialog", { name: "실전 주문 켜기", exact: true });

export async function submitOrderTail(page: Page, tail: string): Promise<void> {
  await orderDialog(page).getByRole("textbox").fill(tail);
  await orderDialog(page).getByRole("button", { name: "실전 주문 켜기" }).click();
}

export async function turnOrdersOn(page: Page, tail: string): Promise<void> {
  await orderSwitch(page).click();
  await expect(orderDialog(page)).toContainText(`****-**${tail}`);
  await submitOrderTail(page, tail);
  await expect(orderDialog(page)).toHaveCount(0);
  await expect(orderSwitch(page)).toBeChecked();
}
