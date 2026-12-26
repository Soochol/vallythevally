// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { GroupNode } from "../../layout/dock/tree";
import { windowId } from "../../layout/kinds";
import { useReplayStore } from "../../stores/replay";
import { useSelectionStore } from "../../stores/selection";
import { createTestQueryClient, stubFetch } from "../../test/domHarness";
import { resetReplayStores } from "../../test/replayFixtures";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { useMatchedDayStore } from "../../stores/matchedDay";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { attachController } from "../grid/controllers";
import type { ChartController } from "../../chart/ChartController";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { TooltipHost } from "../overlay/Tooltip";
import { Toast } from "../toast/Toast";
import { ChartHeadLeadTools, ChartHeadTools } from "./ChartHeadTools";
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
  useSelectionStore.getState().clearToasts();
  useLayoutStore.setState({ lockedWindows: [], groupSymbols: {} });
  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === "/api/symbols/000660") return { body: { code: "000660", name: "SK하이닉스" } };
    if (call.pathname === "/api/symbols/005930") return { body: { code: "005930", name: "삼성전자" } };
    return { body: {} };
  });
  useJumpBadgeStore.setState({ byCell: {}, calendarCellId: null });
  useMatchedDayStore.setState({ byCell: {} });
  seedChartWithSimilar();
});

resetDomAfterEach();

afterEach(() => {
  vi.useRealTimers();
  resetReplayStores();
});

function renderHeaderParts(cellId: typeof CELL, variant: "dock" | "window", container?: HTMLElement) {
  return renderTools(
    <>
      <ChartHeadLeadTools cellId={cellId} variant={variant} />
      <ChartHeadTools cellId={cellId} variant={variant} />
    </>,
    container,
  );
}

