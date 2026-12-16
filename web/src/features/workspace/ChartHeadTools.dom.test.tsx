// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { GroupNode } from "../../layout/dock/tree";
import { windowId } from "../../layout/kinds";
import { useReplayStore } from "../../stores/replay";
import { useSelectionStore } from "../../stores/selection";
import { createTestQueryClient, stubFetch } from "../../test/domHarness";
import { resetReplayStores } from "../../test/replayFixtures";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ChartHeadTools } from "./ChartHeadTools";
import { DockGroup } from "./DockGroup";

const CELL = windowId("cell-0");
const SECOND = windowId("cell-1");

function renderTools(ui: ReactNode, container?: HTMLElement) {
  return render(<QueryClientProvider client={createTestQueryClient()}>{ui}</QueryClientProvider>, container === undefined ? undefined : { container });
}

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
  resetReplayStores();
  stubFetch((call) => (call.pathname === "/api/book-replay/access" ? { body: { available: true } } : { body: {} }));
  useJumpBadgeStore.setState({ byCell: {}, calendarCellId: null });
  seedChartWithSimilar();
});

resetDomAfterEach();

afterEach(() => {
  resetReplayStores();
});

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

    renderTools(<ChartHeadTools cellId={CELL} variant="window" />, surface);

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

    renderTools(<ChartHeadTools cellId={CELL} variant="window" />, surface);

    expect(surface.querySelector(`[data-jump-chip="${CELL}"]`)).not.toBeNull();
    expect(screen.queryByTestId("chart-head-more")).toBeNull();
    expect(screen.getByTestId("chart-similar-select-toggle")).toBeTruthy();
  });

  test("480px에서는 봉 주기 6버튼을 펼치고 479px와 300px에서는 하나로 접되 더 보기 팝오버 안으로는 넣지 않는다", () => {
    useLayoutStore.setState({ layout: structuredClone(DEFAULT_LAYOUT) });
    const surface = document.createElement("div");
    surface.className = "window-frame";
    Object.defineProperty(surface, "clientWidth", { value: 480, configurable: true });
    document.body.append(surface);

    const { rerender } = renderTools(<ChartHeadTools cellId={CELL} variant="window" />, surface);
    const expandedGroup = within(surface).getByRole("group", { name: "봉 주기" });
    expect(within(expandedGroup).getAllByRole("button")).toHaveLength(6);

    Object.defineProperty(surface, "clientWidth", { value: 479, configurable: true });
    rerender(<QueryClientProvider client={createTestQueryClient()}><ChartHeadTools key="w479" cellId={CELL} variant="window" /></QueryClientProvider>);
    const compactGroup = within(surface).getByRole("group", { name: "봉 주기" });
    expect(within(compactGroup).getAllByRole("button")).toHaveLength(1);
    expect(within(compactGroup).getByRole("button", { name: "봉 주기 일" })).toBeTruthy();

    Object.defineProperty(surface, "clientWidth", { value: 300, configurable: true });
    rerender(<QueryClientProvider client={createTestQueryClient()}><ChartHeadTools key="w300" cellId={CELL} variant="window" /></QueryClientProvider>);
    expect(within(surface).getByRole("group", { name: "봉 주기" })).toBeTruthy();
    fireEvent.click(within(surface).getByTestId("chart-head-more"));
    const popover = screen.getByTestId("chart-head-tools");
    expect(within(popover).queryByRole("group", { name: "봉 주기" })).toBeNull();
  });

  test("DockGroup 탭을 비차트 창으로 바꾸면 봉 주기 버튼이 사라지고 차트 탭으로 돌아오면 다시 보인다", () => {
    const watchlistId = DEFAULT_LAYOUT.windows.find((w) => w.kind !== "chart")!.id;
    const interaction = {
      selectTab: () => {},
      keyTab: () => false,
      pressTab: () => {},
      contextTab: () => {},
      grabbed: null,
      sorting: null,
    };
    const chartGroup: GroupNode = { kind: "group", id: "g1", tabs: [CELL, watchlistId], active: CELL };
    const otherGroup: GroupNode = { kind: "group", id: "g1", tabs: [CELL, watchlistId], active: watchlistId };
    const rect = { x: 0, y: 0, w: 600, h: 400 };

    const { rerender } = renderTools(
      <DockGroup group={chartGroup} rect={rect} number={1} interaction={interaction} maximized={false} onToggleMaximize={() => {}} />,
    );
    expect(screen.getByRole("group", { name: "봉 주기" })).toBeTruthy();

    rerender(
      <QueryClientProvider client={createTestQueryClient()}>
        <DockGroup group={otherGroup} rect={rect} number={1} interaction={interaction} maximized={false} onToggleMaximize={() => {}} />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("group", { name: "봉 주기" })).toBeNull();

    rerender(
      <QueryClientProvider client={createTestQueryClient()}>
        <DockGroup group={chartGroup} rect={rect} number={1} interaction={interaction} maximized={false} onToggleMaximize={() => {}} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("group", { name: "봉 주기" })).toBeTruthy();
  });
});

