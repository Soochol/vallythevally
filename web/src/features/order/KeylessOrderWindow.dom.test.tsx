// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { windowId } from "../../layout/kinds";
import * as ordersStart from "../../orders/start";
import { marketSocket } from "../../stores/realtime";
import { useRealtimeStopsStore } from "../../stores/realtimeStops";
import { useUiStore } from "../../stores/ui";
import { connectEngineAccount, disconnectEngine, installDirectMeta } from "../../test/directKeys";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { OrderWindow } from "./OrderWindow";
import { BASE, setupOrderEnv } from "./orderTestHarness";

afterEach(() => {
  marketSocket.stop();
  vi.useRealTimers();
});

resetDomAfterEach();

const orderCell = (side: "buy" | "sell") => document.querySelector(`[data-order-cell][data-side="${side}"][data-price="${BASE}"]`)!;
const orderWindow = () => screen.getByTestId("order-window");

test("키가 없으면 호가를 보이고 주문은 보내지 않으며 키를 연결하면 새로고침 없이 주문할 수 있다", async () => {
  const env = setupOrderEnv();
  useServerModeStore.setState({ kind: "public" });
  const cleanupDirect = installDirectMeta();
  try {
    const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
    expect((await screen.findByTestId("price-ladder")).textContent).toContain("70,000");
    expect(screen.getByTestId("key-gate").hasAttribute("data-nudged")).toBe(false);
    for (const hidden of ["order-account", "order-quantity-row", "order-total-sell", "order-total-buy"]) expect(screen.queryByTestId(hidden)).toBeNull();
    expect(useRealtimeStopsStore.getState().blockedBooks.size).toBe(0);

    for (const side of ["buy", "sell"] as const) {
      fireEvent.click(orderCell(side));
      fireEvent.dblClick(orderCell(side));
    }
    expect(screen.getByTestId("key-gate").hasAttribute("data-nudged")).toBe(true);
    expect(env.placedBodies()).toHaveLength(0);

    connectEngineAccount();
    expect(screen.queryByTestId("key-gate")).toBeNull();
    await screen.findByTestId("price-ladder");
    expect(screen.getByTestId("order-account")).toBeTruthy();
    expect(screen.getByTestId("order-quantity-row")).toBeTruthy();
    await waitFor(() => expect(orderWindow().hasAttribute("data-writable")).toBe(true));
    fireEvent.dblClick(orderCell("buy"));
    await waitFor(() => expect(env.placedBodies()).toHaveLength(1));

    disconnectEngine();
    expect(screen.getByTestId("key-gate")).toBeTruthy();
    expect(orderWindow().hasAttribute("data-writable")).toBe(false);
    act(() => client.clear());
  } finally {
    cleanupDirect();
    useServerModeStore.setState({ kind: "local" });
  }
});

test("키가 없어도 호가 가격을 우클릭해 알림을 걸 수 있고 주문 칸은 나오지 않는다", async () => {
  setupOrderEnv();
  useServerModeStore.setState({ kind: "public" });
  const cleanupDirect = installDirectMeta();
  try {
    const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
    const ladder = await screen.findByTestId("price-ladder");
    fireEvent.contextMenu(ladder.querySelector(`.mw-lr[data-price="${BASE}"] .mw-px`)!);
    const menu = screen.getByRole("dialog", { name: "호가 가격 메뉴" });
    expect(menu.textContent).toContain("알림 걸기");
    expect(menu.querySelector(".cpo-side")).toBeNull();
    act(() => client.clear());
  } finally {
    cleanupDirect();
    useServerModeStore.setState({ kind: "local" });
  }
});

test("키가 연결되기 전에 창이 떠 있어도 저장한 주문 계좌를 지우지 않는다", async () => {
  setupOrderEnv();
  useServerModeStore.setState({ kind: "public" });
  const cleanupDirect = installDirectMeta();
  const saved = "kiwoom:87654321";
  useUiStore.setState((state) => ({ prefs: { ...state.prefs, orderSettings: { ...state.prefs.orderSettings, account: saved } } }));
  try {
    const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
    await screen.findByTestId("price-ladder");
    expect(screen.getByTestId("key-gate")).toBeTruthy();
    expect(useUiStore.getState().prefs.orderSettings.account).toBe(saved);
    act(() => client.clear());
  } finally {
    cleanupDirect();
    useServerModeStore.setState({ kind: "local" });
  }
});

test("직결 주문이 꺼진 페이지에서도 키가 없으면 연결 안 됨 대신 호가를 보인다", async () => {
  setupOrderEnv();
  vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue(null);
  useServerModeStore.setState({ kind: "public" });
  try {
    const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
    expect((await screen.findByTestId("price-ladder")).textContent).toContain("70,000");
    expect(screen.getByTestId("key-gate")).toBeTruthy();
    expect(screen.queryByText("연결 안 됨")).toBeNull();
    act(() => client.clear());
  } finally {
    useServerModeStore.setState({ kind: "local" });
  }
});

test("주문을 켜지 않은 로컬 서버에서는 호가를 보이고 키 연결 단추 없이 주문할 수 없다고 알린다", async () => {
  const env = setupOrderEnv();
  vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue(null);
  const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  expect((await screen.findByTestId("price-ladder")).textContent).toContain("70,000");
  const notice = screen.getByTestId("orders-off");
  expect(notice.textContent).toBe("이 서버에서는 주문할 수 없습니다");
  expect(notice.querySelector("button")).toBeNull();
  expect(screen.queryByTestId("key-gate")).toBeNull();

  fireEvent.click(orderCell("buy"));
  fireEvent.dblClick(orderCell("buy"));
  expect(notice.hasAttribute("data-nudged")).toBe(true);
  expect(env.placedBodies()).toHaveLength(0);
  act(() => client.clear());
});
