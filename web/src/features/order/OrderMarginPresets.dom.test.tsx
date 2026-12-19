// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { OrderBook } from "../../api/generated/OrderBook";
import { browserFunding } from "../../orders/orders";
import { marketSocket } from "../../stores/realtime";
import { windowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { OrderWindow } from "./OrderWindow";
import { ORDERABLE_QUERY_KEY } from "./orderQueryKeys";
import { ACCOUNT, BASE, CODE, openOrder, setupOrderEnv } from "./orderTestHarness";

const SECOND_ACCOUNT = "kiwoom:87654321";

afterEach(() => {
  marketSocket.stop();
  localStorage.clear();
});

resetDomAfterEach();

function requireInput(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) throw new Error("expected HTMLInputElement");
  return element;
}

function requireButton(element: HTMLElement): HTMLButtonElement {
  if (!(element instanceof HTMLButtonElement)) throw new Error("expected HTMLButtonElement");
  return element;
}

function requireElement(selector: string): HTMLElement {
  const found = document.querySelector(selector);
  if (!(found instanceof HTMLElement)) throw new Error(`missing element: ${selector}`);
  return found;
}

const bookAround = (price: number): OrderBook => ({
  symbol: CODE,
  asks: [
    { price: price + 100, quantity: 500 },
    { price: price + 200, quantity: 400 },
    { price: price + 300, quantity: 300 },
  ],
  bids: [
    { price, quantity: 600 },
    { price: price - 100, quantity: 500 },
    { price: price - 200, quantity: 400 },
  ],
  totalAskQuantity: 1200,
  totalBidQuantity: 1500,
  afterHoursAskQuantity: null,
  afterHoursBidQuantity: null,
  bookTime: "10:00:00",
  expected: null,
});

