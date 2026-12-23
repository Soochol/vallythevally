// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { OrderBook } from "../../api/generated/OrderBook";
import { windowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { NormalOrderWindow } from "./NormalOrderWindow";
import { ORDERABLE_QUERY_KEY } from "./orderQueryKeys";
import { OrderWindow } from "./OrderWindow";
import { ACCOUNT, CODE, SETTINGS_CHART, setupOrderEnv } from "./orderTestHarness";

const PRICE = 72_000;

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

const bookAtPrice = (price: number): OrderBook => ({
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

test("호가주문창은 현금 매수 접수 직후 한도 재조회 전 두 번째 현금 매수를 남은 현금 한도로 막는다", async () => {
  const env = setupOrderEnv({
    quotePrice: PRICE,
    orderable: {
      price: PRICE,
      cashAmount: 8_596_000,
      cashQuantity: 119,
      marginAmount: 21_495_000,
      marginQuantity: 298,
      accountRate: 40,
      stockRate: 40,
      appliedRate: 40,
    },
  });
  env.orderBook = bookAtPrice(PRICE);

  const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const qtyInput = requireInput(await screen.findByRole("textbox", { name: "수량" }));
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));
  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("8,596,000원"));

  env.emitAccountUpdate({
    type: "order_changed",
    order: {
      orderNo: "0000001",
      symbol: CODE,
      side: "buy",
      price: { kind: "limit", price: PRICE },
      quantity: 1,
      remainingQuantity: 1,
      state: "accepted",
      credit: false,
    },
  });

  fireEvent.change(qtyInput, { target: { value: "100", selectionStart: 3 } });
  const cellAt72k = requireElement(`[data-order-cell][data-side="buy"][data-price="${PRICE}"]`);
  fireEvent.dblClick(cellAt72k);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));
  expect(env.placedBodies()[0]).toMatchObject({ side: "buy", price: PRICE, quantity: 100 });

  fireEvent.change(qtyInput, { target: { value: "30", selectionStart: 2 } });
  fireEvent.dblClick(cellAt72k);

  const status = await screen.findByTestId("order-status");
  expect(status.textContent).toContain("현금 한도 1,396,000원을 넘습니다");
  expect(env.placedBodies()).toHaveLength(1);

  fireEvent.change(qtyInput, { target: { value: "10", selectionStart: 2 } });
  fireEvent.dblClick(cellAt72k);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(2));

  fireEvent.dblClick(cellAt72k);
  await waitFor(() => expect(screen.getByTestId("order-status").textContent).toContain("현금 한도 676,000원을 넘습니다"));
  expect(env.placedBodies()).toHaveLength(2);
  client.clear();
});

test("일반주문창은 현금 매수 접수 직후 한도 재조회 전 남은 현금을 넘는 두 번째 매수를 막는다", async () => {
  const env = setupOrderEnv({
    quotePrice: PRICE,
    orderable: {
      price: PRICE,
      cashAmount: 8_596_000,
      cashQuantity: 119,
      marginAmount: 21_495_000,
      marginQuantity: 298,
      accountRate: 40,
      stockRate: 40,
      appliedRate: 40,
    },
  });
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, orderSettings: { ...s.prefs.orderSettings, confirmOrders: false } } }));
  const id = windowId("normal-order-1");
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, period: "D", chartSettings: SETTINGS_CHART },
        { id, link: "a", kind: "normal_order" },
      ],
    },
  }));

  const { client } = renderWithProviders(<NormalOrderWindow id={id} />);
  const priceInput = requireInput(await screen.findByTestId("normal-order-price-input"));
  await waitFor(() => expect(priceInput.value).toBe("72,000"));
  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("8,596,000원"));

  env.emitAccountUpdate({
    type: "order_changed",
    order: {
      orderNo: "0000001",
      symbol: CODE,
      side: "buy",
      price: { kind: "limit", price: PRICE },
      quantity: 1,
      remainingQuantity: 1,
      state: "accepted",
      credit: false,
    },
  });

  const qtyInput = requireInput(screen.getByTestId("normal-order-qty-input"));
  const submit = requireButton(screen.getByTestId("normal-order-submit"));
  fireEvent.change(qtyInput, { target: { value: "100" } });
  fireEvent.click(submit);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));

  fireEvent.change(qtyInput, { target: { value: "30" } });
  await waitFor(() => expect(submit.disabled).toBe(true));
  expect(submit.textContent).toContain("주문 가능 한도 초과");
  fireEvent.click(submit);
  expect(env.placedBodies()).toHaveLength(1);
  client.clear();
});

