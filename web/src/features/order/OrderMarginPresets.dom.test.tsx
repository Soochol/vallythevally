// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { marketSocket } from "../../stores/realtime";
import { windowId } from "../../layout/kinds";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { OrderWindow } from "./OrderWindow";
import { BASE, CODE, openOrder, setupOrderEnv } from "./orderTestHarness";

afterEach(() => {
  marketSocket.stop();
});

resetDomAfterEach();

test("매수 가능 칸과 자금 팝오버에서 미수 허용 확인·취소·전환 실패 복구·증거금률 100% 제한·미수금 경고를 검증한다", async () => {
  const env = setupOrderEnv({ orderable: { cashAmount: 500_000_000, marginAmount: 1_500_000_000, unpaid: 1_000_000 } });
  const { client, unmount } = renderWithProviders(<OrderWindow id={windowId("order")} />);

  const buyable = await screen.findByTestId("summary-buyable");
  await waitFor(() => expect(buyable.getAttribute("data-policy")).toBe("cash_only"));
  expect(buyable.getAttribute("aria-label")).toBe("매수 가능 · 현금");
  expect(buyable.textContent).toContain("현금");
  expect(buyable.textContent).toContain("500,000,000원");
  expect(buyable.getAttribute("data-unpaid")).toBe("1000000");
  expect(screen.getByTestId("margin-policy").textContent).toBe("현금");

  fireEvent.click(buyable);
  const panel = await screen.findByTestId("funds-panel");
  expect(screen.getByTestId("funds-deposit-today").textContent).toContain("520,000,000원");
  expect(env.fundsCalls()).toBe(1);
  expect(panel.textContent).toContain("적용 100%");
  expect(screen.getByTestId("funds-unpaid")).toBeTruthy();

  fireEvent.click(within(panel).getByRole("button", { name: "미수 허용" }));
  expect(screen.getByTestId("margin-confirm").textContent).toContain("반대매매");
  expect(env.policyWrites()).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "그대로 두기" }));
  expect(screen.queryByTestId("margin-confirm")).toBeNull();
  expect(env.policyWrites()).toHaveLength(0);

  env.policyFailMessage = "정책 저장 거절";
  fireEvent.click(within(panel).getByRole("button", { name: "미수 허용" }));
  fireEvent.click(screen.getByRole("button", { name: "허용으로 바꾸기" }));
  expect((await within(panel).findByRole("alert")).textContent).toContain("정책 저장 거절");
  expect(screen.getByTestId("margin-toggle").getAttribute("data-policy")).toBe("cash_only");

  env.policyFailMessage = null;
  fireEvent.click(within(panel).getByRole("button", { name: "미수 허용" }));
  fireEvent.click(screen.getByRole("button", { name: "허용으로 바꾸기" }));
  await waitFor(() => expect(buyable.getAttribute("data-policy")).toBe("allow_margin"));
  expect(buyable.textContent).toContain("1,500,000,000원");
  expect(screen.getByTestId("margin-policy").textContent).toBe("미수 허용");

  client.clear();
  unmount();

  setupOrderEnv({ orderable: { accountRate: 100, appliedRate: 100, marginAmount: null, marginQuantity: null } });
  const restricted = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const restrictedBuyable = await screen.findByTestId("summary-buyable");
  await waitFor(() => expect(restrictedBuyable.getAttribute("data-policy")).toBe("cash_only"));
  fireEvent.click(restrictedBuyable);
  const toggleBtn = (await screen.findByTestId("funds-margin")) as HTMLButtonElement;
  expect(toggleBtn.disabled).toBe(true);
  restricted.client.clear();
  restricted.unmount();

  const failedEnv = setupOrderEnv();
  failedEnv.buyableFailMessage = "조회 실패";
  const failedBuyable = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const errBuyable = await failedBuyable.findByTestId("summary-buyable");
  await waitFor(() => expect(errBuyable.textContent).toContain("-"));
  failedBuyable.client.clear();
});

test("자금 창은 열 때만 예상 예수금을 읽고 계좌 사건에 다시 읽으며 실패해도 매수 한도를 남기고 다시 시도한다", async () => {
  const env = setupOrderEnv();
  env.fundsFailMessage = "조회 실패";
  const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const buyable = await screen.findByTestId("summary-buyable");
  await waitFor(() => expect(buyable.getAttribute("data-policy")).toBe("cash_only"));
  expect(env.fundsCalls()).toBe(0);

  fireEvent.click(buyable);
  const failure = await screen.findByTestId("funds-failure", undefined, { timeout: 10_000 });
  expect(failure.textContent).toContain("예상 예수금을 불러오지 못했습니다");
  expect(screen.getByTestId("funds-deposit-today").textContent).toContain("520,000,000원");
  expect(screen.getByTestId("funds-deposit-settled").textContent).toBe("D+2 예상-");
  expect(screen.getByTestId("funds-panel").textContent).toContain("500,000,000원");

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

  fireEvent.dblClick(cellAtBase);
  await waitFor(() => expect(env.placedBodies()).toHaveLength(2));
  expect(env.placedBodies()[1]).toMatchObject({ side: "buy", price: BASE, quantity: 15 });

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
