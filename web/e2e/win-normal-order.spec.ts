import { BASE, expect, openNormalOrderRig, openOrder, ordersOn, test, tradingApi } from "./order-window";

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

test("총 주문 금액과 한도 띠 없이 수량 줄에 가능 수량을 보이고 한도 초과 시 버튼을 잠그고 전량으로 맞춘다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.orderable = { amount: 2_100_000, cashAmount: 2_100_000, quantity: 30, cashQuantity: 30, unpaid: 0, deposit: 2_100_000, appliedRate: 100 };
  const win = await openNormalOrderRig(page, scenario);

  await expect(win.getByTestId("normal-order-amount-input")).toHaveCount(0);
  await expect(win.getByTestId("normal-order-limit-strip")).toHaveCount(0);
  await expect(win.getByTestId("normal-order-qty-max")).toHaveText("최대 30주");

  await win.getByTestId("normal-order-qty-input").fill("50");
  await expect(win.getByTestId("normal-order-submit")).toBeDisabled();
  await expect(win.getByTestId("normal-order-submit")).toHaveText("주문 가능 한도 초과");

  await win.getByTestId("normal-order-ratio-100").click();
  await expect(win.getByTestId("normal-order-qty-input")).toHaveValue("30");
  await expect(win.getByTestId("normal-order-submit")).toBeEnabled();

  await win.getByTestId("normal-order-tab-sell").click();
  await expect(win.getByTestId("normal-order-qty-max")).toHaveText("매도가능 100,000주");
});

test("현금 한도를 넘고 미수로 가능하면 계좌 자금 팝오버에서 현금+미수로 바꿔 보낸다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.orderable = { cashAmount: 2_100_000, cashQuantity: 30, marginAmount: 5_250_000, marginQuantity: 75, deposit: 2_100_000, unpaid: 0, stockRate: 40, accountRate: 40, appliedRate: 40 };
  const win = await openNormalOrderRig(page, scenario);

  await win.getByTestId("normal-order-qty-input").fill("50");
  await expect(win.getByTestId("normal-order-submit")).toBeDisabled();
  await expect(win.getByTestId("normal-order-submit")).toHaveText("주문 가능 한도 초과");

  await win.getByTestId("summary-buyable").click();
  await page.getByTestId("funds-cash_margin").click();
  await page.keyboard.press("Escape");

  await expect(win.getByTestId("normal-order-qty-max")).toHaveText("최대 75주");
  await expect(win.getByTestId("normal-order-qty-input")).toHaveValue("50");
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

test("같은 연동 그룹의 10호가 가격을 누르면 시장가가 지정가로 바뀌며 입력된다", async ({ page, scenario }) => {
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

test("다른 연동 그룹의 10호가 가격 클릭은 무시된다", async ({ page, scenario }) => {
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

test("좁은 일반주문 창은 현금만 억 단위로 줄이고 수량과 손익은 자르지 않으며 넓으면 전체 금액을 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.orderable = { amount: 500_000_000, cashAmount: 500_000_000, quantity: 7_142, cashQuantity: 7_142, unpaid: 0, deposit: 500_000_000, appliedRate: 100 };
  const win = await openNormalOrderRig(page, scenario);
  const amount = win.getByTestId("summary-buyable").locator("b");
  const shown = () => amount.evaluate((element) => ({ full: element.firstElementChild!.getClientRects().length > 0, short: getComputedStyle(element, "::before").content }));
  await win.evaluate((element) => { element.closest<HTMLElement>(".window-frame")!.style.width = "300px"; });
  await expect.poll(shown).toEqual({ full: false, short: '"5억"' });
  await expect(amount).toHaveAttribute("title", "500,000,000원");
  const clipped = await win.locator(".no-summary-row .win-figure-value").evaluateAll((values) => values.filter((value) => value.scrollWidth > value.clientWidth).length);
  expect(clipped).toBe(0);
  await win.evaluate((element) => { element.closest<HTMLElement>(".window-frame")!.style.width = "420px"; });
  await expect.poll(shown).toEqual({ full: true, short: "none" });
});

test("가장 작은 창에서도 주문 단추가 보이고 키보드만으로 가격과 수량을 넣어 주문한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  const win = await openNormalOrderRig(page, scenario);
  await win.evaluate((element) => {
    const frame = element.closest<HTMLElement>(".window-frame")!;
    frame.style.width = "280px";
    frame.style.height = "360px";
  });
  const submit = win.getByTestId("normal-order-submit");
  await expect(submit).toBeInViewport({ ratio: 1 });
  const overflow = await win.evaluate((element) => {
    const body = element.querySelector(".no-body")!;
    const rows = [...element.querySelectorAll(".no-under")];
    return { body: body.scrollWidth - body.clientWidth, rows: rows.map((row) => row.scrollWidth - row.clientWidth) };
  });
  expect(overflow).toEqual({ body: 0, rows: [0, 0] });

  await win.getByTestId("normal-order-price-input").click();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(win.getByTestId("normal-order-qty-input")).toBeFocused();
  await page.keyboard.type("7");
  await page.keyboard.press("Enter");
  await expect(submit).toBeFocused();
  expect(api.kiwoomOrders).toHaveLength(0);
  await page.keyboard.press("Enter");
  await expect.poll(() => api.kiwoomOrders.length).toBe(1);
  expect(api.kiwoomOrders[0]!.body).toMatchObject({ ord_uv: String(BASE + 100), ord_qty: "7" });
});
