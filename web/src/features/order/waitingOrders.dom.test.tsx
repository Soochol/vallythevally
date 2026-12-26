// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { windowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { NormalOrderWindow } from "./NormalOrderWindow";
import { OrderWindow } from "./OrderWindow";
import { BASE, CODE, openOrder, setupOrderEnv } from "./orderTestHarness";

afterEach(() => {
  marketSocket.stop();
});

resetDomAfterEach();

const waitingBuy: TradingOpenOrder = { ...openOrder("0000401", "buy", BASE + 700, 5), stopPrice: BASE + 300 };

const setup = () => {
  const env = setupOrderEnv({ openOrders: [waitingBuy] });
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, orderSettings: { ...s.prefs.orderSettings, confirmOrders: false } } }));
  return env;
};

const WAITING_CHIP = "매수 오르면 70,300원 5주 주문";

beforeEach(() => {
  useLayoutStore.setState((s) => ({ ...s, groupSymbols: { a: CODE } }));
});

test("사다리는 발동 전 스톱을 도달 가격 줄에 따로 보이고 누르면 취소 목록을 연다", async () => {
  const env = setup();
  renderWithProviders(<OrderWindow id={windowId("order")} />);
  const chip = await screen.findByRole("button", { name: WAITING_CHIP });
  expect(chip.closest("[data-order-cell]")?.getAttribute("data-price")).toBe("70300");
  expect(screen.queryByTestId("order-chip")).toBeNull();
  expect(screen.getByRole("button", { name: "매수 접수 5주 1건" })).toBeTruthy();

  fireEvent.click(chip, { detail: 1 });
  const menu = await screen.findByRole("menu", { name: "주문 목록" });
  expect(menu.textContent).toContain("오르면 70,300원");
  expect(env.commandCalls("place")).toBe(0);
  fireEvent.click(within(menu).getByRole("menuitem", { name: "이 가격 모두 취소" }));
  await waitFor(() => expect(env.commandCalls("cancel")).toBe(1));
});

test("사다리의 전체 모두 취소와 합계의 매수 모두 취소는 발동 전 스톱도 취소한다", async () => {
  const env = setup();
  renderWithProviders(<OrderWindow id={windowId("order")} />);
  await screen.findByRole("button", { name: WAITING_CHIP });

  fireEvent.contextMenu(screen.getByTestId("order-ladder"));
  const menu = await screen.findByRole("menu", { name: "주문 취소" });
  fireEvent.click(within(menu).getByRole("menuitem", { name: /전체 모두 취소/ }));
  await waitFor(() => expect(env.commandCalls("cancel")).toBe(1));
});

test("합계의 매수 모두 취소는 발동 전 스톱만 있어도 취소한다", async () => {
  const env = setup();
  renderWithProviders(<OrderWindow id={windowId("order")} />);
  await screen.findByRole("button", { name: WAITING_CHIP });

  fireEvent.click(screen.getByRole("button", { name: "매수 접수 5주 1건" }));
  const menu = await screen.findByRole("menu", { name: "매수 접수 주문" });
  fireEvent.click(within(menu).getByRole("menuitem", { name: "매수 모두 취소" }));
  await waitFor(() => expect(env.commandCalls("cancel")).toBe(1));
});

test("일반 주문 창은 발동 전 스톱을 도달 가격으로 보이고 정정 없이 일괄 취소에 넣는다", async () => {
  const env = setup();
  const id = windowId("normal-order-1");
  useLayoutStore.setState((s) => ({ ...s, layout: { ...s.layout, windows: [...s.layout.windows, { id, link: "a", kind: "normal_order" }] } }));
  renderWithProviders(<NormalOrderWindow id={id} />);

  await waitFor(() => expect(screen.getByTestId("normal-order-open-count").textContent).toBe("1"));
  fireEvent.click(screen.getByTestId("normal-order-tab-open"));
  expect(screen.getByTestId("normal-order-window").textContent).toContain("5주 · 오르면 70,300원");
  expect(screen.queryByTestId("normal-order-amend-0000401")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "이 종목 일괄 취소" }));
  await waitFor(() => expect(env.commandCalls("cancel")).toBe(1));
});
