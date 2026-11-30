// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { resetDomAfterEach } from "../../test/domSetup";
import { clearSettingsHistory, watchChartSettings } from "../indicator-command/settingsHistory";
import { IndicatorEditorBody, useIndicatorEditor } from "./IndicatorEditor";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve((spec: { kind: string; period?: number }) => {
    if (spec.kind === "rsi" && (typeof spec.period !== "number" || spec.period < 1)) {
      return { ok: false as const, errors: [{ field: "period", message: "1 이상의 정수여야 합니다." }] };
    }
    return { ok: true as const };
  }),
}));

const firstCellId = () => chartWindows(DEFAULT_LAYOUT)[0]!.id;
const indicatorOf = (id: string) =>
  chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators.find((i) => i.id === id);

let stopWatch: (() => void) | null = null;

beforeEach(() => {
  clearSettingsHistory();
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  let now = 10_000;
  stopWatch = watchChartSettings(() => {
    now += 1000;
    return now;
  });
});

afterEach(() => {
  stopWatch?.();
  stopWatch = null;
  clearSettingsHistory();
});

resetDomAfterEach();

function EditorShell({ cellId, initial, role }: { cellId: WindowId; initial: IndicatorConfig; role: "dialog" | "region" }) {
  const editor = useIndicatorEditor(cellId, initial);
  return (
    <div role={role} aria-label="편집기" tabIndex={-1} onKeyDown={editor.undoKeys}>
      <IndicatorEditorBody cellId={cellId} editor={editor} onClose={() => {}} />
      <button type="button" disabled={!editor.modified} onClick={editor.backToStart}>처음 값으로</button>
    </div>
  );
}

for (const role of ["dialog", "region"] as const) {
  test(`${role} 껍데기에서 값 변경이 바로 반영되고 처음 값으로·오류·Ctrl+Z가 동작한다`, async () => {
    const cellId = firstCellId();
    const id = useLayoutStore.getState().addIndicator(
      cellId,
      { kind: "rsi", period: 14, signal: null },
      { colors: ["ind-2"], width: 1 },
      "panel",
    )!;
    const initial = indicatorOf(id)!;

    render(<EditorShell cellId={cellId} initial={initial} role={role} />);

    const period = screen.getByLabelText("기간") as HTMLInputElement;
    const reset = screen.getByRole("button", { name: "처음 값으로" });
    expect(reset).toHaveProperty("disabled", true);

    fireEvent.change(period, { target: { value: "9" } });
    await waitFor(() => {
      expect(indicatorOf(id)?.spec).toEqual({ kind: "rsi", period: 9, signal: null });
    });
    expect(reset).toHaveProperty("disabled", false);

    fireEvent.change(period, { target: { value: "0" } });
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("1 이상의 정수");
    });
    expect(indicatorOf(id)?.spec).toEqual({ kind: "rsi", period: 9, signal: null });

    fireEvent.change(period, { target: { value: "21" } });
    await waitFor(() => {
      expect(indicatorOf(id)?.spec).toEqual({ kind: "rsi", period: 21, signal: null });
    });

    const shell = screen.getByRole(role, { name: "편집기" });
    fireEvent.keyDown(shell, { code: "KeyZ", key: "z", ctrlKey: true });
    await waitFor(() => {
      expect(indicatorOf(id)?.spec).toEqual({ kind: "rsi", period: 9, signal: null });
      expect(period.value).toBe("9");
    });

    fireEvent.click(reset);
    await waitFor(() => {
      expect(indicatorOf(id)?.spec).toEqual({ kind: "rsi", period: 14, signal: null });
      expect(period.value).toBe("14");
    });
  });
}

test("하단 패널 지표의 자세히 섹션은 패널 자리 UI 없이 Y축과 패널 순서·접기만 제공한다", async () => {
  const cellId = firstCellId();
  const volumeId = useLayoutStore.getState().addIndicator(
    cellId,
    { kind: "volume", maPeriod: null },
    { colors: ["ind-1"], width: 1 },
    "panel",
  )!;
  const rsiId = useLayoutStore.getState().addIndicator(
    cellId,
    { kind: "rsi", period: 14, signal: null },
    { colors: ["ind-2"], width: 1 },
    "panel",
  )!;
  const volumePanel = indicatorOf(volumeId)!.panel;
  useLayoutStore.getState().mergeIndicatorIntoPanel(cellId, rsiId, volumePanel);
  const initial = indicatorOf(rsiId)!;

  render(<EditorShell cellId={cellId} initial={initial} role="dialog" />);

  const toggle = screen.getByRole("button", { name: "자세히 · 패널" });
  fireEvent.click(toggle);

  expect(screen.queryByRole("group", { name: "패널 자리" })).toBeNull();
  expect(screen.queryByRole("button", { name: /패널에 합치기/ })).toBeNull();
  expect(screen.getByRole("group", { name: "패널 순서와 접기" })).toBeTruthy();
  const axisGroup = screen.getByRole("group", { name: "Y축" });
  fireEvent.click(axisGroup.querySelector('button[aria-pressed="false"]')!);
  await waitFor(() => {
    expect(indicatorOf(rsiId)?.axis).not.toBeUndefined();
  });
});