test("현금·신용 전환은 즉시 바뀌며 보유 요약·한도·보유 탭·미체결 문구를 반영하고 칩 색을 바꾸지 않는다", async () => {
  const env = setupOrderEnv({
    orderable: { cashAmount: 500_000_000, marginAmount: 1_500_000_000, unpaid: 1_000_000 },
    creditOrderable: { eligible: true, amount: 1_000_000_000, quantity: 14_285, depositRate: 45 },
    holdings: [
      { code: CODE, name: "삼성전자", quantity: 100, sellableQuantity: 100, averagePrice: 68_000, currentPrice: BASE, evaluationProfit: 200_000, profitRateCenti: 294 },
    ],
    creditHoldings: [
      { code: CODE, name: "삼성전자", quantity: 40, sellableQuantity: 40, averagePrice: 71_000, currentPrice: BASE, evaluationProfit: -40_000, profitRateCenti: -141 },
      { code: "000660", name: "SK하이닉스", quantity: 5, sellableQuantity: 5, averagePrice: 200_000, currentPrice: 200_000, evaluationProfit: 0, profitRateCenti: 0 },
    ],
    openOrders: [
      openOrder("0000001", "buy", BASE - 100, 10, CODE, "삼성전자", true),
      openOrder("0000002", "buy", BASE - 200, 5, CODE, "삼성전자", false),
    ],
  });
  const { client, unmount } = renderWithProviders(<OrderWindow id={windowId("order")} />);

  const buyable = await screen.findByTestId("summary-buyable");
  await waitFor(() => expect(buyable.getAttribute("data-funding")).toBe("cash"));
  expect(buyable.hasAttribute("data-tone")).toBe(false);
  expect(buyable.getAttribute("aria-label")).toBe("매수 가능 · 현금");
  expect(screen.getByTestId("order-funding").textContent).toBe("현금");
  expect(buyable.textContent).toContain("500,000,000원");
  expect(buyable.getAttribute("data-unpaid")).toBe("1000000");
  await waitFor(() => expect(screen.getByTestId("summary-quantity").textContent).toContain("100"));
  expect(screen.getByTestId("summary-average").textContent).toContain("68,000");
  expect(screen.getByTestId("account-tab-holdings").getAttribute("aria-label")).toBe("보유종목 1");

  fireEvent.click(screen.getByTestId("account-tab-open"));
  const openRows = await screen.findAllByTestId("account-open-order");
  expect(openRows[0]?.textContent).toContain("신용 매수");
  expect(openRows[1]?.textContent).not.toContain("신용 매수");
  expect(openRows[1]?.textContent).toContain("매수");
  fireEvent.click(screen.getByTestId("account-tab-open"));

  fireEvent.click(buyable);
  const panel = await screen.findByTestId("funds-panel");
  expect(screen.getByTestId("funds-deposit-today").textContent).toContain("520,000,000원");
  expect(env.fundsCalls()).toBe(1);
  expect(screen.getByTestId("funds-no-margin").textContent).toContain("500,000,000원");
  expect(within(panel).getByTestId("funds-cash").textContent).toBe("현금미수 없음500,000,000원");
  expect(within(panel).getByTestId("funds-cash_margin").textContent).toBe("현금+미수미수 가능 · 계좌 40%1,500,000,000원");
  expect(screen.getByTestId("funds-unpaid")).toBeTruthy();

  fireEvent.click(screen.getByTestId("funds-cash_margin"));
  await waitFor(() => expect(buyable.getAttribute("data-funding")).toBe("cash_margin"));
  expect(buyable.getAttribute("aria-label")).toBe("매수 가능 · 현금+미수");
  expect(screen.getByTestId("order-funding").textContent).toBe("현금+미수");
  expect(buyable.textContent).toContain("1,500,000,000원");
  expect(screen.getByTestId("funding-toggle").getAttribute("data-funding")).toBe("cash_margin");
  expect(screen.getByTestId("summary-quantity").textContent).toContain("100");
  expect(screen.getByTestId("summary-average").textContent).toContain("68,000");
  expect(screen.getByTestId("account-tab-holdings").getAttribute("aria-label")).toBe("보유종목 1");

  fireEvent.click(screen.getByTestId("funds-credit"));
  await waitFor(() => expect(buyable.getAttribute("data-funding")).toBe("credit"));
  expect(buyable.hasAttribute("data-tone")).toBe(false);
  expect(buyable.getAttribute("aria-label")).toBe("매수 가능 · 신용");
  expect(screen.getByTestId("order-funding").textContent).toBe("신용");
  expect(buyable.textContent).toContain("1,000,000,000원");
  expect(screen.getByTestId("funding-toggle").getAttribute("data-funding")).toBe("credit");
  expect(screen.getByTestId("summary-quantity").textContent).toContain("40");
  expect(screen.getByTestId("summary-average").textContent).toContain("71,000");
  expect(screen.getByTestId("account-tab-holdings").getAttribute("aria-label")).toBe("보유종목 2");

  client.clear();
  unmount();

  setupOrderEnv({ orderable: { accountRate: 100, appliedRate: 100, cashAmount: 400_000_000, marginAmount: 1_200_000_000 } });
  const lockedView = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const lockedBuyable = await lockedView.findByTestId("summary-buyable");
  await waitFor(() => expect(lockedBuyable.getAttribute("data-funding")).toBe("cash"));
  expect(lockedBuyable.textContent).toContain("400,000,000원");
  fireEvent.click(lockedBuyable);
  const lockedPanel = await screen.findByTestId("funds-panel");
  expect(within(lockedPanel).getByTestId("funds-cash_margin").textContent).toBe("현금+미수미수 불가 · 계좌 100%400,000,000원");
  expect(within(lockedPanel).getByTestId("funds-cash_margin").hasAttribute("disabled")).toBe(false);
  expect(within(lockedPanel).queryByTestId("funds-no-margin")).toBeNull();
  lockedView.client.clear();
  lockedView.unmount();

  const failedEnv = setupOrderEnv();
  failedEnv.buyableFailMessage = "조회 실패";
  const failedBuyable = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const errBuyable = await failedBuyable.findByTestId("summary-buyable");
  await waitFor(() => expect(errBuyable.textContent).toContain("-"));
  failedBuyable.client.clear();
});

