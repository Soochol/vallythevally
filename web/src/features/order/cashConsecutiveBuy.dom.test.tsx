// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { OrderBook } from "../../api/generated/OrderBook";
import { windowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { NormalOrderWindow } from "./NormalOrderWindow";
import { OrderWindow } from "./OrderWindow";
import { CODE, SETTINGS_CHART, setupOrderEnv } from "./orderTestHarness";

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
  expect(screen.getByTestId("normal-order-limit-danger").textContent).toContain("한도 초과");
  fireEvent.click(submit);
  expect(env.placedBodies()).toHaveLength(1);
  client.clear();
});
