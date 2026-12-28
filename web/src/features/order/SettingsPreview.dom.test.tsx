// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { DEFAULT_ORDER_SETTINGS } from "../../layout/windows/orderSettings";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useLadderLook, useTradeHighlightThreshold, useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { BookSettingsPopover } from "../book/BookSettingsPopover";
import { TradesSettingsPopover } from "../trades/TradesSettingsPopover";
import { OrderSettingsPopover } from "./OrderSettingsPopover";

beforeEach(() => {
  installDomShims();
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
});

resetDomAfterEach();

function OrderHost() {
  const [settings, setSettings] = useState(DEFAULT_ORDER_SETTINGS);
  return <OrderSettingsPopover settings={settings} venue="krx" routes={["combined", "krx", "nxt"]} mock={false} nxtNotTraded={false} onChange={setSettings} />;
}

function BookHost() {
  const settings = useUiStore((s) => s.prefs.orderSettings);
  const { divider } = useLadderLook();
  return (
    <>
      <output>{String(divider)}</output>
      <BookSettingsPopover settings={settings} onChange={useUiStore.getState().setOrderSettings} />
    </>
  );
}

function TradesHost() {
  return (
    <>
      <output>{String(useTradeHighlightThreshold())}</output>
      <TradesSettingsPopover />
    </>
  );
}

const shown = () => screen.getByRole("status").textContent;

test("호가주문 설정은 경로, 금액, 간격, 호가, 강조, 주문, 소리 순서로 한 줄씩 놓는다", () => {
  render(<OrderHost />);
  fireEvent.click(screen.getByTestId("order-settings-button"));
  const labels = [...screen.getByTestId("order-settings").querySelectorAll(".drop-row-label")].map((label) => label.textContent);
  expect(labels).toEqual(["경로", "금액(만)", "간격", "호가", "강조", "주문", "소리"]);
});

test("10호가 설정에는 평단가 점이 없다", () => {
  render(<BookHost />);
  fireEvent.click(screen.getByTestId("book-settings-button"));
  expect(within(screen.getByTestId("book-settings")).queryByRole("switch", { name: "평단가 점" })).toBeNull();
});

test("켜고 끄는 항목을 마우스로 가리키면 창만 먼저 바뀌고, 떼면 돌아오며, 누르면 저장한다", () => {
  render(<BookHost />);
  fireEvent.click(screen.getByTestId("book-settings-button"));
  const before = useUiStore.getState().prefs.orderSettings.divider;
  const toggle = within(screen.getByTestId("book-settings")).getByRole("switch", { name: "구분선" });
  fireEvent.pointerEnter(toggle, { pointerType: "mouse" });
  expect(shown()).toBe(String(!before));
  expect(toggle.getAttribute("aria-checked")).toBe(String(before));
  expect(useUiStore.getState().prefs.orderSettings.divider).toBe(before);
  fireEvent.pointerLeave(toggle, { pointerType: "mouse" });
  expect(shown()).toBe(String(before));
  fireEvent.click(toggle);
  expect(useUiStore.getState().prefs.orderSettings.divider).toBe(!before);
  expect(shown()).toBe(String(!before));
});

test("손가락으로 닿은 것은 미리 보이지 않는다", () => {
  render(<BookHost />);
  fireEvent.click(screen.getByTestId("book-settings-button"));
  const before = shown();
  fireEvent.pointerEnter(within(screen.getByTestId("book-settings")).getByRole("switch", { name: "구분선" }), { pointerType: "touch" });
  expect(shown()).toBe(before);
});

test("강조 금액을 가리킨 채 판을 닫으면 저장한 값으로 돌아온다", () => {
  render(<TradesHost />);
  const before = shown();
  fireEvent.click(screen.getByTestId("trades-settings-button"));
  fireEvent.pointerEnter(within(screen.getByTestId("trade-highlight-field")).getByRole("button", { name: "1천만" }), { pointerType: "mouse" });
  expect(shown()).toBe("10000000");
  fireEvent.click(screen.getByTestId("trades-settings-button"));
  expect(screen.queryByTestId("trades-settings")).toBeNull();
  expect(shown()).toBe(before);
});

test("직접 금액은 Enter로 정하고, 잘못 적으면 안내하며, 정한 값이 칸 이름이 된다", () => {
  render(<TradesHost />);
  fireEvent.click(screen.getByTestId("trades-settings-button"));
  const field = within(screen.getByTestId("trade-min-field"));
  fireEvent.click(field.getByRole("button", { name: "직접" }));
  const input = field.getByRole("textbox", { name: "최소 금액 직접 입력" });
  fireEvent.change(input, { target: { value: "50만" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(field.getByRole("alert").textContent).toContain("1천만 원 이상");
  expect(useUiStore.getState().prefs.tradesMinWon).toBe(0);
  fireEvent.change(input, { target: { value: "5천만" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(useUiStore.getState().prefs.tradesMinWon).toBe(50_000_000);
  expect(field.getByRole("button", { name: "직접 5천만" }).getAttribute("aria-pressed")).toBe("true");
});
