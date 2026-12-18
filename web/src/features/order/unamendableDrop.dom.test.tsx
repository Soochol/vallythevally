// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { windowId } from "../../layout/kinds";
import { BROKERS } from "../../lib/brokers";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { UNSUPPORTED_TEXT } from "./statusText";
import * as orderApi from "./orderApi";
import { BASE, CODE, setupOrderEnv } from "./orderTestHarness";
import { OrderWindow } from "./OrderWindow";

afterEach(() => {
  vi.restoreAllMocks();
  marketSocket.stop();
});

resetDomAfterEach();

function rect(left: number, top: number, right: number, bottom: number): DOMRect {
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

test("정정 불가 계좌에서 칩을 같은 쪽 다른 가격 칸에 놓으면 상태바에 UNSUPPORTED_TEXT가 표시된다", async () => {
  const env = setupOrderEnv({
    openOrders: [
      {
        orderNo: "ORD-1",
        code: CODE,
        name: "삼성전자",
        side: "buy",
        quantity: 5,
        price: BASE,
        openQuantity: 5,
        status: "접수",
        orderedAt: "100000",
        originalOrderNo: null,
        venue: "krx",
        credit: false,
      },
    ],
  });
  vi.spyOn(orderApi, "accountCapabilities").mockReturnValue({ ...BROKERS.kiwoom.trading, amend: "none" });

  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const ladder = await screen.findByTestId("order-ladder");
  const chip = await screen.findByTestId("order-chip");

  ladder.getBoundingClientRect = () => rect(0, 0, 360, 480);
  const fromCell = ladder.querySelector<HTMLElement>(`.od-cell[data-side="buy"][data-price="${BASE}"]`)!;
  const toCell = ladder.querySelector<HTMLElement>(`.od-cell[data-side="buy"][data-price="${BASE - 100}"]`)!;
  fromCell.getBoundingClientRect = () => rect(300, 240, 350, 264);
  toCell.getBoundingClientRect = () => rect(300, 264, 350, 288);

  act(() => {
    fireEvent.pointerDown(chip, { button: 0, clientX: 325, clientY: 252, pointerId: 1 });
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 325, clientY: 276, pointerId: 1 }));
  });
  expect(ladder.getAttribute("data-drag-verdict")).toBe("blocked");
  expect(toCell.hasAttribute("data-target")).toBe(false);

  act(() => {
    window.dispatchEvent(new PointerEvent("pointerup", { clientX: 325, clientY: 276, pointerId: 1 }));
  });

  await waitFor(() => expect(screen.getByTestId("order-status-slot").textContent).toContain(UNSUPPORTED_TEXT));
  expect(env.commandCalls("modify")).toBe(0);
  expect(env.commandCalls("cancel")).toBe(0);

  view.client.clear();
  view.unmount();
});