test("비율 매수 기준은 주문 구분이 정한다. 현금은 119주, 현금+미수는 298주를 계산하고 현금에서 200주는 막혀 현금+미수로 바꾸면 들어간다", async () => {
  const price = 72_000;
  const env = setupOrderEnv({
    quotePrice: price,
    orderable: {
      price,
      cashAmount: 8_596_000,
      cashQuantity: 119,
      marginAmount: 21_495_000,
      marginQuantity: 298,
      accountRate: 40,
      stockRate: 40,
      appliedRate: 40,
    },
  });
  env.orderBook = bookAround(price);

  const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const row = await screen.findByTestId("order-quantity-row");
  const modeGroup = within(row).getByRole("group", { name: "프리셋 기준" });
  const qtyInput = requireInput(screen.getByRole("textbox", { name: "수량" }));
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));

  fireEvent.click(within(modeGroup).getByRole("button", { name: "매수" }));
  const buyPresets = within(row).getByRole("group", { name: "매수 비율 프리셋" });
  const btnFull = requireButton(within(buyPresets).getByRole("button", { name: "전량" }));
  await waitFor(() => expect(btnFull.disabled).toBe(false));
  expect(btnFull.title).toContain("현금 매수가능");

  fireEvent.click(btnFull);
  expect(qtyInput.value).toBe("119");

  fireEvent.change(qtyInput, { target: { value: "200", selectionStart: 3 } });
  const cellAt72k = requireElement(`[data-order-cell][data-side="buy"][data-price="${price}"]`);
  fireEvent.dblClick(cellAt72k);
  const status = await screen.findByTestId("order-status");
  expect(status.textContent).toContain("현금 한도 8,596,000원을 넘습니다");
  expect(env.placedBodies()).toHaveLength(0);
  fireEvent.click(within(status).getByRole("button", { name: "현금+미수로 바꾸기" }));
  await waitFor(() => expect(screen.getByTestId("summary-buyable").getAttribute("data-funding")).toBe("cash_margin"));
  expect(localStorage.getItem(`tikk-gw-funding:${ACCOUNT}`)).toBeNull();

  fireEvent.dblClick(cellAt72k);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));
  expect(env.placedBodies()[0]).toMatchObject({ side: "buy", price, quantity: 200, funding: "cash_margin" });
  await waitFor(() => expect(screen.getByTestId("order-status").textContent).toContain("미수 약 5,804,000원"));

  await waitFor(() => expect(btnFull.title).toContain("현금+미수 매수가능"));
  fireEvent.click(btnFull);
  expect(qtyInput.value).toBe("298");
  client.clear();
});

test("신용 불가 종목은 사유로 막고, 신용 한도 조회 실패는 신용 카드만 비활성화하며 현금 주문은 정상 동작한다", async () => {
  const ineligibleEnv = setupOrderEnv({
    creditOrderable: { eligible: false, amount: 0, quantity: 0, depositRate: null, reason: "이 종목은 신용 매수 불가입니다" },
  });
  const first = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const firstBuyable = await first.findByTestId("summary-buyable");
  await waitFor(() => expect(firstBuyable.getAttribute("data-funding")).toBe("cash"));
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));

  fireEvent.click(firstBuyable);
  const creditBtn = requireButton(await screen.findByTestId("funds-credit"));
  expect(creditBtn.disabled).toBe(false);
  expect(creditBtn.textContent).toContain("불가 종목");
  fireEvent.click(creditBtn);
  await waitFor(() => expect(firstBuyable.getAttribute("data-funding")).toBe("credit"));

  const buyCell = requireElement(`[data-order-cell][data-side="buy"][data-price="${BASE}"]`);
  fireEvent.dblClick(buyCell);
  expect((await screen.findByTestId("order-status")).textContent).toContain("이 종목은 신용 매수 불가입니다");
  expect(ineligibleEnv.placedBodies()).toHaveLength(0);
  first.client.clear();
  first.unmount();

  const failEnv = setupOrderEnv();
  failEnv.creditBuyableFailMessage = "응답이 늦어지고 있습니다";
  const second = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const secondBuyable = await second.findByTestId("summary-buyable");
  await waitFor(() => expect(secondBuyable.getAttribute("data-funding")).toBe("cash"));
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));

  fireEvent.click(secondBuyable);
  const disabledCredit = requireButton(await screen.findByTestId("funds-credit"));
  await waitFor(() => expect(disabledCredit.disabled).toBe(true));
  expect(disabledCredit.textContent).toContain("조회 실패");
  expect(screen.getByTestId("funds-credit-reason").textContent).toBe("응답이 늦어지고 있습니다");
  fireEvent.click(secondBuyable);

  const cashBuyCell = requireElement(`[data-order-cell][data-side="buy"][data-price="${BASE}"]`);
  fireEvent.dblClick(cashBuyCell);
  await waitFor(() => expect(failEnv.placedBodies()).toHaveLength(1));
  expect(failEnv.placedBodies()[0]).toMatchObject({ side: "buy", price: BASE });
  second.client.clear();
});