test("거절된 현금 매수는 전송 중 예약했던 한도를 즉시 되돌린다", async () => {
  const env = setupOrderEnv({
    quotePrice: PRICE,
    orderable: {
      price: PRICE,
      cashAmount: 8_596_000,
      cashQuantity: 119,
      marginAmount: 21_495_000,
      marginQuantity: 298,
      accountRate: 40,
      stockRate: 40,
      appliedRate: 40,
    },
  });
  env.orderBook = bookAtPrice(PRICE);

  let resolveFirst!: (reply: { body: Record<string, unknown> }) => void;
  let calls = 0;
  env.customPlaceHandler = (req) => {
    calls += 1;
    if (calls === 1) {
      return new Promise((resolve) => {
        resolveFirst = resolve;
      });
    }
    return {
      body: {
        commandId: req.commandId,
        accountRef: ACCOUNT,
        kind: "buy",
        code: CODE,
        venue: "krx",
        quantity: req.quantity,
        price: req.price,
        targetOrderNo: null,
        state: "accepted",
        reason: null,
        orderNo: "ord-2",
        reconciled: false,
        createdAt: 1_794_186_000,
        updatedAt: 1_794_186_000,
      },
    };
  };

  const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const qtyInput = requireInput(await screen.findByRole("textbox", { name: "수량" }));
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));
  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("8,596,000원"));

  env.emitAccountUpdate({
    type: "order_changed",
    order: {
      orderNo: "0000001",
      symbol: CODE,
      side: "buy",
      price: { kind: "limit", price: PRICE },
      quantity: 1,
      remainingQuantity: 1,
      state: "accepted",
      credit: false,
    },
  });

  fireEvent.change(qtyInput, { target: { value: "100", selectionStart: 3 } });
  const cellAt72k = requireElement(`[data-order-cell][data-side="buy"][data-price="${PRICE}"]`);
  fireEvent.dblClick(cellAt72k);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));
  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("1,396,000원"));

  resolveFirst({
    body: {
      commandId: env.placedBodies()[0]!.commandId,
      accountRef: ACCOUNT,
      kind: "buy",
      code: CODE,
      venue: "krx",
      quantity: 100,
      price: PRICE,
      targetOrderNo: null,
      state: "rejected",
      reason: "kiwoom_rejected",
      orderNo: null,
      reconciled: false,
      createdAt: 1_794_186_000,
      updatedAt: 1_794_186_000,
    },
  });

  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("8,596,000원"));

  fireEvent.dblClick(cellAt72k);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(2));
  expect(env.placedBodies()[1]).toMatchObject({ side: "buy", price: PRICE, quantity: 100 });
  client.clear();
});

