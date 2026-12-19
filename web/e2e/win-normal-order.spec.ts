import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Scenario } from "./harness";
import { cell, DEFAULT_LAYOUT_ID } from "./harness";
import { BASE, CODE, expect, FUNDAMENTAL_FIGURES, openOrder, ordersOn, pinQuote, seedDirectRig, SETTINGS, snapshot, test, tradingApi } from "./order-window";

async function openNormalOrderRig(page: Page, scenario: Scenario, withBook = false, bookLink: "a" | "b" | null = "a", orderLink: "a" | "b" | null = "a") {
  await seedDirectRig(page, scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    ...(withBook && bookLink === "b" ? [{ id: "cell-b", link: "b", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS } satisfies LayoutWindow] : []),
    { id: "normal-order", link: orderLink, kind: "normal_order" },
    ...(withBook ? [{ id: "book", link: bookLink, kind: "book" } satisfies LayoutWindow] : []),
  ];
  const rects: Record<string, { x: number; y: number; w: number; h: number }> = {
    "cell-0": { x: 0.01, y: 0.01, w: 0.3, h: 0.3 },
    ...(withBook && bookLink === "b" ? { "cell-b": { x: 0.01, y: 0.34, w: 0.3, h: 0.3 } } : {}),
    "normal-order": { x: 0.34, y: 0.01, w: 0.3, h: 0.8 },
    ...(withBook ? { book: { x: 0.66, y: 0.01, w: 0.3, h: 0.9 } } : {}),
  };
  const order = ["cell-0", ...(withBook && bookLink === "b" ? ["cell-b"] : []), "normal-order", ...(withBook ? ["book"] : [])];
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas: { rects, order } }, revision: layout.revision + 1 });
  const ui = scenario.documents.uiState();
  const prefs = (ui.prefs ?? {}) as Record<string, unknown>;
  const orderSettings = (prefs.orderSettings ?? {}) as Record<string, unknown>;
  scenario.documents.saveUiState({
    ...ui,
    placementMode: "canvas",
    prefs: { ...prefs, orderSettings: { ...orderSettings, confirmOrders: false } },
  });
  pinQuote(scenario, CODE, BASE);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshot(BASE) });
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/trades`, (request) => ({ body: { symbol: CODE, venue: new URL(request.url()).searchParams.get("venue") ?? "combined", trades: [], skippedRows: 0 } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const normalWin = page.getByTestId("normal-order-window");
  await expect(normalWin).toBeVisible();
  await expect(normalWin).toHaveAttribute("data-writable", "");
  await expect(normalWin.getByTestId("normal-order-price-input")).toHaveValue("70,000");
  return normalWin;
}

test("일반주문창에서 지정가·시장가·최유리 주문을 전송한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.orderable = { amount: 20_000_000, cashAmount: 10_000_000, quantity: 285, cashQuantity: 142, unpaid: 0, deposit: 10_000_000, appliedRate: 40 };
  const win = await openNormalOrderRig(page, scenario);

  await win.getByTestId("normal-order-submit").click();
  await expect.poll(() => api.kiwoomOrders.length).toBe(1);
  expect(api.kiwoomOrders[0]!.body.ord_uv).toBe(String(BASE));

  await win.getByTestId("normal-order-type-market").click();
  await expect(win.getByTestId("normal-order-price-input")).toBeDisabled();
  await win.getByTestId("normal-order-submit").click();
  await expect.poll(() => api.kiwoomOrders.length).toBe(2);
  expect(api.kiwoomOrders[1]!.body.trde_tp).toBe("3");

  await win.getByTestId("normal-order-type-best_limit").click();
  await win.getByTestId("normal-order-submit").click();
  await expect.poll(() => api.kiwoomOrders.length).toBe(3);
  expect(api.kiwoomOrders[2]!.body.trde_tp).toBe("6");
});

test("한도 초과 시 버튼을 잠그고 최대로 맞추기로 수량을 조정한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.orderable = { amount: 2_100_000, cashAmount: 2_100_000, quantity: 30, cashQuantity: 30, unpaid: 0, deposit: 2_100_000, appliedRate: 100 };
  const win = await openNormalOrderRig(page, scenario);

  await win.getByTestId("normal-order-qty-input").fill("50");
  await expect(win.getByTestId("normal-order-submit")).toBeDisabled();
  await expect(win.getByTestId("normal-order-limit-danger")).toContainText("한도 초과");

  await win.getByTestId("normal-order-limit-fix").click();
  await expect(win.getByTestId("normal-order-qty-input")).toHaveValue("30");
  await expect(win.getByTestId("normal-order-submit")).toBeEnabled();
});

test("현금 한도를 넘고 미수로 가능하면 현금+미수로 바꾸기로 주문 구분을 바꿔 보낸다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.orderable = { cashAmount: 2_100_000, cashQuantity: 30, marginAmount: 5_250_000, marginQuantity: 75, deposit: 2_100_000, unpaid: 0, stockRate: 40, accountRate: 40, appliedRate: 40 };
  const win = await openNormalOrderRig(page, scenario);

  await win.getByTestId("normal-order-qty-input").fill("50");
  await expect(win.getByTestId("normal-order-submit")).toBeDisabled();
  await expect(win.getByTestId("normal-order-limit-danger")).toContainText("한도 초과");
  await expect(win.getByTestId("normal-order-limit-fix")).toHaveText("현금+미수로 바꾸기");

  await win.getByTestId("normal-order-limit-fix").click();
  await expect(win.getByTestId("normal-order-qty-input")).toHaveValue("50");
  await expect(win.getByTestId("normal-order-limit-danger")).toHaveCount(0);
  await expect(win.getByTestId("normal-order-submit")).toBeEnabled();

  await win.getByTestId("normal-order-submit").click();
  await expect.poll(() => api.kiwoomOrders.length).toBe(1);
  expect(api.kiwoomOrders[0]!.body.ord_qty).toBe("50");
});

test("미체결 탭에서 인라인 정정을 실행한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000101", "buy", BASE - 100, 5)]);
  const win = await openNormalOrderRig(page, scenario);

  await expect(win.getByTestId("normal-order-open-count")).toHaveText("1");
  await win.getByTestId("normal-order-tab-open").click();
  await win.getByTestId("normal-order-amend-0000101").click();
  await win.getByRole("button", { name: "정정가 한 호가 올리기" }).click();
  await win.getByTestId("normal-order-amend-apply").click();

  await expect.poll(() => api.kiwoomOrders.length).toBe(1);
  expect(api.kiwoomOrders[0]!.body.mdfy_uv).toBe(String(BASE));
});

test("같은 연동 색의 10호가 가격을 누르면 시장가가 지정가로 바뀌며 입력된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  const win = await openNormalOrderRig(page, scenario, true, "a", "a");
  const book = page.getByTestId("book-window");
  await expect(book.getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);

  await win.getByTestId("normal-order-type-market").click();
  await expect(win.getByTestId("normal-order-type-market")).toHaveAttribute("aria-pressed", "true");

  const targetRow = book.locator(`.mw-lr[data-price="${BASE + 200}"] .mw-px`);
  await expect(targetRow).toHaveAttribute("data-clickable", "");
  await targetRow.click();

  await expect(win.getByTestId("normal-order-type-limit")).toHaveAttribute("aria-pressed", "true");
  await expect(win.getByTestId("normal-order-price-input")).toHaveValue("70,200");
});

test("다른 연동 색의 10호가 가격 클릭은 무시된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  const win = await openNormalOrderRig(page, scenario, true, "b", "a");
  const book = page.getByTestId("book-window");
  await expect(book.getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);

  await win.getByTestId("normal-order-type-market").click();
  const targetRow = book.locator(`.mw-lr[data-price="${BASE + 200}"] .mw-px`);
  await expect(targetRow).not.toHaveAttribute("data-clickable", "");
  await targetRow.click();

  await expect(win.getByTestId("normal-order-type-market")).toHaveAttribute("aria-pressed", "true");
});
