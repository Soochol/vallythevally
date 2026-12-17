// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { IndicatorPopover } from "./IndicatorPopover";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
}));

beforeEach(installDomShims);
resetDomAfterEach();

test("지표 설정 시트는 공용 틀의 지표 이름 머리와 닫기와 아래 줄의 처음 값으로 단추를 쓴다", () => {
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  const cellId = chartWindows(DEFAULT_LAYOUT)[0]!.id;
  const id = useLayoutStore.getState().addIndicator(cellId, { kind: "rsi", period: 14, signal: null }, { colors: ["ind-2"], width: 1 })!;
  const anchor = document.body.appendChild(document.createElement("button"));
  let closed = 0;
  render(<IndicatorPopover cellId={cellId} indicatorId={id} anchor={anchor} field={null} onSelect={() => {}} onClose={() => { closed += 1; }} />);

  const dialog = screen.getByRole("dialog", { name: /설정$/ });
  const frame = dialog.querySelector(":scope > .pop-frame")!;
  expect(frame.querySelector(":scope > .pop-frame-head > .pop-frame-title")?.textContent).toBe("RSI");
  expect(frame.querySelector(".pop-frame-head .pop-frame-aside")?.querySelectorAll("button").length).toBeGreaterThan(0);
  expect(frame.querySelector(":scope > .pop-frame-foot")?.textContent).toContain("Ctrl+Z로 되돌리기");
  expect(frame.querySelector(".pop-frame-foot .ip-reset")).toBe(screen.getByRole("button", { name: "처음 값으로" }));
  expect(dialog.querySelector(".ip-head")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "설정 닫기" }));
  expect(closed).toBe(1);
});
