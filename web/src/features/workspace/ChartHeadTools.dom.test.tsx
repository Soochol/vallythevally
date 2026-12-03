// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ChartHeadTools } from "./ChartHeadTools";

const CELL = windowId("cell-0");

function seedChartWithSimilar() {
  const layout = structuredClone(DEFAULT_LAYOUT);
  layout.windows = [
    ...layout.windows.map((w) => (w.id === CELL && w.kind === "chart" ? { ...w, link: "a" as const, period: "D" as const } : w)),
    { id: windowId("similar-1"), kind: "similar", link: "a" },
  ];
  useLayoutStore.setState({ layout });
}

beforeEach(() => {
  installDomShims();
  useJumpBadgeStore.setState({ byCell: {}, calendarCellId: null });
  seedChartWithSimilar();
});

resetDomAfterEach();

describe("ChartHeadTools F11 좁은 폭 접기", () => {
  test("최소폭 280px 창에서 과거 보기 진입 시 날짜 칩만 인라인으로 남기고 보조 도구는 더 보기 팝오버에 접는다", () => {
    useJumpBadgeStore.getState().setJumpBadge(CELL, {
      date: "2026-11-04",
      viewingDate: "2026-11-04",
      receiving: false,
      unadjustedDays: [],
      compareHidden: false,
    });

    const surface = document.createElement("div");
    surface.className = "window-surface";
    Object.defineProperty(surface, "clientWidth", { value: 280, configurable: true });
    document.body.append(surface);

    render(<ChartHeadTools cellId={CELL} variant="window" />, { container: surface });

    expect(surface.querySelector(`[data-jump-chip="${CELL}"]`)).not.toBeNull();
    expect(screen.getByTestId("chart-head-more")).toBeTruthy();
    expect(screen.queryByTestId("chart-similar-select-toggle")).toBeNull();
    expect(screen.queryByRole("button", { name: /지표·차트 설정/ })).toBeNull();

    fireEvent.click(screen.getByTestId("chart-head-more"));
    const popover = screen.getByTestId("chart-head-tools");
    expect(popover.querySelector('[data-testid="chart-similar-select-toggle"]')).not.toBeNull();
    expect(popover.querySelector(`[data-jump-chip="${CELL}"]`)).toBeNull();
  });

  test("넓은 420px 창에서는 과거 보기 진입 시 모든 도구를 인라인으로 노출한다", () => {
    useJumpBadgeStore.getState().setJumpBadge(CELL, {
      date: "2026-11-04",
      viewingDate: "2026-11-04",
      receiving: false,
      unadjustedDays: [],
      compareHidden: false,
    });

    const surface = document.createElement("div");
    surface.className = "window-surface";
    Object.defineProperty(surface, "clientWidth", { value: 420, configurable: true });
    document.body.append(surface);

    render(<ChartHeadTools cellId={CELL} variant="window" />, { container: surface });

    expect(surface.querySelector(`[data-jump-chip="${CELL}"]`)).not.toBeNull();
    expect(screen.queryByTestId("chart-head-more")).toBeNull();
    expect(screen.getByTestId("chart-similar-select-toggle")).toBeTruthy();
  });
});
