// @vitest-environment happy-dom
import { screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { OrderLockBand } from "./OrderLockBand";
import { chooseAccount, ORDER_LOCK_TEXT, webOrderLocked } from "./orderAccount";
import { orderAccessOf } from "./useOrderData";

resetDomAfterEach();

const setDirect = (on: boolean) => {
  document.head.querySelector('meta[name="tikk-direct"]')?.remove();
  if (!on) return;
  const meta = document.createElement("meta");
  meta.name = "tikk-direct";
  meta.content = "on";
  document.head.append(meta);
};

afterEach(() => setDirect(false));

test("직결이 켜지면 앱 전용 증권사만 잠기고, 꺼지면 아무것도 잠기지 않는다", () => {
  setDirect(true);
  expect(webOrderLocked("kis")).toBe(true);
  expect(webOrderLocked("kiwoom")).toBe(false);
  setDirect(false);
  expect(webOrderLocked("kis")).toBe(false);
});

test("잠긴 계좌에는 띠 한 줄이 서고 증권사 이름도 링크도 없다", () => {
  setDirect(true);
  renderWithProviders(<OrderLockBand broker="kis" />);
  const band = screen.getByTestId("order-lock-band");
  expect(band.textContent).toBe(ORDER_LOCK_TEXT);
  expect(band.textContent).not.toMatch(/키움|한투|한국투자/);
  expect(band.querySelector("a, button")).toBeNull();
});

test("직결이 꺼져 있거나 잠기지 않는 계좌에는 띠가 없다", () => {
  renderWithProviders(<OrderLockBand broker="kis" />);
  expect(screen.queryByTestId("order-lock-band")).toBeNull();
  setDirect(true);
  renderWithProviders(<OrderLockBand broker="kiwoom" />);
  renderWithProviders(<OrderLockBand broker={null} />);
  expect(screen.queryByTestId("order-lock-band")).toBeNull();
});

test("잠긴 계좌는 주문 접근이 닫히지만 안내 문구와 설정 단추는 따로 띄우지 않는다", () => {
  const status = { state: "on", accountRef: "kis:12345678-01", accountTail: "01", message: "", accounts: [{ keyId: "kis:12345678-01", broker: "kis", alias: "한투", market: false, state: "on", accountRef: "kis:12345678-01", accountTail: "01" }] } as const;
  const choice = chooseAccount(status as never, null);
  expect(orderAccessOf(choice, null, undefined)).toEqual({ open: true, reason: null });
  setDirect(true);
  expect(orderAccessOf(choice, null, undefined)).toEqual({ open: false, reason: null });
});

test("데스크톱 앱 안에서는 직결이 켜져 있어도 한투 계좌가 잠기지 않고 안내 띠가 없다", () => {
  setDirect(true);
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true, writable: true });
  try {
    expect(webOrderLocked("kis")).toBe(false);
    renderWithProviders(<OrderLockBand broker="kis" />);
    expect(screen.queryByTestId("order-lock-band")).toBeNull();
    const status = { state: "on", accountRef: "kis:12345678-01", accountTail: "01", message: "", accounts: [{ keyId: "kis:12345678-01", broker: "kis", alias: "한투", market: false, state: "on", accountRef: "kis:12345678-01", accountTail: "01" }] } as const;
    const choice = chooseAccount(status as never, null);
    expect(orderAccessOf(choice, null, undefined)).toEqual({ open: true, reason: null });
  } finally {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  }
});
