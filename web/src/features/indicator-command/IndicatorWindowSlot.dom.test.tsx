// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { resetDomAfterEach } from "../../test/domSetup";
import { IndicatorWindowSlot } from "./IndicatorWindowSlot";

vi.mock("./IndicatorWindow", () => ({
  IndicatorWindow: () => {
    useSelectionStore((s) => s.indicatorWindow);
    const [text, setText] = useState("");
    return <input aria-label="찾기" value={text} onChange={(event) => setText(event.target.value)} />;
  },
}));

resetDomAfterEach();

test("창 코드를 받으면서 열린 창은 다시 그려도 같은 창으로 남는다", async () => {
  const cellId = chartWindows(DEFAULT_LAYOUT)[0]!.id;
  useSelectionStore.getState().openIndicatorWindow(cellId);
  const { rerender } = render(<IndicatorWindowSlot cellId={cellId} />);
  const opened = await screen.findByRole("textbox", { name: "찾기" });
  act(() => rerender(<IndicatorWindowSlot cellId={cellId} />));
  expect(screen.getByRole("textbox", { name: "찾기" })).toBe(opened);
});
