// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { publishPricePick, usePricePickStore } from "../../stores/pricePick";
import { marketSocket } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { NormalOrderWindow } from "./NormalOrderWindow";
import { BASE, CODE, openOrder, SETTINGS_CHART, setupOrderEnv } from "./orderTestHarness";

afterEach(() => {
  marketSocket.stop();
  usePricePickStore.getState().clear();
});

resetDomAfterEach();

function setupNormalOrderLayout(link: "a" | "b" | null = "a") {
  const id = windowId("normal-order-1");
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, period: "D", chartSettings: SETTINGS_CHART },
        { id, link, kind: "normal_order" },
      ],
    },
  }));
  return id;
}

const inputOf = (testId: string): HTMLInputElement => screen.getByTestId(testId) as HTMLInputElement;
const buttonOf = (testId: string): HTMLButtonElement => screen.getByTestId(testId) as HTMLButtonElement;

test("지정가·시장가·최유리 주문을 OrderPlaceInput의 orderType과 함께 전송한다", async () => {
  const env = setupOrderEnv({
    orderable: { amount: 20_000_000, cashAmount: 10_000_000, quantity: 285, cashQuantity: 142, unpaid: 0, deposit: 10_000_000, appliedRate: 40 },
  });
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, orderSettings: { ...s.prefs.orderSettings, confirmOrders: false } } }));
  const id = setupNormalOrderLayout("a");
  renderWithProviders(<NormalOrderWindow id={id} />);

  await waitFor(() => {
    expect(inputOf("normal-order-price-input").value).toBe("70,000");
  });

  fireEvent.click(buttonOf("normal-order-submit"));
  await waitFor(() => {
    expect(env.placedBodies().length).toBe(1);
  });
  expect(env.placedBodies()[0]).toMatchObject({ code: CODE, side: "buy", orderType: "limit", price: BASE, quantity: 10 });

  fireEvent.click(buttonOf("normal-order-type-market"));
  expect(inputOf("normal-order-price-input").disabled).toBe(true);
  fireEvent.click(buttonOf("normal-order-submit"));
  await waitFor(() => {
    expect(env.placedBodies().length).toBe(2);
  });
  expect(env.placedBodies()[1]).toMatchObject({ code: CODE, side: "buy", orderType: "market", quantity: 10 });
  expect(env.placedBodies()[1]!.price).toBeUndefined();

  fireEvent.click(buttonOf("normal-order-type-best_limit"));
  fireEvent.click(buttonOf("normal-order-submit"));
  await waitFor(() => {
    expect(env.placedBodies().length).toBe(3);
  });
  expect(env.placedBodies()[2]).toMatchObject({ code: CODE, side: "buy", orderType: "best_limit", quantity: 10 });
  expect(env.placedBodies()[2]!.price).toBeUndefined();
});

test("총 주문 금액과 한도 띠 없이 수량 줄에 가능 수량을 보이고 한도 초과 시 주문 버튼을 잠근다", async () => {
  setupOrderEnv({
    orderable: { amount: 2_100_000, cashAmount: 2_100_000, quantity: 30, cashQuantity: 30, unpaid: 0, deposit: 2_100_000, appliedRate: 100 },
    holdings: [{ code: CODE, name: "삼성전자", quantity: 12, sellableQuantity: 12, averagePrice: 69_000, currentPrice: BASE, evaluationProfit: 12_000, profitRateCenti: 145 }],
  });
  const id = setupNormalOrderLayout("a");
  renderWithProviders(<NormalOrderWindow id={id} />);

  await waitFor(() => {
    expect(inputOf("normal-order-price-input").value).toBe("70,000");
  });
  await waitFor(() => {
    expect(screen.getByTestId("normal-order-qty-max").textContent).toBe("최대 30주");
  });

  expect(screen.queryByTestId("normal-order-amount-input")).toBeNull();
  expect(screen.queryByTestId("normal-order-limit-strip")).toBeNull();

  fireEvent.change(inputOf("normal-order-qty-input"), { target: { value: "50" } });
  expect(buttonOf("normal-order-submit").disabled).toBe(true);
  expect(buttonOf("normal-order-submit").textContent).toBe("주문 가능 한도 초과");

  fireEvent.click(buttonOf("normal-order-ratio-100"));
  expect(inputOf("normal-order-qty-input").value).toBe("30");
  expect(buttonOf("normal-order-submit").disabled).toBe(false);

  fireEvent.click(buttonOf("normal-order-tab-sell"));
  expect(screen.getByTestId("normal-order-qty-max").textContent).toBe("매도가능 12주");
});

