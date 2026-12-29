import type { Locator, Page } from "@playwright/test";
import { expect, expectMenuOpened, pollSaved } from "./harness";
import { accountMenuButton, accountPopover } from "./system-menu";
import { BASE, CODE, openNormalOrderRig, openOrderWindow, ordersOn, test, tradingApi, win } from "./order-window";

const menu = (page: Page) => page.getByRole("dialog", { name: "호가 가격 메뉴", exact: true });
const priceCell = (scope: Locator, price: number) => scope.locator(`.mw-lr[data-price="${price}"] .mw-px`);
const bellAt = (scope: Locator, price: number) => priceCell(scope, price).getByTestId("ladder-alert");

async function openMenu(page: Page, scope: Locator, price: number) {
  await priceCell(scope, price).click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await expectMenuOpened(menu(page));
}

test("호가주문 창의 가격 메뉴는 현재가 위에서 오르면 매수를 스톱지정가로 낸다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await openMenu(page, win(page), BASE + 500);

  await expect(menu(page).getByTestId("ladder-menu-price")).toHaveText("70,500");
  await expect(menu(page)).toContainText("현재가 대비 +0.71%");
  await expect(menu(page).locator(".cpo-side")).toHaveCount(1);
  const buy = menu(page).getByRole("button", { name: /^오르면 매수/ });
  await expect(buy).toContainText("10주 · 709,000원까지");
  await menu(page).getByRole("textbox", { name: "수량" }).fill("7");
  await expect(win(page).getByRole("textbox", { name: "수량" })).toHaveValue("7");
  await buy.click();

  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({ apiId: "kt10000", body: { dmst_stex_tp: "KRX", stk_cd: CODE, trde_tp: "28", cond_uv: "70500", ord_uv: "70900", ord_qty: "7" } });
  await expect(menu(page)).toHaveCount(0);
});

test("현재가 아래에서는 내리면 매도만 있고, 금액은 누른 가격으로 센다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await openMenu(page, win(page), BASE - 500);

  await expect(menu(page).locator(".cpo-side")).toHaveCount(1);
  await expect(menu(page).getByRole("button", { name: /^내리면 매도/ })).toBeVisible();
  const preset = menu(page).getByRole("group", { name: "금액 프리셋" }).getByRole("button").first();
  const man = Number((await preset.innerText()).replace(/[^0-9]/g, ""));
  await preset.click();
  await expect(menu(page).getByRole("textbox", { name: "수량" })).toHaveValue(String(Math.floor((man * 10_000) / (BASE - 500))));
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  expect(api.kiwoomOrders).toHaveLength(0);
});

test("현재가와 같은 가격에서는 주문과 알림이 꺼진다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await openMenu(page, win(page), BASE);
  await expect(menu(page).locator(".cpo-side")).toBeDisabled();
  await expect(menu(page).locator(".cpo-side")).toContainText("현재가와 같은 가격");
  await expect(menu(page).getByRole("button", { name: "알림 걸기" })).toBeDisabled();
});

test("10호가 창의 가격 메뉴는 알림만 걸고 지우며, 차트 선과 같은 알림이다", async ({ page, scenario }) => {
  await openNormalOrderRig(page, scenario, true);
  const book = page.getByTestId("book-window");
  await openMenu(page, book, BASE + 300);
  await expect(menu(page).locator(".cpo-side")).toHaveCount(0);
  await expect(menu(page).getByRole("textbox")).toHaveCount(0);
  await menu(page).getByRole("button", { name: "알림 걸기" }).click();
  await expect(menu(page)).toHaveCount(0);
  await expect(bellAt(book, BASE + 300)).toBeVisible();
  await accountMenuButton(page).click();
  const waiting = accountPopover(page).getByRole("region", { name: "걸어 둔 가격", exact: true });
  await expect(waiting).toContainText("70,300");
  await page.keyboard.press("Escape");

  await openMenu(page, book, BASE + 300);
  await menu(page).getByRole("button", { name: "알림 지우기" }).click();
  await expect(bellAt(book, BASE + 300)).toHaveCount(0);
});