test("한도 재조회가 접수 뒤에 끝나면 예약을 이중 차감하지 않고 새 잔여 한도 그대로 쓴다", async () => {
  const env = setupOrderEnv({
    quotePrice: PRICE,
    orderable: {
      price: PRICE,
      cashAmount: 8_596_000,
      cashQuantity: 119,
      marginAmount: 21_495_000,
      marginQuantity: 298,
      accountRate: 40,
      stockRate: 40,
      appliedRate: 40,
    },
  });
  env.orderBook = bookAtPrice(PRICE);

  const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const qtyInput = requireInput(await screen.findByRole("textbox", { name: "수량" }));
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));
  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("8,596,000원"));

  env.emitAccountUpdate({
    type: "order_changed",
    order: {
      orderNo: "0000001",
      symbol: CODE,
      side: "buy",
      price: { kind: "limit", price: PRICE },
      quantity: 1,
      remainingQuantity: 1,
      state: "accepted",
      credit: false,
    },
  });

  fireEvent.change(qtyInput, { target: { value: "100", selectionStart: 3 } });
  const cellAt72k = requireElement(`[data-order-cell][data-side="buy"][data-price="${PRICE}"]`);
  fireEvent.dblClick(cellAt72k);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));
  await waitFor(() => expect(screen.getByTestId("order-status").textContent).toContain("접수 · 매수 100"));
  expect(screen.getByTestId("summary-buyable").textContent).toContain("1,396,000원");

  env.orderable = {
    price: PRICE,
    cashAmount: 1_396_000,
    cashQuantity: 19,
    marginAmount: 14_295_000,
    marginQuantity: 198,
    accountRate: 40,
    stockRate: 40,
    appliedRate: 40,
  };
  await client.invalidateQueries({ queryKey: ORDERABLE_QUERY_KEY });
  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("1,396,000원"));

  fireEvent.change(qtyInput, { target: { value: "19", selectionStart: 2 } });
  fireEvent.dblClick(cellAt72k);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(2));
  expect(env.placedBodies()[1]).toMatchObject({ side: "buy", price: PRICE, quantity: 19 });
  client.clear();
});

test("같은 틱 연속 더블클릭과 일반주문 연속 클릭도 렌더 전 동기 예약으로 두 번째 매수를 막는다", async () => {
  const env = setupOrderEnv({
    quotePrice: PRICE,
    orderable: {
      price: PRICE,
      cashAmount: 8_596_000,
      cashQuantity: 119,
      marginAmount: 21_495_000,
      marginQuantity: 298,
      accountRate: 40,
      stockRate: 40,
      appliedRate: 40,
    },
  });
  env.orderBook = bookAtPrice(PRICE);
  let resolveFirstOrder!: (reply: { body: Record<string, unknown> }) => void;
  env.customPlaceHandler = () => new Promise((resolve) => {
    resolveFirstOrder = resolve;
  });

  const firstView = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const qtyInput = requireInput(await screen.findByRole("textbox", { name: "수량" }));
  await waitFor(() => expect(screen.getByTestId("order-window").hasAttribute("data-writable")).toBe(true));
  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("8,596,000원"));

  env.emitAccountUpdate({
    type: "order_changed",
    order: {
      orderNo: "0000001",
      symbol: CODE,
      side: "buy",
      price: { kind: "limit", price: PRICE },
      quantity: 1,
      remainingQuantity: 1,
      state: "accepted",
      credit: false,
    },
  });

  fireEvent.change(qtyInput, { target: { value: "100", selectionStart: 3 } });
  const cellAt72k = requireElement(`[data-order-cell][data-side="buy"][data-price="${PRICE}"]`);
  act(() => {
    cellAt72k.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    cellAt72k.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  });

  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));
  expect(screen.getByTestId("summary-buyable").textContent).toContain("1,396,000원");

  fireEvent.dblClick(cellAt72k);
  expect((await screen.findByTestId("order-status")).textContent).toContain("현금 한도 1,396,000원을 넘습니다");
  expect(env.placedBodies()).toHaveLength(1);
  resolveFirstOrder({
    body: {
      commandId: env.placedBodies()[0]!.commandId,
      accountRef: ACCOUNT,
      kind: "buy",
      code: CODE,
      venue: "krx",
      quantity: 100,
      price: PRICE,
      targetOrderNo: null,
      state: "accepted",
      reason: null,
      orderNo: "ord-rapid-1",
      reconciled: false,
      createdAt: 1_794_186_000,
      updatedAt: 1_794_186_000,
    },
  });
  await waitFor(() => expect(screen.getByTestId("order-status").textContent).toContain("접수 · 매수 100"));
  expect(env.placedBodies()).toHaveLength(1);
  firstView.client.clear();
  firstView.unmount();

  const normalEnv = setupOrderEnv({
    quotePrice: PRICE,
    orderable: {
      price: PRICE,
      cashAmount: 8_596_000,
      cashQuantity: 119,
      marginAmount: 21_495_000,
      marginQuantity: 298,
      accountRate: 40,
      stockRate: 40,
      appliedRate: 40,
    },
  });
  let resolveNormalOrder!: (reply: { body: Record<string, unknown> }) => void;
  normalEnv.customPlaceHandler = () => new Promise((resolve) => {
    resolveNormalOrder = resolve;
  });
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, orderSettings: { ...s.prefs.orderSettings, confirmOrders: false } } }));
  const id = windowId("normal-order-rapid");
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, period: "D", chartSettings: SETTINGS_CHART },
        { id, link: "a", kind: "normal_order" },
      ],
    },
  }));

  const secondView = renderWithProviders(<NormalOrderWindow id={id} />);
  const priceInput = requireInput(await screen.findByTestId("normal-order-price-input"));
  await waitFor(() => expect(priceInput.value).toBe("72,000"));
  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("8,596,000원"));

  normalEnv.emitAccountUpdate({
    type: "order_changed",
    order: {
      orderNo: "0000002",
      symbol: CODE,
      side: "buy",
      price: { kind: "limit", price: PRICE },
      quantity: 1,
      remainingQuantity: 1,
      state: "accepted",
      credit: false,
    },
  });

  const normalQty = requireInput(screen.getByTestId("normal-order-qty-input"));
  const submit = requireButton(screen.getByTestId("normal-order-submit"));
  fireEvent.change(normalQty, { target: { value: "100" } });
  act(() => {
    submit.click();
    submit.click();
  });

  await waitFor(() => expect(normalEnv.placedBodies()).toHaveLength(1));
  await waitFor(() => expect(submit.disabled).toBe(true));
  expect(submit.textContent).toContain("주문 가능 한도 초과");
  expect(normalEnv.placedBodies()).toHaveLength(1);
  resolveNormalOrder({
    body: {
      commandId: normalEnv.placedBodies()[0]!.commandId,
      accountRef: ACCOUNT,
      kind: "buy",
      code: CODE,
      venue: "krx",
      quantity: 100,
      price: PRICE,
      targetOrderNo: null,
      state: "accepted",
      reason: null,
      orderNo: "ord-rapid-2",
      reconciled: false,
      createdAt: 1_794_186_000,
      updatedAt: 1_794_186_000,
    },
  });
  await waitFor(() => expect(screen.getByTestId("order-status").textContent).toContain("접수 · 매수 100"));
  expect(normalEnv.placedBodies()).toHaveLength(1);
  secondView.client.clear();
});