test("부분 신용 매도 접수 문구를 상태 줄에 경고로 보이고, 주문 구분은 계좌별로 종목 변경·새로고침에도 유지된다", async () => {
  localStorage.clear();
  const accounts = [
    { keyId: "k1", broker: "kiwoom" as const, alias: "주계좌", market: true, state: "on" as const, accountRef: ACCOUNT, accountTail: "78" },
    { keyId: "k2", broker: "kiwoom" as const, alias: "보조계좌", market: true, state: "on" as const, accountRef: SECOND_ACCOUNT, accountTail: "21" },
  ];
  const env = setupOrderEnv({
    fundingStore: browserFunding(),
    ordersStatus: { state: "on", accountRef: ACCOUNT, accountTail: "78", message: "", accounts },
    creditHoldings: [{ code: CODE, name: "삼성전자", quantity: 15, sellableQuantity: 15, averagePrice: BASE, currentPrice: BASE, evaluationProfit: 0, profitRateCenti: 0 }],
  });
  env.placeReply = { state: "accepted", orderNo: "0000910", note: "신용 매도 15주 중 10주 접수, 5주 거절" };

  const first = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const buyable = await first.findByTestId("summary-buyable");
  await waitFor(() => expect(buyable.getAttribute("data-funding")).toBe("cash"));
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));

  fireEvent.click(buyable);
  fireEvent.click(await screen.findByTestId("funds-credit"));
  await waitFor(() => expect(buyable.getAttribute("data-funding")).toBe("credit"));
  expect(localStorage.getItem(`tikk-gw-funding:${ACCOUNT}`)).toBe("credit");
  fireEvent.click(buyable);

  const qtyInput = requireInput(screen.getByRole("textbox", { name: "수량" }));
  fireEvent.change(qtyInput, { target: { value: "15", selectionStart: 2 } });
  const sellCell = requireElement(`[data-order-cell][data-side="sell"][data-price="${BASE + 100}"]`);
  fireEvent.dblClick(sellCell);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));
  expect(env.placedBodies()[0]).toMatchObject({ side: "sell", quantity: 15, funding: "credit" });
  const statusEl = await screen.findByTestId("order-status");
  expect(statusEl.textContent).toContain("신용 매도 15주 중 10주 접수, 5주 거절");
  expect(statusEl.getAttribute("data-tone")).toBe("warn");

  act(() => {
    useLayoutStore.getState().setSymbol(windowId("cell-0"), { code: "000660" });
  });
  await waitFor(() => expect(screen.getByTestId("order-window").getAttribute("data-symbol")).toBe("000660"));
  await waitFor(() => expect(screen.getByTestId("summary-buyable").getAttribute("data-funding")).toBe("credit"));

  first.client.clear();
  first.unmount();

  setupOrderEnv({
    fundingStore: browserFunding(),
    ordersStatus: { state: "on", accountRef: ACCOUNT, accountTail: "78", message: "", accounts },
  });
  const reloaded = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const reloadedBuyable = await reloaded.findByTestId("summary-buyable");
  await waitFor(() => expect(reloadedBuyable.getAttribute("data-funding")).toBe("credit"));

  act(() => {
    const ui = useUiStore.getState();
    ui.setOrderSettings({ ...ui.prefs.orderSettings, account: SECOND_ACCOUNT });
  });
  await waitFor(() => expect(reloadedBuyable.getAttribute("data-funding")).toBe("cash"));

  act(() => {
    const ui = useUiStore.getState();
    ui.setOrderSettings({ ...ui.prefs.orderSettings, account: ACCOUNT });
  });
  await waitFor(() => expect(reloadedBuyable.getAttribute("data-funding")).toBe("credit"));
  reloaded.client.clear();
});