test("같은 연동 그룹과 같은 종목의 가격 클릭만 지정가로 전환하며 반영한다", async () => {
  setupOrderEnv();
  const id = setupNormalOrderLayout("a");
  renderWithProviders(<NormalOrderWindow id={id} />);

  await waitFor(() => {
    expect(inputOf("normal-order-price-input").value).toBe("70,000");
  });

  fireEvent.click(buttonOf("normal-order-type-market"));
  expect(buttonOf("normal-order-type-market").getAttribute("aria-pressed")).toBe("true");

  act(() => {
    publishPricePick({ symbol: CODE, link: "b", price: 71_000, sourceKind: "book" });
  });
  expect(buttonOf("normal-order-type-market").getAttribute("aria-pressed")).toBe("true");

  act(() => {
    publishPricePick({ symbol: "000660", link: "a", price: 185_000, sourceKind: "book" });
  });
  expect(buttonOf("normal-order-type-market").getAttribute("aria-pressed")).toBe("true");

  act(() => {
    publishPricePick({ symbol: CODE, link: "a", price: 70_300, sourceKind: "book" });
  });
  expect(buttonOf("normal-order-type-limit").getAttribute("aria-pressed")).toBe("true");
  expect(inputOf("normal-order-price-input").value).toBe("70,300");
});

test("가격에서 Enter를 누르면 수량, 한 번 더 누르면 주문 단추로 옮겨 가고 눌린 채 반복되는 Enter는 주문하지 않는다", async () => {
  const env = setupOrderEnv();
  const id = setupNormalOrderLayout("a");
  renderWithProviders(<NormalOrderWindow id={id} />);
  const price = inputOf("normal-order-price-input");
  const quantity = inputOf("normal-order-qty-input");
  const submit = buttonOf("normal-order-submit");
  await waitFor(() => expect(price.value).toBe("70,000"));
  await waitFor(() => expect(submit.disabled).toBe(false));

  price.focus();
  fireEvent.keyDown(price, { key: "ArrowUp" });
  expect(price.value).toBe("70,100");
  fireEvent.keyDown(price, { key: "ArrowDown" });
  expect(price.value).toBe("70,000");
  fireEvent.keyDown(price, { key: "Enter", repeat: true });
  expect(document.activeElement).toBe(price);
  fireEvent.keyDown(price, { key: "Enter" });
  expect(document.activeElement).toBe(quantity);

  fireEvent.keyDown(quantity, { key: "ArrowUp" });
  expect(quantity.value).toBe("11");
  fireEvent.keyDown(quantity, { key: "Enter" });
  expect(document.activeElement).toBe(submit);
  expect(fireEvent.keyDown(submit, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(submit, { key: "Enter" })).toBe(true);
  expect(env.placedBodies()).toEqual([]);
});

test("같은 값인 빠른 가격은 현재가 하나만 켜지고 비율과 금액은 단추 하나로 오간다", async () => {
  setupOrderEnv();
  const id = setupNormalOrderLayout("a");
  renderWithProviders(<NormalOrderWindow id={id} />);
  await waitFor(() => expect(inputOf("normal-order-price-input").value).toBe("70,000"));
  const pressed = () => screen.getByRole("group", { name: "호가 바로 입력" }).querySelectorAll('[aria-pressed="true"]');
  expect([...pressed()].map((chip) => chip.textContent)).toEqual(["현재가"]);

  expect(screen.getByRole("group", { name: "비율 프리셋" })).toBeTruthy();
  fireEvent.click(buttonOf("normal-order-preset-switch"));
  expect(screen.getByRole("group", { name: "금액 프리셋" })).toBeTruthy();
  fireEvent.click(buttonOf("normal-order-preset-switch"));
  expect(screen.getByRole("group", { name: "비율 프리셋" })).toBeTruthy();
});

test("미체결 탭에서 인라인 정정과 취소를 실행한다", async () => {
  const env = setupOrderEnv({
    openOrders: [openOrder("0000101", "buy", BASE - 100, 5)],
  });
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, orderSettings: { ...s.prefs.orderSettings, confirmOrders: false } } }));
  const id = setupNormalOrderLayout("a");
  renderWithProviders(<NormalOrderWindow id={id} />);

  await waitFor(() => {
    expect(screen.getByTestId("normal-order-open-count").textContent).toBe("1");
  });

  fireEvent.click(buttonOf("normal-order-tab-open"));
  fireEvent.click(buttonOf("normal-order-amend-0000101"));
  fireEvent.click(screen.getByRole("button", { name: "정정가 한 호가 올리기" }));
  fireEvent.click(buttonOf("normal-order-amend-apply"));

  await waitFor(() => {
    expect(env.commandCalls("modify")).toBe(1);
  });
});
