// @vitest-environment happy-dom
import { screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { BookWindow } from "../book/BookWindow";
import { OrderWindow } from "../order/OrderWindow";
import { setupOrderEnv } from "../order/orderTestHarness";

afterEach(() => marketSocket.stop());
resetDomAfterEach();

const WINDOWS = [
  { name: "10호가", element: <BookWindow id={windowId("book")} />, prefix: "market-symbol" },
  { name: "호가주문", element: <OrderWindow id={windowId("order")} />, prefix: "order-symbol" },
] as const;

for (const { name, element, prefix } of WINDOWS) {
  test(`${name} 창은 종목 증거금률을 이름 옆 뱃지로 보인다`, async () => {
    setupOrderEnv({ marginRate: 100 });
    renderWithProviders(element);
    const badge = await screen.findByTestId(`${prefix}-margin`);
    expect(badge.textContent).toBe("증 100%");
    expect(badge.title).toBe("종목 증거금률 100%");
  });

  test(`${name} 창은 NXT 뱃지 다음에 증거금률 뱃지를 두고 종목명 툴팁에 둘을 풀어 쓴다`, async () => {
    setupOrderEnv({ marginRate: 30 });
    renderWithProviders(element);
    const badge = await screen.findByTestId(`${prefix}-margin`);
    const nxt = screen.getByTestId(`${prefix}-nxt`);
    expect(nxt.textContent).toBe("NXT");
    expect(nxt.nextElementSibling).toBe(badge);
    expect(screen.getByTestId(`${prefix}-name`).title).toBe("NXT 지원\n증거금률 30%");
  });

  test(`${name} 창은 NXT 미지원 종목에 KRX만 뱃지를 둔다`, async () => {
    setupOrderEnv({ marginRate: 30, nxtEnabled: false });
    renderWithProviders(element);
    const nxt = await screen.findByTestId(`${prefix}-nxt`);
    expect(nxt.textContent).toBe("KRX만");
    expect(screen.getByTestId(`${prefix}-name`).title).toBe("NXT 미지원\n증거금률 30%");
  });

  test(`${name} 창은 증거금률을 모르면 뱃지를 두지 않는다`, async () => {
    setupOrderEnv();
    renderWithProviders(element);
    await screen.findByTestId(`${prefix}-nxt`);
    expect(screen.queryByTestId(`${prefix}-margin`)).toBeNull();
  });
}