test("시장가 매수는 상한가로 잡아 둔 현금만큼 다음 매수 한도를 줄인다", async () => {
  const env = setupOrderEnv({
    quotePrice: PRICE,
    priceLimits: { upperLimit: 93_600, lowerLimit: 50_400 },
    orderable: { price: PRICE, cashAmount: 8_596_000, cashQuantity: 119, marginAmount: 21_495_000, marginQuantity: 298, accountRate: 40, stockRate: 40, appliedRate: 40 },
  });
  env.customPlaceHandler = () => new Promise(() => undefined);
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, orderSettings: { ...s.prefs.orderSettings, confirmOrders: false } } }));
  const id = windowId("normal-order-market");
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, period: "D", chartSettings: SETTINGS_CHART },
        { id, link: "a", kind: "normal_order" },
      ],
    },
  }));

  const { client } = renderWithProviders(<NormalOrderWindow id={id} />);
  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("8,596,000원"));
  fireEvent.click(screen.getByTestId("normal-order-type-market"));
  fireEvent.change(requireInput(screen.getByTestId("normal-order-qty-input")), { target: { value: "50" } });
  const submit = requireButton(screen.getByTestId("normal-order-submit"));
  fireEvent.click(submit);

  await waitFor(() => expect(env.placedBodies()).toHaveLength(1));
  await waitFor(() => expect(screen.getByTestId("summary-buyable").textContent).toContain("3,916,000원"));
  await waitFor(() => expect(submit.disabled).toBe(true));
  expect(submit.textContent).toContain("주문 가능 한도 초과");
  client.clear();
});