describe("ChartHeadTools F11 좁은 폭 접기", () => {
  test("최소폭 280px 창에서 과거 보기 진입 시 날짜 칩만 앞 자리에 남기고 보조 도구는 더 보기 팝오버에 접는다", () => {
    useJumpBadgeStore.getState().setJumpBadge(CELL, {
      date: "2026-11-04",
      viewingDate: "2026-11-04",
      receiving: false,
      returningToLive: false,
      unadjustedDays: [],
      compareHidden: false,
    });

    const surface = document.createElement("div");
    surface.className = "window-surface";
    Object.defineProperty(surface, "clientWidth", { value: 280, configurable: true });
    document.body.append(surface);

    renderHeaderParts(CELL, "window", surface);

    expect(surface.querySelector(`.head-lead-tools [data-jump-chip="${CELL}"]`)).not.toBeNull();
    expect(screen.getByTestId("chart-head-more")).toBeTruthy();
    expect(screen.queryByTestId("chart-similar-select-toggle")).toBeNull();
    expect(screen.queryByRole("button", { name: /지표·차트 설정/ })).toBeNull();

    fireEvent.click(screen.getByTestId("chart-head-more"));
    const popover = screen.getByTestId("chart-head-tools");
    expect(popover.querySelector('[data-testid="chart-similar-select-toggle"]')).not.toBeNull();
    expect(popover.querySelector(`[data-jump-chip="${CELL}"]`)).toBeNull();
  });

  test("넓은 420px 창에서는 과거 보기 진입 시 앞 자리와 인라인 도구를 모두 노출한다", () => {
    useJumpBadgeStore.getState().setJumpBadge(CELL, {
      date: "2026-11-04",
      viewingDate: "2026-11-04",
      receiving: false,
      returningToLive: false,
      unadjustedDays: [],
      compareHidden: false,
    });

    const surface = document.createElement("div");
    surface.className = "window-surface";
    Object.defineProperty(surface, "clientWidth", { value: 420, configurable: true });
    document.body.append(surface);

    renderHeaderParts(CELL, "window", surface);

    expect(surface.querySelector(`.head-lead-tools [data-jump-chip="${CELL}"]`)).not.toBeNull();
    expect(screen.queryByTestId("chart-head-more")).toBeNull();
    expect(surface.querySelector('.head-lead-tools [data-testid="chart-similar-select-toggle"]')).not.toBeNull();
  });

  test("접힌 도구에서 설정을 누르면 설정 패널이 열리고 도구 팝오버만 닫히며 호가 복기는 팝오버를 남긴다", async () => {
    useLayoutStore.setState({ layout: structuredClone(DEFAULT_LAYOUT) });
    useSelectionStore.setState({ chartSettingsPanels: {} });
    const surface = document.createElement("div");
    surface.className = "window-surface";
    Object.defineProperty(surface, "clientWidth", { value: 280, configurable: true });
    document.body.append(surface);
    renderTools(<ChartHeadTools cellId={CELL} variant="window" />, surface);

    fireEvent.click(screen.getByTestId("chart-head-more"));
    fireEvent.click(await within(screen.getByTestId("chart-head-tools")).findByTestId("chart-replay-toggle"));
    expect(screen.getByTestId("chart-head-tools")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "차트 설정 패널" }));
    expect(useSelectionStore.getState().chartSettingsPanels[CELL]).toBeDefined();
    expect(screen.queryByTestId("chart-head-tools")).toBeNull();
    expect(screen.getByTestId("chart-head-more").getAttribute("aria-expanded")).toBe("false");
  });

  test("660px에서는 봉 주기 6버튼을 펼치고 659px와 300px에서는 하나로 접되 더 보기 팝오버 안으로는 넣지 않는다", () => {
    useLayoutStore.setState({ layout: structuredClone(DEFAULT_LAYOUT) });
    const surface = document.createElement("div");
    surface.className = "window-frame";
    Object.defineProperty(surface, "clientWidth", { value: 660, configurable: true });
    document.body.append(surface);

    const { rerender } = renderTools(<ChartHeadTools cellId={CELL} variant="window" />, surface);
    const expandedGroup = within(surface).getByRole("group", { name: "봉 주기" });
    expect(within(expandedGroup).getAllByRole("button")).toHaveLength(6);

    Object.defineProperty(surface, "clientWidth", { value: 659, configurable: true });
    rerender(<QueryClientProvider client={createTestQueryClient()}><ChartHeadTools key="w659" cellId={CELL} variant="window" /></QueryClientProvider>);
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
      pressGroupHead: () => {},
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

  test("넓은 창·도킹 헤더와 좁은 창의 더 보기 팝오버 안팎 어디에도 그리기 토글 버튼이 없다", () => {
    const wide = document.createElement("div");
    wide.className = "window-surface";
    Object.defineProperty(wide, "clientWidth", { value: 600, configurable: true });
    document.body.append(wide);
    const { unmount: unmountWide } = renderTools(<ChartHeadTools cellId={CELL} variant="window" />, wide);
    expect(wide.querySelectorAll('[data-testid="chart-drawing-toggle"]')).toHaveLength(0);
    unmountWide();

    const dock = document.createElement("div");
    dock.className = "dock-group";
    Object.defineProperty(dock, "clientWidth", { value: 600, configurable: true });
    document.body.append(dock);
    const { unmount: unmountDock } = renderTools(<ChartHeadTools cellId={CELL} variant="dock" />, dock);
    expect(dock.querySelectorAll('[data-testid="chart-drawing-toggle"]')).toHaveLength(0);
    unmountDock();

    const narrow = document.createElement("div");
    narrow.className = "window-surface";
    Object.defineProperty(narrow, "clientWidth", { value: 280, configurable: true });
    document.body.append(narrow);
    renderTools(<ChartHeadTools cellId={CELL} variant="window" />, narrow);
    expect(document.querySelectorAll('[data-testid="chart-drawing-toggle"]')).toHaveLength(0);

    fireEvent.click(within(narrow).getByTestId("chart-head-more"));
    expect(screen.getByTestId("chart-head-tools")).toBeTruthy();
    expect(document.querySelectorAll('[data-testid="chart-drawing-toggle"]')).toHaveLength(0);
  });

  test("넓은 창에서 오른쪽 도구 묶음은 분~년 · 호가 복기 · 과거 날짜 · 차트 설정 순서이고 유사 차트 도구는 앞 자리에 놓인다", async () => {
    const layout = structuredClone(useLayoutStore.getState().layout);
    layout.windows = layout.windows.map((w) => (w.id === CELL && w.kind === "chart" ? { ...w, period: "1m" as const, symbol: "005930" } : w));
    useLayoutStore.setState({ layout });

    for (const variant of ["dock", "window"] as const) {
      const surface = document.createElement("div");
      surface.className = variant === "dock" ? "dock-group" : "window-surface";
      Object.defineProperty(surface, "clientWidth", { value: 800, configurable: true });
      document.body.append(surface);

      const { unmount } = renderHeaderParts(CELL, variant, surface);
      await within(surface).findByTestId("chart-replay-toggle");

      const lead = surface.querySelector<HTMLElement>(".head-lead-tools")!;
      const tools = surface.querySelector<HTMLElement>(".head-tools")!;
      expect(within(lead).getByTestId("chart-similar-select-toggle")).toBeTruthy();
      expect(lead.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      const labels = [...tools.querySelectorAll<HTMLButtonElement>("button")].map(
        (button) => button.getAttribute("aria-label") ?? button.textContent ?? "",
      );
      expect(labels).toEqual(["분봉", "일", "주", "월", "분기", "년", "호가 복기", "과거 날짜 선택", "차트 설정 패널"]);
      unmount();
    }
  });

  test("좁은 창 과거 보기에서는 날짜 칩이 앞 자리에 남고 오른쪽 도구 묶음은 봉 주기 뒤에 더 보기 버튼이 놓인다", () => {
    useJumpBadgeStore.getState().setJumpBadge(CELL, {
      date: "2026-11-04",
      viewingDate: "2026-11-04",
      receiving: false,
      returningToLive: false,
      unadjustedDays: [],
      compareHidden: false,
    });
    const surface = document.createElement("div");
    surface.className = "window-surface";
    Object.defineProperty(surface, "clientWidth", { value: 280, configurable: true });
    document.body.append(surface);

    renderHeaderParts(CELL, "window", surface);
    const chip = surface.querySelector(`.head-lead-tools [data-jump-chip="${CELL}"]`);
    const periods = within(surface).getByRole("group", { name: "봉 주기" });
    const more = within(surface).getByTestId("chart-head-more");

    expect(chip).not.toBeNull();
    expect(chip!.compareDocumentPosition(periods) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(periods.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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

  test("일봉·지수 차트에서는 호가 복기가 비활성 상태로 자리를 지키고 호버에서는 툴팁을 띄우지 않으며 포커스에서만 이유 툴팁을 보인다", async () => {
    seedMinuteCharts("D");
    const { unmount } = renderTools(<><ChartHeadTools cellId={CELL} variant="dock" /><TooltipHost /><Toast /></>);
    const dailyToggle = await screen.findByTestId("chart-replay-toggle");
    expect(dailyToggle.getAttribute("aria-disabled")).toBe("true");
    expect(dailyToggle.hasAttribute("aria-pressed")).toBe(false);
    expect(dailyToggle.getAttribute("title")).toBe("분봉에서 쓸 수 있습니다");
    vi.useFakeTimers();
    fireEvent.pointerOver(dailyToggle);
    expect(dailyToggle.hasAttribute("title")).toBe(false);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerOut(dailyToggle);
    expect(dailyToggle.getAttribute("title")).toBe("분봉에서 쓸 수 있습니다");
    fireEvent.focusIn(dailyToggle);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.getByRole("tooltip").textContent).toBe("분봉에서 쓸 수 있습니다");
    fireEvent.focusOut(dailyToggle);
    expect(screen.queryByRole("tooltip")).toBeNull();
    vi.useRealTimers();
    fireEvent.click(dailyToggle);
    expect(useReplayStore.getState().replays.size).toBe(0);
    expect(screen.queryByRole("status")).toBeNull();
    unmount();

    const layout = structuredClone(DEFAULT_LAYOUT);
    const base = layout.windows.find((w) => w.id === CELL);
    if (base === undefined || base.kind !== "chart") throw new Error("기본 차트가 필요합니다");
    layout.windows = [{ ...base, link: "a" as const, period: "1m" as const, symbol: "IDX:001" }];
    useLayoutStore.setState({ layout });
    renderTools(<><ChartHeadTools cellId={CELL} variant="window" /><TooltipHost /><Toast /></>);
    const indexToggle = await screen.findByTestId("chart-replay-toggle");
    expect(indexToggle.getAttribute("aria-disabled")).toBe("true");
    expect(indexToggle.hasAttribute("aria-pressed")).toBe(false);
    expect(indexToggle.getAttribute("title")).toBe("종목 분봉에서 쓸 수 있습니다");
    vi.useFakeTimers();
    fireEvent.pointerOver(indexToggle);
    expect(indexToggle.hasAttribute("title")).toBe(false);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerOut(indexToggle);
    expect(indexToggle.getAttribute("title")).toBe("종목 분봉에서 쓸 수 있습니다");
    fireEvent.focusIn(indexToggle);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.getByRole("tooltip").textContent).toBe("종목 분봉에서 쓸 수 있습니다");
    fireEvent.focusOut(indexToggle);
    expect(screen.queryByRole("tooltip")).toBeNull();
    vi.useRealTimers();
    fireEvent.click(indexToggle);
    expect(useReplayStore.getState().replays.size).toBe(0);
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("호가 복기 권한이 없으면 버튼을 렌더링하지 않는다", async () => {
    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: false } };
      return { body: {} };
    });
    seedMinuteCharts("1m");
    renderTools(<ChartHeadTools cellId={CELL} variant="dock" />);
    await waitFor(() => expect(screen.queryByTestId("chart-replay-toggle")).toBeNull());
  });

  test("누르면 이 차트에 막대를 켜고 다시 누르면 끈다", async () => {
    seedMinuteCharts();
    renderTools(<ChartHeadTools cellId={CELL} variant="window" />);
    const toggle = await screen.findByTestId("chart-replay-toggle");
    expect(toggle.getAttribute("aria-label")).toBe("호가 복기");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("data-clock-spin")).toBeNull();

    fireEvent.click(toggle);
    expect(useReplayStore.getState().replays.get("link:a")?.barCellId).toBe(CELL);
    expect(useSelectionStore.getState().activeCell).toBe(CELL);
    expect(screen.getByTestId("chart-replay-toggle").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("chart-replay-toggle").getAttribute("data-clock-spin")).toBe("active");

    const runId = useReplayStore.getState().startTick("link:a", { date: "2026-11-05", start: { kind: "dayStart" }, autoPlay: false });
    useReplayStore.getState().setControl("link:a", runId, {
      playing: true,
      buffering: false,
      mode: { kind: "time", speed: 1, skipIdleMs: null },
      activeSecond: 32400,
      loadedSpanCount: 1,
    });
    await waitFor(() => expect(screen.getByTestId("chart-replay-toggle").getAttribute("data-clock-spin")).toBe("playing"));

    fireEvent.click(screen.getByTestId("chart-replay-toggle"));
    expect(useReplayStore.getState().replays.size).toBe(0);
    expect(screen.getByTestId("chart-replay-toggle").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("chart-replay-toggle").getAttribute("data-clock-spin")).toBeNull();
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
    expect(toggle.getAttribute("data-clock-spin")).toBeNull();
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
      returningToLive: false,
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

  const BLOCKED_REASON = "연동 종목(SK하이닉스)과 달라 복기할 수 없습니다. 종목 고정을 풀거나 연동을 끄세요.";

  function seedLockedMismatch() {
    seedMinuteCharts();
    const layout = structuredClone(useLayoutStore.getState().layout);
    layout.windows = layout.windows.map((w) => (w.id === SECOND && w.kind === "chart" ? { ...w, symbol: "000660" } : w));
    useLayoutStore.setState({ layout, lockedWindows: [CELL], groupSymbols: { a: "000660" } });
  }

  test("연동 종목과 다른 고정 차트는 토글이 비활성화되고 호버에서는 title만 숨기며 포커스 시 툴팁으로 이유를 보여준다", async () => {
    seedLockedMismatch();
    renderTools(<><ChartHeadTools cellId={CELL} variant="window" /><TooltipHost /><Toast /></>);
    const toggle = await screen.findByTestId("chart-replay-toggle");
    await waitFor(() => expect(toggle.getAttribute("title")).toBe(BLOCKED_REASON));
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(toggle.hasAttribute("aria-pressed")).toBe(false);

    vi.useFakeTimers();
    fireEvent.pointerOver(toggle);
    expect(toggle.hasAttribute("title")).toBe(false);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerOut(toggle);
    expect(toggle.getAttribute("title")).toBe(BLOCKED_REASON);

    fireEvent.focusIn(toggle);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.getByRole("tooltip").textContent).toBe(BLOCKED_REASON);
    fireEvent.focusOut(toggle);
    expect(screen.queryByRole("tooltip")).toBeNull();
    vi.useRealTimers();
  });

  test("비활성 토글을 인라인과 접힌 팝오버에서 눌러도 복기가 열리거나 옮겨지지 않고 토스트가 뜬다", async () => {
    seedLockedMismatch();
    renderTools(<><ChartHeadTools cellId={CELL} variant="window" /><Toast /></>);
    const toggle = await screen.findByTestId("chart-replay-toggle");
    await waitFor(() => expect(toggle.getAttribute("title")).toBe(BLOCKED_REASON));

    fireEvent.click(toggle);
    expect(useReplayStore.getState().replays.size).toBe(0);
    expect(screen.getByRole("status").textContent).toBe(BLOCKED_REASON);

    useSelectionStore.getState().clearToasts();
    useReplayStore.getState().open("link:a", SECOND, "000660");
    fireEvent.click(toggle);
    expect(useReplayStore.getState().replays.get("link:a")?.barCellId).toBe(SECOND);
    expect(screen.getByRole("status").textContent).toBe(BLOCKED_REASON);

    useSelectionStore.getState().clearToasts();
    const surface = document.createElement("div");
    surface.className = "window-surface";
    Object.defineProperty(surface, "clientWidth", { value: 280, configurable: true });
    document.body.append(surface);
    renderTools(<><ChartHeadTools cellId={CELL} variant="window" /><Toast /></>, surface);
    fireEvent.click(within(surface).getByTestId("chart-head-more"));
    const foldedToggle = await within(screen.getByTestId("chart-head-tools")).findByTestId("chart-replay-toggle");
    await waitFor(() => expect(foldedToggle.getAttribute("title")).toBe(BLOCKED_REASON));
    expect(foldedToggle.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(foldedToggle);
    expect(useReplayStore.getState().replays.get("link:a")?.barCellId).toBe(SECOND);
    expect(screen.getAllByRole("status").some((el) => el.textContent === BLOCKED_REASON)).toBe(true);
  });

  test("종목 고정을 풀거나 연동을 끄면 비활성이 풀리고 다시 복기를 켤 수 있다", async () => {
    seedLockedMismatch();
    renderTools(<ChartHeadTools cellId={CELL} variant="window" />);
    const toggle = await screen.findByTestId("chart-replay-toggle");
    expect(toggle.getAttribute("aria-disabled")).toBe("true");

    useLayoutStore.getState().toggleWindowLock(CELL, SECOND);
    await waitFor(() => expect(screen.getByTestId("chart-replay-toggle").getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(screen.getByTestId("chart-replay-toggle"));
    expect(useReplayStore.getState().replays.get("link:a")?.barCellId).toBe(CELL);

    resetReplayStores();
    seedLockedMismatch();
    await waitFor(() => expect(screen.getByTestId("chart-replay-toggle").getAttribute("aria-disabled")).toBe("true"));

    useLayoutStore.getState().setLink(CELL, null, SECOND);
    await waitFor(() => expect(screen.getByTestId("chart-replay-toggle").getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(screen.getByTestId("chart-replay-toggle"));
    expect(useReplayStore.getState().replays.get(`cell:${CELL}`)?.barCellId).toBe(CELL);
  });
});

describe("ChartHeadTools 매칭일 칩", () => {
  test("매칭일이 설정되면 머리에 매칭일 YYYY-MM-DD 요일 칩이 뜨고 닫기 버튼이 최신 봉 복귀를 요청한다", () => {
    const clearMatchedDay = vi.fn();
    const detach = attachController(CELL, { clearMatchedDay } as unknown as ChartController);
    try {
      useMatchedDayStore.getState().setMatchedDay(CELL, "2026-11-18");

      const surface = document.createElement("div");
      surface.className = "window-surface";
      Object.defineProperty(surface, "clientWidth", { value: 640, configurable: true });
      document.body.append(surface);

      renderHeaderParts(CELL, "window", surface);
      const chip = surface.querySelector(`.head-lead-tools [data-matched-day="2026-11-18"]`);
      expect(chip).not.toBeNull();
      expect(chip?.textContent).toContain("매칭일 2026-11-18 수");

      const closeBtn = within(surface).getByRole("button", { name: "매칭일 표시 닫기" });
      fireEvent.click(closeBtn);
      expect(clearMatchedDay).toHaveBeenCalledWith({ returnToLatest: true });
    } finally {
      detach();
    }
  });

  test("과거 보기 칩이 활성화된 동안에는 매칭일 칩을 숨기고 좁은 폭에서는 매칭일 칩을 인라인으로 남긴다", async () => {
    useMatchedDayStore.getState().setMatchedDay(CELL, "2026-11-18");

    const surface = document.createElement("div");
    surface.className = "window-surface";
    Object.defineProperty(surface, "clientWidth", { value: 280, configurable: true });
    document.body.append(surface);

    renderHeaderParts(CELL, "window", surface);
    expect(surface.querySelector(`.head-lead-tools [data-matched-day="2026-11-18"]`)).not.toBeNull();
    expect(within(surface).getByTestId("chart-head-more")).toBeTruthy();

    fireEvent.click(within(surface).getByTestId("chart-head-more"));
    expect(screen.getByTestId("chart-head-tools").querySelector(`[data-matched-day="2026-11-18"]`)).toBeNull();

    useJumpBadgeStore.getState().setJumpBadge(CELL, {
      date: "2026-11-04",
      viewingDate: "2026-11-04",
      receiving: false,
      returningToLive: false,
      unadjustedDays: [],
      compareHidden: false,
    });
    await waitFor(() => {
      expect(surface.querySelector(`[data-matched-day="2026-11-18"]`)).toBeNull();
      expect(surface.querySelector(`.head-lead-tools [data-jump-chip="${CELL}"]`)).not.toBeNull();
    });
  });
});