test("자금 창은 열 때만 예상 예수금을 읽고 계좌 사건에 다시 읽으며 실패해도 매수 한도를 남기고 다시 시도한다", async () => {
  const env = setupOrderEnv();
  env.fundsFailMessage = "조회 실패";
  const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const buyable = await screen.findByTestId("summary-buyable");
  await waitFor(() => expect(buyable.getAttribute("data-funding")).toBe("cash"));
  expect(env.fundsCalls()).toBe(0);

  fireEvent.click(buyable);
  const failure = await screen.findByTestId("funds-failure", undefined, { timeout: 10_000 });
  expect(failure.textContent).toContain("예상 예수금을 불러오지 못했습니다");
  expect(screen.getByTestId("funds-deposit-today").textContent).toContain("520,000,000원");
  expect(screen.getByTestId("funds-deposit-settled").textContent).toBe("D+2 예상-");
  expect(screen.getByTestId("funds-panel").textContent).toContain("1,500,000,000원");

  env.fundsFailMessage = null;
  env.funds = { settledDeposit: -1_240_000, loan: 10_000_000, collateralRate: 168.42 };
  fireEvent.click(within(failure).getByRole("button", { name: "다시 시도" }));
  expect((await screen.findByTestId("funds-shortage")).textContent).toContain("D+2에 1,240,000원이 모자랍니다");
  expect(screen.queryByTestId("funds-failure")).toBeNull();
  expect(screen.getByTestId("funds-withdrawable").textContent).toContain("480,000,000원");
  expect(screen.getByTestId("funds-loan").textContent).toBe("융자금10,000,000원담보비율168.42%");

  env.funds = { withdrawable: null };
  env.emitAccountUpdate();
  await waitFor(() => expect(screen.queryByTestId("funds-shortage")).toBeNull(), { timeout: 5_000 });
  expect(screen.queryByTestId("funds-withdrawable")).toBeNull();
  expect(screen.queryByTestId("funds-loan")).toBeNull();
  client.clear();
}, 20_000);