describe("ChartHeadTools 호가 복기 토글", () => {
  function seedMinuteCharts(period: "1m" | "D" = "1m") {
    const layout = structuredClone(DEFAULT_LAYOUT);
    const base = layout.windows.find((w) => w.id === CELL);
    if (base === undefined || base.kind !== "chart") throw new Error("기본 차트가 필요합니다");
    layout.windows = [
      { ...base, link: "a" as const, period, symbol: "005930" },
      { ...base, id: SECOND, link: "a" as const, period: "5m" as const, symbol: "005930" },
    ];
    useLayoutStore.setState({ layout });
  }

  test("분봉 종목 차트에만 보이고 일봉에서는 없다", async () => {
    seedMinuteCharts("D");
    renderTools(<ChartHeadTools cellId={CELL} variant="dock" />);
    await waitFor(() => expect(screen.queryByTestId("chart-replay-toggle")).toBeNull());
  });

  test("누르면 이 차트에 막대를 켜고 다시 누르면 끈다", async () => {
    seedMinuteCharts();
    renderTools(<ChartHeadTools cellId={CELL} variant="window" />);
    const toggle = await screen.findByTestId("chart-replay-toggle");
    expect(toggle.getAttribute("aria-label")).toBe("호가 복기");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(toggle);
    expect(useReplayStore.getState().replays.get("link:a")?.barCellId).toBe(CELL);
    expect(useSelectionStore.getState().activeCell).toBe(CELL);
    expect(screen.getByTestId("chart-replay-toggle").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByTestId("chart-replay-toggle"));
    expect(useReplayStore.getState().replays.size).toBe(0);
    expect(screen.getByTestId("chart-replay-toggle").getAttribute("aria-pressed")).toBe("false");
  });

  test("마우스로 누르면 포커스를 놓아 이어지는 Space·화살표가 복기 키 처리로 가고 키보드로 누르면 포커스를 둔다", async () => {
    seedMinuteCharts();
    renderTools(<ChartHeadTools cellId={CELL} variant="window" />);
    const toggle = await screen.findByTestId("chart-replay-toggle");
    toggle.focus();
    fireEvent.click(toggle, { detail: 1 });
    expect(document.activeElement).not.toBe(toggle);

    const again = screen.getByTestId("chart-replay-toggle");
    again.focus();
    fireEvent.click(again, { detail: 0 });
    expect(document.activeElement).toBe(screen.getByTestId("chart-replay-toggle"));
  });

  test("같은 그룹의 다른 차트에 막대가 있으면 눌러서 이 차트로 옮긴다", async () => {
    seedMinuteCharts();
    useReplayStore.getState().open("link:a", SECOND, "005930");
    renderTools(<ChartHeadTools cellId={CELL} variant="window" />);
    const toggle = await screen.findByTestId("chart-replay-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(useReplayStore.getState().replays.get("link:a")?.barCellId).toBe(CELL);
    expect(useReplayStore.getState().replays.size).toBe(1);
  });

  test("접힌 팝오버 안에서도 같은 토글이 동작한다", async () => {
    seedMinuteCharts();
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
    renderTools(<ChartHeadTools cellId={CELL} variant="window" />, surface);

    fireEvent.click(screen.getByTestId("chart-head-more"));
    const toggle = await waitFor(() => {
      const found = screen.getByTestId("chart-head-tools").querySelector('[data-testid="chart-replay-toggle"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    fireEvent.click(toggle);
    expect(useReplayStore.getState().replays.get("link:a")?.barCellId).toBe(CELL);
  });
});
