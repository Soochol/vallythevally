// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { resetDomAfterEach } from "../../test/domSetup";
import { MaLinesEditor } from "./MaLinesEditor";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
}));

const firstCellId = () => chartWindows(DEFAULT_LAYOUT)[0]!.id;
const maLinesOf = () =>
  chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators.filter((i) => i.spec.kind === "ma");

beforeEach(() => {
  const layout = structuredClone(DEFAULT_LAYOUT);
  const cell = chartWindows(layout)[0]!;
  cell.chartSettings.indicators = [];
  cell.chartSettings.panels = [];
  useLayoutStore.getState().load(layout);
});

resetDomAfterEach();

test("선 하나의 기간을 바꾸면 그 선의 period만 바뀌고, 기간 칩과 선 추가가 동작한다", async () => {
  const cellId = firstCellId();
  const id5 = useLayoutStore.getState().addIndicator(cellId, { kind: "ma", method: "sma", period: 5 }, { colors: ["ind-1"], width: 1 }, "price")!;
  const id20 = useLayoutStore.getState().addIndicator(cellId, { kind: "ma", method: "sma", period: 20 }, { colors: ["ind-2"], width: 1 }, "price")!;

  render(<MaLinesEditor cellId={cellId} />);

  const row5 = document.querySelector<HTMLElement>(`[data-ma-line="${id5}"]`)!;
  const input5 = within(row5).getByLabelText("기간");
  fireEvent.change(input5, { target: { value: "12" } });

  await waitFor(() => {
    expect(maLinesOf().find((i) => i.id === id5)?.spec).toEqual({ kind: "ma", method: "sma", period: 12 });
    expect(maLinesOf().find((i) => i.id === id20)?.spec).toEqual({ kind: "ma", method: "sma", period: 20 });
  });

  const chips = screen.getByRole("group", { name: "이동평균 기간" });
  fireEvent.click(within(chips).getByRole("button", { name: "이동평균 60" }));
  await waitFor(() => {
    expect(maLinesOf().some((i) => i.spec.kind === "ma" && i.spec.period === 60)).toBe(true);
  });

  fireEvent.click(within(chips).getByRole("button", { name: "이동평균 60" }));
  await waitFor(() => {
    expect(maLinesOf().some((i) => i.spec.kind === "ma" && i.spec.period === 60)).toBe(false);
  });

  const usedColors = new Set(maLinesOf().map((i) => i.style.colors[0]));
  fireEvent.click(screen.getByRole("button", { name: "＋ 선 추가" }));
  await waitFor(() => {
    expect(maLinesOf()).toHaveLength(3);
  });
  const added = maLinesOf().at(-1)!;
  expect(usedColors.has(added.style.colors[0])).toBe(false);
});