test("매수 비율 실시간 호버 미리보기·직접 편집 해제·매도 비율 고정 입력과 비활성화 없음을 검증한다", async () => {
  const env = setupOrderEnv({
    orderable: { cashAmount: 35_000_000, cashQuantity: 500, marginAmount: 70_000_000, marginQuantity: 1_000 },
    holdings: [{ code: CODE, name: "삼성전자", quantity: 120, sellableQuantity: 120, averagePrice: BASE, currentPrice: BASE, evaluationProfit: 0, profitRateCenti: 0 }],
    openOrders: [openOrder("0000001", "sell", BASE + 500, 50)],
  });

  const { client, unmount } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const row = await screen.findByTestId("order-quantity-row");
  const modeGroup = within(row).getByRole("group", { name: "프리셋 기준" });
  const qtyInput = requireInput(screen.getByRole("textbox", { name: "수량" }));

  expect(qtyInput.disabled).toBe(false);
  fireEvent.change(qtyInput, { target: { value: "15", selectionStart: 2 } });
  expect(qtyInput.value).toBe("15");

  fireEvent.click(within(modeGroup).getByRole("button", { name: "매수" }));
  const buyPresets = within(row).getByRole("group", { name: "매수 비율 프리셋" });
  const btn50 = requireButton(within(buyPresets).getByRole("button", { name: "50%" }));
  const btn75 = requireButton(within(buyPresets).getByRole("button", { name: "75%" }));
  const btnFull = requireButton(within(buyPresets).getByRole("button", { name: "전량" }));
  await waitFor(() => expect(btn50.disabled).toBe(false));
  expect(within(buyPresets).getAllByRole("button").map((b) => b.textContent)).toEqual(["25%", "50%", "75%", "전량"]);
  expect(useUiStore.getState().prefs.orderSettings.presetMode).toBe("buy");
  expect(btn50.getAttribute("aria-pressed")).toBe("false");
  expect(qtyInput.hasAttribute("data-ratio-active")).toBe(false);
  expect(qtyInput.disabled).toBe(false);

  fireEvent.click(btn50);
  expect(qtyInput.disabled).toBe(false);
  expect(qtyInput.value).toBe("250");
  expect(qtyInput.hasAttribute("data-ratio-active")).toBe(true);
  expect(qtyInput.getAttribute("data-ratio-source")).toBe("reference");
  expect(qtyInput.title).toContain("50%");
  expect(qtyInput.title).toContain("70,000");
  expect(btn50.getAttribute("aria-pressed")).toBe("true");
  expect(btn50.hasAttribute("data-picked")).toBe(true);

  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));

  const rowAtHigher = requireElement(`.mw-lr[data-price="${BASE + 100}"]`);
  const rowAtLower = requireElement(`.mw-lr[data-price="${BASE - 200}"]`);
  const cellAtBase = requireElement(`[data-order-cell][data-side="buy"][data-price="${BASE}"]`);
  const cellAtHigher = requireElement(`[data-order-cell][data-side="buy"][data-price="${BASE + 100}"]`);
  const cellAtLower = requireElement(`[data-order-cell][data-side="buy"][data-price="${BASE - 200}"]`);

  fireEvent.pointerEnter(rowAtHigher);
  expect(qtyInput.value).toBe("249");
  expect(qtyInput.getAttribute("data-ratio-source")).toBe("hover");
  expect(qtyInput.title).toContain("70,100");
  fireEvent.pointerLeave(rowAtHigher);
  expect(qtyInput.value).toBe("250");
  expect(qtyInput.getAttribute("data-ratio-source")).toBe("reference");

  fireEvent.pointerEnter(cellAtBase);
  expect(within(cellAtBase).getByTestId("order-preview").textContent).toBe("매수 250");
  expect(qtyInput.value).toBe("250");
  expect(qtyInput.getAttribute("data-ratio-source")).toBe("hover");
  fireEvent.pointerLeave(cellAtBase);
  expect(qtyInput.getAttribute("data-ratio-source")).toBe("reference");

  fireEvent.pointerEnter(cellAtHigher);
  expect(within(cellAtHigher).getByTestId("order-preview").textContent).toBe("매수 249");
  expect(qtyInput.value).toBe("249");
  expect(qtyInput.getAttribute("data-ratio-source")).toBe("hover");
  fireEvent.pointerLeave(cellAtHigher);
  expect(qtyInput.value).toBe("250");
  expect(qtyInput.getAttribute("data-ratio-source")).toBe("reference");

  fireEvent.click(btn75);
  expect(btn75.getAttribute("aria-pressed")).toBe("true");
  expect(qtyInput.value).toBe("375");
  expect(qtyInput.getAttribute("data-ratio-source")).toBe("reference");

  fireEvent.click(btnFull);
  expect(btnFull.getAttribute("aria-pressed")).toBe("true");
  expect(qtyInput.value).toBe("500");
  fireEvent.pointerEnter(rowAtLower);
  expect(qtyInput.value).toBe("501");
  expect(qtyInput.getAttribute("data-ratio-source")).toBe("hover");
  fireEvent.pointerLeave(rowAtLower);
  expect(qtyInput.value).toBe("500");

  fireEvent.click(btnFull);
  expect(btnFull.getAttribute("aria-pressed")).toBe("false");
  expect(qtyInput.hasAttribute("data-ratio-active")).toBe(false);
  expect(qtyInput.hasAttribute("data-ratio-source")).toBe(false);
  expect(qtyInput.value).toBe("15");

  fireEvent.click(btnFull);
  expect(btnFull.getAttribute("aria-pressed")).toBe("true");
  expect(qtyInput.hasAttribute("data-ratio-active")).toBe(true);
  expect(qtyInput.value).toBe("500");

  fireEvent.pointerEnter(cellAtHigher);
  expect(within(cellAtHigher).getByTestId("order-preview").textContent).toBe("매수 499");
  expect(qtyInput.value).toBe("499");
  fireEvent.pointerLeave(cellAtHigher);

  fireEvent.dblClick(cellAtHigher);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));
  expect(env.placedBodies()[0]).toMatchObject({ side: "buy", price: BASE + 100, quantity: 499 });
  expect(btnFull.getAttribute("aria-pressed")).toBe("false");
  expect(qtyInput.hasAttribute("data-ratio-active")).toBe(false);
  expect(qtyInput.value).toBe("15");
  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("35,000,000원"));

  fireEvent.dblClick(cellAtBase);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(2));
  expect(env.placedBodies()[1]).toMatchObject({ side: "buy", price: BASE, quantity: 15 });
  await waitFor(() => expect(screen.getByTestId("order-status").textContent).toContain("접수 · 매수 15"));
  await client.invalidateQueries({ queryKey: ORDERABLE_QUERY_KEY });
  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("35,000,000원"));

  fireEvent.click(btn50);
  expect(btn50.getAttribute("aria-pressed")).toBe("true");
  expect(qtyInput.value).toBe("250");
  fireEvent.change(qtyInput, { target: { value: "5", selectionStart: 1 } });
  expect(btn50.getAttribute("aria-pressed")).toBe("false");
  expect(qtyInput.hasAttribute("data-ratio-active")).toBe(false);
  expect(qtyInput.value).toBe("5");

  fireEvent.click(btn50);
  expect(btn50.getAttribute("aria-pressed")).toBe("true");
  expect(qtyInput.value).toBe("250");
  fireEvent.keyDown(qtyInput, { key: "2" });
  expect(btn50.getAttribute("aria-pressed")).toBe("false");
  expect(qtyInput.hasAttribute("data-ratio-active")).toBe(false);
  expect(qtyInput.value).toBe("250");

  fireEvent.click(btn50);
  expect(qtyInput.value).toBe("250");
  fireEvent.keyDown(qtyInput, { key: "ArrowUp" });
  expect(btn50.getAttribute("aria-pressed")).toBe("false");
  expect(qtyInput.hasAttribute("data-ratio-active")).toBe(false);
  expect(qtyInput.value).toBe("251");

  fireEvent.click(btn50);
  expect(qtyInput.value).toBe("250");
  fireEvent.keyDown(qtyInput, { key: "ArrowDown" });
  expect(btn50.getAttribute("aria-pressed")).toBe("false");
  expect(qtyInput.value).toBe("249");

  fireEvent.click(btn50);
  expect(qtyInput.value).toBe("250");
  fireEvent.paste(qtyInput);
  expect(btn50.getAttribute("aria-pressed")).toBe("false");
  expect(qtyInput.hasAttribute("data-ratio-active")).toBe(false);
  expect(qtyInput.value).toBe("250");

  fireEvent.click(btn50);
  expect(qtyInput.value).toBe("250");
  fireEvent.keyDown(qtyInput, { key: "Backspace" });
  expect(btn50.getAttribute("aria-pressed")).toBe("false");
  expect(qtyInput.hasAttribute("data-ratio-active")).toBe(false);
  expect(qtyInput.value).toBe("250");

  fireEvent.click(btnFull);
  fireEvent.dblClick(cellAtLower);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(3));
  expect(env.placedBodies()[2]).toMatchObject({ side: "buy", price: BASE - 200, quantity: 501 });

  fireEvent.click(within(modeGroup).getByRole("button", { name: "매도" }));
  const sellPresets = within(row).getByRole("group", { name: "매도 비율 프리셋" });
  const sell25 = requireButton(within(sellPresets).getByRole("button", { name: "25%" }));
  const sellFull = requireButton(within(sellPresets).getByRole("button", { name: "전량" }));
  expect(sell25.getAttribute("aria-pressed")).toBeNull();
  fireEvent.click(sell25);
  expect(qtyInput.disabled).toBe(false);
  expect(qtyInput.value).toBe("17");
  expect(sell25.hasAttribute("data-picked")).toBe(true);
  fireEvent.change(qtyInput, { target: { value: "18", selectionStart: 2 } });
  expect(sell25.hasAttribute("data-picked")).toBe(false);
  expect(qtyInput.value).toBe("18");

  fireEvent.click(sellFull);
  expect(qtyInput.disabled).toBe(false);
  expect(qtyInput.value).toBe("70");
  expect(sellFull.hasAttribute("data-picked")).toBe(true);
  fireEvent.keyDown(qtyInput, { key: "ArrowUp" });
  expect(sellFull.hasAttribute("data-picked")).toBe(false);
  expect(qtyInput.value).toBe("71");

  fireEvent.click(sell25);
  expect(sell25.hasAttribute("data-picked")).toBe(true);
  fireEvent.keyDown(qtyInput, { key: "1" });
  expect(sell25.hasAttribute("data-picked")).toBe(false);

  client.clear();
  unmount();

  setupOrderEnv({
    orderable: { cashAmount: 140_000, cashQuantity: 2, marginAmount: 140_000, marginQuantity: 2 },
    holdings: [{ code: CODE, name: "삼성전자", quantity: 3, sellableQuantity: 3, averagePrice: BASE, currentPrice: BASE, evaluationProfit: 0, profitRateCenti: 0 }],
  });
  const smallView = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const smallRow = await smallView.findByTestId("order-quantity-row");
  const smallInput = requireInput(smallView.getByRole("textbox", { name: "수량" }));
  fireEvent.click(within(smallRow).getByRole("button", { name: "매수" }));
  const smallBuy50 = requireButton(within(within(smallRow).getByRole("group", { name: "매수 비율 프리셋" })).getByRole("button", { name: "50%" }));
  await waitFor(() => expect(smallBuy50.disabled).toBe(false));
  fireEvent.click(smallBuy50);
  expect(smallInput.value).toBe("1");
  expect(smallInput.hasAttribute("data-ratio-zero")).toBe(false);
  const smallHigherRow = requireElement(`.mw-lr[data-price="${BASE + 100}"]`);
  fireEvent.pointerEnter(smallHigherRow);
  expect(smallInput.value).toBe("0");
  expect(smallInput.getAttribute("data-ratio-source")).toBe("hover");
  expect(smallInput.hasAttribute("data-ratio-zero")).toBe(true);
  fireEvent.pointerLeave(smallHigherRow);
  expect(smallInput.value).toBe("1");
  expect(smallInput.hasAttribute("data-ratio-zero")).toBe(false);

  fireEvent.click(within(smallRow).getByRole("button", { name: "매도" }));
  const btns = within(within(smallRow).getByRole("group", { name: "매도 비율 프리셋" })).getAllByRole("button").map(requireButton);
  await waitFor(() => expect(btns[1]?.disabled).toBe(false));
  expect(btns[0]?.disabled).toBe(true);
  const sell50 = btns[1];
  if (!sell50) throw new Error("missing sell 50% button");
  fireEvent.click(sell50);
  expect(smallInput.disabled).toBe(false);
  expect(smallInput.value).toBe("1");
  smallView.client.clear();
});
