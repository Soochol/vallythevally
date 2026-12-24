// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { DEFAULT_ORDER_SETTINGS } from "../../layout/windows/orderSettings";
import { DEFAULT_TAPE_MATRIX_SHOW } from "../../layout/windows/tapeMatrixConfig";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { BookSettingsPopover } from "../book/BookSettingsPopover";
import { TapePreview } from "../tape-matrix/TapePreview";
import { TradesSettingsPopover } from "../trades/TradesSettingsPopover";
import { LadderPreview } from "./LadderPreview";
import { OrderSettingsPopover } from "./OrderSettingsPopover";

beforeEach(() => {
  installDomShims();
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
});

resetDomAfterEach();

function OrderHost() {
  const [settings, setSettings] = useState({ ...DEFAULT_ORDER_SETTINGS, divider: true, averageDot: true, skipSpreadGap: false });
  return <OrderSettingsPopover settings={settings} venue="krx" routes={["combined", "krx", "nxt"]} mock={false} nxtNotTraded={false} onChange={setSettings} />;
}

function BookHost() {
  const [settings, setSettings] = useState({ ...DEFAULT_ORDER_SETTINGS, divider: true, skipSpreadGap: false });
  return <BookSettingsPopover settings={settings} onChange={setSettings} />;
}

test("호가주문 설정은 주문 경로, 금액 프리셋, 호가, 큰 체결 강조, 주문창, 소리 순서다", () => {
  render(<OrderHost />);
  fireEvent.click(screen.getByTestId("order-settings-button"));
  const labels = [...screen.getByTestId("order-settings").querySelectorAll(".pop-group-label")].map((label) => label.textContent);
  expect(labels).toEqual(["주문 경로", "금액 프리셋 (만원)", "호가", "큰 체결 강조", "주문창", "소리"]);
});

test("호가주문 설정의 구분선·평단가 점·빈 가격·큰 체결 단추를 누르면 미리보기가 바뀐다", () => {
  render(<OrderHost />);
  fireEvent.click(screen.getByTestId("order-settings-button"));
  const pop = within(screen.getByTestId("order-settings"));
  const preview = pop.getByTestId("ladder-preview");
  const press = (name: string) => fireEvent.click(pop.getByRole("switch", { name }));
  expect(preview.hasAttribute("data-divider")).toBe(true);
  press("구분선");
  expect(preview.hasAttribute("data-divider")).toBe(false);
  expect(preview.querySelector(".lad-prev-dot")).not.toBeNull();
  press("평단가 점");
  expect(preview.querySelector(".lad-prev-dot")).toBeNull();
  expect(preview.children).toHaveLength(5);
  press("호가 사이 빈 가격 건너뛰기");
  expect(preview.children).toHaveLength(4);
  expect(preview.querySelectorAll("[data-hl]")).toHaveLength(1);
  press("큰 체결 강조");
  expect(preview.querySelectorAll("[data-hl]")).toHaveLength(0);
});

test("10호가 설정에는 평단가 점이 없고 구분선 단추가 미리보기를 바꾼다", () => {
  render(<BookHost />);
  fireEvent.click(screen.getByTestId("book-settings-button"));
  const pop = within(screen.getByTestId("book-settings"));
  expect(pop.queryByRole("switch", { name: "평단가 점" })).toBeNull();
  fireEvent.click(pop.getByRole("switch", { name: "구분선" }));
  expect(pop.getByTestId("ladder-preview").hasAttribute("data-divider")).toBe(false);
});

test("호가 미리보기는 등락률을 끄면 등락률을 보이지 않는다", () => {
  const flags = { divider: false, skipSpreadGap: false, averageDot: false, highlight: false };
  const { rerender } = render(<LadderPreview {...flags} rate />);
  expect(screen.getByTestId("ladder-preview").textContent).toContain("%");
  rerender(<LadderPreview {...flags} rate={false} />);
  expect(screen.getByTestId("ladder-preview").textContent).not.toContain("%");
});

test("호가 미니 그리드 미리보기는 켠 항목만 보인다", () => {
  const all = { ...DEFAULT_TAPE_MATRIX_SHOW, rate: true, bars: true, totals: true, vi: true, skip: false, divider: true };
  const { rerender } = render(<TapePreview show={all} />);
  const preview = screen.getByTestId("tape-preview");
  const shown = () => ({
    rate: preview.textContent!.includes("%"),
    bars: preview.querySelector(".tm-prev-bar") !== null,
    totals: preview.querySelector(".tm-prev-total") !== null,
    vi: preview.textContent!.includes("VI"),
    rows: preview.querySelectorAll(".tm-prev-r").length,
  });
  expect(shown()).toEqual({ rate: true, bars: true, totals: true, vi: true, rows: 4 });
  rerender(<TapePreview show={{ rate: false, bars: false, totals: false, vi: false, skip: true, divider: true }} />);
  expect(shown()).toEqual({ rate: false, bars: false, totals: false, vi: false, rows: 3 });
});

test("체결 설정은 미리보기가 맨 위이고 최소 금액과 강조 기준에 따라 거른 줄과 강조한 줄이 바뀐다", () => {
  render(<TradesSettingsPopover />);
  fireEvent.click(screen.getByTestId("trades-settings-button"));
  const pop = screen.getByTestId("trades-settings");
  const preview = pop.querySelector(".ts-prev")!;
  expect(pop.querySelector(".pop-frame-body")!.firstElementChild).toBe(preview);
  const counts = () => ({ filtered: preview.querySelectorAll(".is-off").length, highlighted: preview.querySelectorAll("[data-hl]").length });
  expect(counts()).toEqual({ filtered: 0, highlighted: 2 });
  fireEvent.click(within(within(pop).getByTestId("trade-min-field")).getByRole("button", { name: "1천만" }));
  expect(counts()).toEqual({ filtered: 1, highlighted: 2 });
  fireEvent.click(within(within(pop).getByTestId("trade-highlight-field")).getByRole("button", { name: "1억" }));
  expect(counts()).toEqual({ filtered: 1, highlighted: 1 });
});
