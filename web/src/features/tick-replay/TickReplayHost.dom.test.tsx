// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { Profiler, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { type WindowId, windowId } from "../../layout/kinds";
import { registerListWindow, resetActiveWindow, touchWindow } from "../../stores/activeWindow";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useServerClock } from "../../api/serverClock";
import { type ReplayScopeKey, useReplayStore } from "../../stores/replay";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetReplayStores, tickReplayStateOf } from "../../test/replayFixtures";
import { resetDomAfterEach } from "../../test/domSetup";
import type { PlaybackMode, ReplayEngine } from "../../replay/replayEngine";
import type { ReplaySession } from "../../replay/replayModel";
import { registerPhoneChart, registerPhoneSurface } from "../surface/surfacePort";
import { ChartReplayBar } from "./ChartReplayBar";
import { scopeKeyOfChart } from "./scope";
import { TickReplayHost } from "./TickReplayHost";

const renderOnChart = (ui: ReactElement) => renderWithProviders(ui, { route: "/chart" });

const SYMBOL = "005930" as SymbolCode;
const DATE = "20261125";
const BAR_START = Date.parse("2026-11-25T09:02:00+09:00") / 1000;

function makeFakeEngine() {
  const togglePlay = vi.fn();
  const stepTick = vi.fn<(delta: number) => void>();
  const stepSec = vi.fn<(delta: number) => void>();
  const setMode = vi.fn<(mode: PlaybackMode) => void>();
  const dispose = vi.fn();
  const seekSec = vi.fn<(sec: number) => void>();
  const frame = { cursorMs: (9 * 3600 + 2 * 60) * 1_000, playing: false, buffering: false, inGap: false, singlePrice: false };
  const engine = {
    togglePlay,
    seekSec,
    getFrame: () => frame,
    subscribeFrame: (listener: (f: typeof frame) => void) => {
      listener(frame);
      return () => {};
    },
    stepTick,
    stepSec,
    setMode,
    dispose,
    getControlState: () => ({
      playing: false,
      buffering: false,
      mode: { kind: "time" as const, speed: 1 as const, skipIdleMs: null },
      activeSecond: 9 * 3600 + 2 * 60,
      loadedSpanCount: 1,
    }),
  } as unknown as ReplayEngine;
  return { engine, togglePlay, stepTick, stepSec, setMode, dispose, seekSec };
}

function stubReplayApis(covered: [number, number][] = [[540, 545]], available = true) {
  return stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") {
      return { body: { available } };
    }
    if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) {
      return { body: { symbol: SYMBOL, days: [DATE] } };
    }
    if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
      return {
        body: {
          symbol: SYMBOL,
          date: DATE,
          coverage: "collected",
          resolution: "tick",
          spanMinutes: 5,
          previousClose: 70_000,
          covered,
          gapsMs: [],
          spans: [],
          minutes: [],
        },
      };
    }
    if (call.pathname === `/api/symbols/${SYMBOL}/book-replay`) {
      return {
        body: {
          symbol: SYMBOL,
          date: DATE,
          coverage: "collected",
          previousClose: 70_000,
          covered: [[540, 545]],
          books: [],
          trades: [],
        },
      };
    }
    return { body: {} };
  });
}

function prepareWorkspaceLayout() {
  const layout = useLayoutStore.getState().layout;
  const firstChart = chartWindows(layout)[0];
  if (!firstChart) throw new Error("차트 창이 없습니다");
  useLayoutStore.getState().setSymbol(firstChart.id, { code: SYMBOL });
  useLayoutStore.getState().setPeriod(firstChart.id, "1m");
  return firstChart;
}

function keyOfCell(cellId: WindowId): ReplayScopeKey {
  return scopeKeyOfChart(useLayoutStore.getState().layout, cellId);
}

function prefsOf(key: ReplayScopeKey) {
  const prefs = useReplayStore.getState().replays.get(key)?.prefs;
  if (prefs === undefined) throw new Error("복기가 켜져 있지 않습니다");
  return prefs;
}

function startActiveReplayWithFakeEngine(cellId: WindowId = windowId("cell-0"), symbol: SymbolCode = SYMBOL) {
  const fake = makeFakeEngine();
  const key = keyOfCell(cellId);
  const store = useReplayStore.getState();
  store.open(key, cellId, symbol);
  const runId = store.startTick(key, {
    date: DATE,
    start: { kind: "atSec", sec: 9 * 3600 + 2 * 60 },
    autoPlay: false,
  });
  store.attachEngine(key, runId, {
    session: {
      date: DATE,
      previousClose: 70_000,
      covered: [[540, 545]],
      sessionStartSec: 540 * 60,
      sessionEndSec: 545 * 60,
      minutes: [],
      spans: [],
    } as unknown as ReplaySession,
    engine: fake.engine,
    isArchive: false,
  });
  useSelectionStore.setState({ activeCell: cellId });
  return { key, runId, ...fake };
}

resetDomAfterEach();

beforeEach(() => {
  resetActiveWindow();
  resetReplayStores();
  useSelectionStore.setState({ dialog: null });
});

afterEach(() => {
  resetActiveWindow();
  resetReplayStores();
  useServerClock.setState({ serverTimeOrigin: null });
});

describe("TickReplayHost 키보드·오버레이 가드", () => {
  test("ActiveTickReplayHost는 인터랙티브 컨트롤의 Space와 ARIA 위젯의 좌우 화살표를 가로채지 않는다", () => {
    stubReplayApis();
    const chart = prepareWorkspaceLayout();
    const fake = startActiveReplayWithFakeEngine(chart.id);
    const customButtonArrow = vi.fn();

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <div role="toolbar" data-testid="replay-toolbar" tabIndex={-1} />
        <button type="button" data-testid="ctrl-button">실행</button>
        <button
          type="button"
          data-testid="ctrl-button-with-arrow"
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") {
              e.preventDefault();
              customButtonArrow();
            }
          }}
        >
          커스텀 버튼
        </button>
        <a href="#top" data-testid="ctrl-link">링크</a>
        <button type="button" role="tab" data-testid="ctrl-tab">탭</button>
        <button type="button" role="switch" aria-checked="false" data-testid="ctrl-switch">스위치</button>
        <button type="button" role="radio" aria-checked="false" data-testid="ctrl-radio">라디오</button>
        <div role="checkbox" aria-checked="false" tabIndex={0} data-testid="ctrl-checkbox">체크</div>
        <div role="slider" aria-valuenow={50} tabIndex={0} data-testid="ctrl-slider" />
      </>,
    );

    const spaceControls = [
      "ctrl-button",
      "ctrl-link",
      "ctrl-tab",
      "ctrl-switch",
      "ctrl-radio",
      "ctrl-checkbox",
      "ctrl-slider",
    ];
    for (const id of spaceControls) {
      const el = screen.getByTestId(id);
      const allowed = fireEvent.keyDown(el, { key: " " });
      expect(allowed, `${id} Space`).toBe(true);
    }
    expect(fake.togglePlay).not.toHaveBeenCalled();

    const arrowControls = ["ctrl-tab", "ctrl-switch", "ctrl-radio", "ctrl-checkbox", "ctrl-slider"];
    for (const id of arrowControls) {
      const el = screen.getByTestId(id);
      expect(fireEvent.keyDown(el, { key: "ArrowLeft" }), `${id} ArrowLeft`).toBe(true);
      expect(fireEvent.keyDown(el, { key: "ArrowRight" }), `${id} ArrowRight`).toBe(true);
    }
    expect(fake.stepTick).not.toHaveBeenCalled();
    expect(fake.stepSec).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByTestId("ctrl-button-with-arrow"), { key: "ArrowRight" });
    expect(customButtonArrow).toHaveBeenCalledTimes(1);
    expect(fake.stepTick).not.toHaveBeenCalled();

    const toolbar = screen.getByTestId("replay-toolbar");
    expect(fireEvent.keyDown(toolbar, { key: " " })).toBe(false);
    expect(fake.togglePlay).toHaveBeenCalledTimes(1);
    expect(fireEvent.keyDown(toolbar, { key: "ArrowLeft" })).toBe(false);
    expect(fake.stepTick).toHaveBeenCalledWith(-1);
    expect(fireEvent.keyDown(toolbar, { key: "ArrowRight", shiftKey: true })).toBe(false);
    expect(fake.stepSec).toHaveBeenCalledWith(10);

    view.unmount();
    view.client.clear();
  });

  test("ActiveTickReplayHost는 document 캡처 Escape와 열린 오버레이보다 먼저 틱 복기를 끄지 않는다", () => {
    stubReplayApis();
    const chart = prepareWorkspaceLayout();
    const fake = startActiveReplayWithFakeEngine(chart.id);

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <div data-testid="canvas-area" tabIndex={-1} />
      </>,
    );

    const canvas = screen.getByTestId("canvas-area");

    const panelEscape = vi.fn((event: KeyboardEvent) => {
      if (event.key === "Escape") event.preventDefault();
    });
    document.addEventListener("keydown", panelEscape, true);
    fireEvent.keyDown(canvas, { key: "Escape" });
    document.removeEventListener("keydown", panelEscape, true);
    expect(panelEscape).toHaveBeenCalledTimes(1);
    expect(tickReplayStateOf().kind).toBe("tick");

    const wizardDialog = document.createElement("div");
    wizardDialog.setAttribute("role", "dialog");
    document.body.appendChild(wizardDialog);
    fireEvent.keyDown(canvas, { key: "Escape" });
    fireEvent.keyDown(canvas, { key: " " });
    expect(tickReplayStateOf().kind).toBe("tick");
    expect(fake.togglePlay).not.toHaveBeenCalled();
    wizardDialog.remove();

    fireEvent.keyDown(canvas, { key: "Escape" });
    expect(tickReplayStateOf().kind).toBe("idle");

    view.unmount();
    view.client.clear();
  });

  test("ExploreReplayHost는 인터랙티브 컨트롤의 Space를 가로채지 않고 비인터랙티브 영역에서만 틱 재생을 시작한다", async () => {
    stubReplayApis();
    const chart = prepareWorkspaceLayout();
    const key = keyOfCell(chart.id);
    useReplayStore.getState().open(key, chart.id, SYMBOL);
    useReplayStore.getState().point(key, {
      symbol: SYMBOL,
      bar: { start: BAR_START, end: BAR_START + 60, period: "1m" },
      close: 71_000,
    });
    useSelectionStore.setState({ activeCell: chart.id });

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <div role="toolbar" data-testid="explore-toolbar" tabIndex={-1} />
        <button type="button" data-testid="explore-btn">버튼</button>
        <a href="#x" data-testid="explore-link">링크</a>
        <button type="button" role="tab" data-testid="explore-tab">탭</button>
        <button type="button" role="switch" aria-checked="false" data-testid="explore-switch">스위치</button>
        <button type="button" role="radio" aria-checked="false" data-testid="explore-radio">라디오</button>
        <div role="checkbox" aria-checked="false" tabIndex={0} data-testid="explore-checkbox">체크</div>
        <div role="slider" aria-valuenow={0} tabIndex={0} data-testid="explore-slider" />
      </>,
    );

    await waitFor(() => {
      const queries = view.client.getQueryCache().getAll();
      expect(queries.some((q) => q.state.status === "success" && JSON.stringify(q.queryKey).includes("days"))).toBe(true);
      expect(queries.some((q) => q.state.status === "success" && JSON.stringify(q.queryKey).includes("meta"))).toBe(true);
    });

    for (const id of [
      "explore-btn",
      "explore-link",
      "explore-tab",
      "explore-switch",
      "explore-radio",
      "explore-checkbox",
      "explore-slider",
    ]) {
      expect(fireEvent.keyDown(screen.getByTestId(id), { key: " " }), `${id} Space`).toBe(true);
      expect(tickReplayStateOf().kind).toBe("idle");
    }

    expect(fireEvent.keyDown(screen.getByTestId("explore-toolbar"), { key: " " })).toBe(false);
    expect(tickReplayStateOf().kind).toBe("tick");

    view.unmount();
    view.client.clear();
  });

  test("ExploreReplayHost는 재생할 수 없는 끊긴 시각에서는 Space를 삼키지 않는다", async () => {
    stubReplayApis([[540, 544], [550, 560]]);
    const chart = prepareWorkspaceLayout();
    const key = keyOfCell(chart.id);
    useReplayStore.getState().open(key, chart.id, SYMBOL);
    const gapBarStart = BAR_START + 5 * 60;
    useReplayStore.getState().point(key, {
      symbol: SYMBOL,
      bar: { start: gapBarStart, end: gapBarStart + 60, period: "1m" },
      close: 71_000,
    });
    useSelectionStore.setState({ activeCell: chart.id });

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <div role="toolbar" data-testid="explore-toolbar" tabIndex={-1} />
      </>,
    );
    await waitFor(() => {
      const queries = view.client.getQueryCache().getAll();
      expect(queries.some((q) => q.state.status === "success" && JSON.stringify(q.queryKey).includes("meta"))).toBe(true);
    });

    expect(fireEvent.keyDown(screen.getByTestId("explore-toolbar"), { key: " " })).toBe(true);
    expect(tickReplayStateOf().kind).toBe("idle");

    view.unmount();
    view.client.clear();
  });

  test("M과 위·아래 화살표는 탐색·틱 복기 모두에서 방식과 배속을 바꾸고 window 버블 단축키보다 먼저 처리된다", async () => {
    stubReplayApis();
    const chart = prepareWorkspaceLayout();
    const windowMHandler = vi.fn((event: KeyboardEvent) => {
      if (!event.defaultPrevented && event.code === "KeyM") {
        useLayoutStore.getState().setPeriod(chart.id, "M");
      }
    });
    window.addEventListener("keydown", windowMHandler);

    try {
      const key = keyOfCell(chart.id);
      useReplayStore.getState().open(key, chart.id, SYMBOL);
      useSelectionStore.setState({ activeCell: chart.id });
      const exploreView = renderOnChart(
        <>
          <TickReplayHost />
          <div role="toolbar" data-testid="explore-toolbar" tabIndex={-1} />
          <div role="slider" aria-valuenow={0} tabIndex={0} data-testid="explore-slider" />
        </>,
      );

            const exploreBar = screen.getByTestId("explore-toolbar");
      expect(fireEvent.keyDown(exploreBar, { key: "ArrowUp" })).toBe(false);
      expect(prefsOf(key).timeSpeed).toBe(2);
      expect(fireEvent.keyDown(exploreBar, { key: "ArrowDown" })).toBe(false);
      expect(prefsOf(key).timeSpeed).toBe(1);
      expect(fireEvent.keyDown(screen.getByTestId("explore-slider"), { key: "ArrowUp" })).toBe(true);
      expect(prefsOf(key).timeSpeed).toBe(1);

      expect(fireEvent.keyDown(exploreBar, { key: "m", code: "KeyM" })).toBe(false);
      expect(prefsOf(key).kind).toBe("tick");
      expect(chartWindows(useLayoutStore.getState().layout)[0]?.period).toBe("1m");

      exploreView.unmount();
      exploreView.client.clear();

      resetReplayStores();
      const fake = startActiveReplayWithFakeEngine(chart.id);
      const tickView = renderOnChart(
        <>
          <TickReplayHost />
          <div role="toolbar" data-testid="tick-toolbar" tabIndex={-1} />
        </>,
      );

      const tickBar = screen.getByTestId("tick-toolbar");
      expect(fireEvent.keyDown(tickBar, { key: "m", code: "KeyM" })).toBe(false);
      expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "tick", rateHz: 5, filter: "all" });
      expect(chartWindows(useLayoutStore.getState().layout)[0]?.period).toBe("1m");

      expect(fireEvent.keyDown(tickBar, { key: "ArrowUp" })).toBe(false);
      expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "tick", rateHz: 15, filter: "all" });
      expect(fireEvent.keyDown(tickBar, { key: "ArrowDown" })).toBe(false);
      expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "tick", rateHz: 5, filter: "all" });

      tickView.unmount();
      tickView.client.clear();
    } finally {
      window.removeEventListener("keydown", windowMHandler);
    }
  });

  test("목록 활성 창(관심종목·순위), 표준 ARIA 위젯, Shift+KeyM에서는 복기 단축키가 가로채지 않는다", () => {
    stubReplayApis();
    const chart = prepareWorkspaceLayout();
    const fake = startActiveReplayWithFakeEngine(chart.id);
    const key = fake.key;
    const watchId = windowId("watch-0");
    const rankingId = windowId("ranking");
    const unregisterWatch = registerListWindow(watchId);
    const unregisterRanking = registerListWindow(rankingId);

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <div role="toolbar" data-testid="tick-toolbar" tabIndex={-1} />
        <div role="combobox" tabIndex={0} data-testid="aria-combobox" />
        <div role="listbox" tabIndex={0} data-testid="aria-listbox" />
        <div role="option" tabIndex={0} data-testid="aria-option" />
        <div role="spinbutton" tabIndex={0} data-testid="aria-spinbutton" />
        <div role="menuitem" tabIndex={0} data-testid="aria-menuitem" />
        <div role="menuitemradio" tabIndex={0} data-testid="aria-menuitemradio" />
        <div role="treeitem" tabIndex={0} data-testid="aria-treeitem" />
        <div role="separator" tabIndex={0} data-testid="aria-separator" />
      </>,
    );

    try {
      const tickBar = screen.getByTestId("tick-toolbar");
      expect(fireEvent.keyDown(tickBar, { key: "M", code: "KeyM", shiftKey: true })).toBe(true);
      expect(prefsOf(key).kind).toBe("time");
      expect(fake.setMode).not.toHaveBeenCalled();

      touchWindow(watchId);
      expect(fireEvent.keyDown(tickBar, { key: "ArrowDown" })).toBe(true);
      expect(fireEvent.keyDown(tickBar, { key: "ArrowUp" })).toBe(true);
      expect(prefsOf(key).timeSpeed).toBe(1);
      expect(fake.setMode).not.toHaveBeenCalled();

      touchWindow(rankingId);
      expect(fireEvent.keyDown(tickBar, { key: "ArrowDown" })).toBe(true);
      expect(fireEvent.keyDown(tickBar, { key: "ArrowUp" })).toBe(true);
      expect(prefsOf(key).timeSpeed).toBe(1);
      expect(fake.setMode).not.toHaveBeenCalled();

      touchWindow(watchId);
      useLayoutStore.setState((state) => ({
        ...state,
        layout: {
          ...state.layout,
          windows: state.layout.windows.map((w) => (w.id === chart.id || w.id === watchId ? { ...w, link: "a" as const } : w))
            .concat(state.layout.windows.some((w) => w.id === watchId) ? [] : [{ id: watchId, kind: "watchlist", link: "a" }]),
        },
      }));
      touchWindow(chart.id);
      expect(fireEvent.keyDown(tickBar, { key: "ArrowUp" })).toBe(false);
      expect(prefsOf(key).timeSpeed).toBeGreaterThan(1);
      useReplayStore.getState().stepPlaybackSpeed(key, -1);
      fake.setMode.mockClear();
      resetActiveWindow();

      for (const id of [
        "aria-combobox",
        "aria-listbox",
        "aria-option",
        "aria-spinbutton",
        "aria-menuitem",
        "aria-menuitemradio",
        "aria-treeitem",
        "aria-separator",
      ]) {
        const el = screen.getByTestId(id);
        expect(fireEvent.keyDown(el, { key: "ArrowDown" }), `${id} ArrowDown`).toBe(true);
        expect(fireEvent.keyDown(el, { key: "ArrowUp" }), `${id} ArrowUp`).toBe(true);
      }
      for (const id of ["aria-combobox", "aria-option", "aria-menuitem", "aria-menuitemradio", "aria-treeitem"]) {
        expect(fireEvent.keyDown(screen.getByTestId(id), { key: " " }), `${id} Space`).toBe(true);
      }
      expect(fake.setMode).not.toHaveBeenCalled();
      expect(fake.togglePlay).not.toHaveBeenCalled();
    } finally {
      unregisterWatch();
      unregisterRanking();
      view.unmount();
      view.client.clear();
    }
  });

  test("F25: 폰 비종목 탭에서는 데스크톱 차트로 폴백해 Space/Escape를 가로채거나 틱 복기를 시작하지 않는다", () => {
    stubReplayApis();
    const chart = prepareWorkspaceLayout();
    useUiStore.getState().setBookReplay(true);
    useSelectionStore.setState({ activeCell: chart.id });
    const unregisterPhone = registerPhoneSurface({
      openStock: vi.fn(),
      openScreener: vi.fn(),
    });
    const view = renderOnChart(
      <>
        <TickReplayHost />
        <div data-testid="phone-home-area" tabIndex={-1} />
      </>,
    );
    try {
      const area = screen.getByTestId("phone-home-area");
      expect(fireEvent.keyDown(area, { key: " " })).toBe(true);
      expect(fireEvent.keyDown(area, { key: "Escape" })).toBe(true);
      expect(tickReplayStateOf().kind).toBe("idle");
      expect(useReplayStore.getState().replays.size).toBe(0);
      expect(useUiStore.getState().prefs.bookReplay).toBe(true);
    } finally {
      unregisterPhone();
      view.unmount();
      view.client.clear();
    }
  });

  test("F19: TickReplayHost는 활성 틱 복기의 setControl·setLoad 갱신마다 재렌더되지 않는다", () => {
    stubReplayApis();
    const chart = prepareWorkspaceLayout();
    const fake = startActiveReplayWithFakeEngine(chart.id);
    const onRender = vi.fn();

    const view = renderOnChart(
      <Profiler id="tick-replay-host" onRender={onRender}>
        <TickReplayHost />
      </Profiler>,
    );
    try {
      const rendersAfterMount = onRender.mock.calls.length;
      act(() => {
        useReplayStore.getState().setControl(fake.key, fake.runId, {
          playing: true,
          buffering: false,
          mode: { kind: "time", speed: 1, skipIdleMs: null },
          activeSecond: 9 * 3600 + 2 * 60 + 1,
          loadedSpanCount: 1,
        });
        useReplayStore.getState().setControl(fake.key, fake.runId, {
          playing: true,
          buffering: false,
          mode: { kind: "time", speed: 1, skipIdleMs: null },
          activeSecond: 9 * 3600 + 2 * 60 + 2,
          loadedSpanCount: 1,
        });
        useReplayStore.getState().setLoad(fake.key, fake.runId, {
          kind: "error",
          message: "복기 호가를 불러오지 못했습니다",
        });
      });
      expect(onRender.mock.calls.length).toBe(rendersAfterMount);
    } finally {
      view.unmount();
      view.client.clear();
    }
  });
});

describe("TickReplayHost 그룹별 키보드 라우팅", () => {
  function prepareTwoGroupCharts() {
    const first = chartWindows(useLayoutStore.getState().layout)[0];
    if (!first) throw new Error("차트 창이 없습니다");
    const secondId = useLayoutStore.getState().addChart(first.id, null);
    if (secondId === null) throw new Error("차트를 추가하지 못했습니다");
    const second = { id: secondId };
    const layoutStore = useLayoutStore.getState();
    layoutStore.setSymbol(first.id, { code: SYMBOL });
    layoutStore.setSymbol(second.id, { code: SYMBOL });
    layoutStore.setPeriod(first.id, "1m");
    layoutStore.setPeriod(second.id, "1m");
    layoutStore.setLink(first.id, "a", first.id);
    layoutStore.setLink(second.id, "b", second.id);
    return { first: first.id, second: second.id };
  }

  test("두 그룹이 모두 틱 복기 중이어도 키는 활성 차트의 그룹 엔진에만 간다", () => {
    stubReplayApis();
    const { first, second } = prepareTwoGroupCharts();
    const groupA = startActiveReplayWithFakeEngine(first);
    const groupB = startActiveReplayWithFakeEngine(second);
    useSelectionStore.setState({ activeCell: first });
    expect(groupA.key).toBe("link:a");
    expect(groupB.key).toBe("link:b");

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <div data-testid="canvas-area" tabIndex={-1} />
      </>,
    );
    try {
      const canvas = screen.getByTestId("canvas-area");
      expect(fireEvent.keyDown(canvas, { key: " " })).toBe(false);
      expect(groupA.togglePlay).toHaveBeenCalledTimes(1);
      expect(groupB.togglePlay).not.toHaveBeenCalled();

      act(() => {
        useSelectionStore.setState({ activeCell: second });
      });
      fireEvent.keyDown(canvas, { key: "ArrowRight" });
      expect(groupB.stepTick).toHaveBeenCalledWith(1);
      expect(groupA.stepTick).not.toHaveBeenCalled();

      fireEvent.keyDown(canvas, { key: "ArrowUp" });
      expect(prefsOf("link:b").timeSpeed).toBe(2);
      expect(prefsOf("link:a").timeSpeed).toBe(1);
      expect(groupB.setMode).toHaveBeenLastCalledWith({ kind: "time", speed: 2, skipIdleMs: null });
      expect(groupA.setMode).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      view.client.clear();
    }
  });

  test("Escape는 활성 차트의 그룹만 닫고 다른 그룹의 엔진은 dispose하지 않는다", () => {
    stubReplayApis();
    const { first, second } = prepareTwoGroupCharts();
    const groupA = startActiveReplayWithFakeEngine(first);
    const groupB = startActiveReplayWithFakeEngine(second);
    useSelectionStore.setState({ activeCell: first });

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <div data-testid="canvas-area" tabIndex={-1} />
      </>,
    );
    try {
      const canvas = screen.getByTestId("canvas-area");
      fireEvent.keyDown(canvas, { key: "Escape" });
      expect(useReplayStore.getState().replays.has("link:a")).toBe(false);
      expect(useReplayStore.getState().replays.has("link:b")).toBe(true);
      expect(groupA.dispose).toHaveBeenCalledTimes(1);
      expect(groupB.dispose).not.toHaveBeenCalled();

      fireEvent.keyDown(canvas, { key: " " });
      expect(groupA.togglePlay).not.toHaveBeenCalled();
      expect(groupB.togglePlay).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      view.client.clear();
    }
  });

  test("복기가 없는 연동 끈 차트가 활성이면 색 그룹의 복기는 키를 받지 않는다", () => {
    stubReplayApis();
    const { first, second } = prepareTwoGroupCharts();
    const groupA = startActiveReplayWithFakeEngine(first);
    expect(second).not.toBe(first);
    const unlinked = useLayoutStore.getState().addChart(first, null);
    if (unlinked === null) throw new Error("차트를 추가하지 못했습니다");
    useLayoutStore.getState().setLink(unlinked, null, unlinked);
    useSelectionStore.setState({ activeCell: unlinked });

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <div data-testid="canvas-area" tabIndex={-1} />
      </>,
    );
    try {
      const canvas = screen.getByTestId("canvas-area");
      expect(fireEvent.keyDown(canvas, { key: " " })).toBe(true);
      expect(fireEvent.keyDown(canvas, { key: "Escape" })).toBe(true);
      expect(groupA.togglePlay).not.toHaveBeenCalled();
      expect(useReplayStore.getState().replays.has("link:a")).toBe(true);
    } finally {
      view.unmount();
      view.client.clear();
    }
  });

  test("그룹 종목과 다른 종목으로 고정한 차트가 활성 창이면 단축키가 그룹 복기를 끄거나 제어하지 않고, 고정 해제·연동 해제 뒤 다시 동작한다", () => {
    const HYNIX: SymbolCode = "000660";
    stubReplayApis();
    const { first, second } = prepareTwoGroupCharts();
    const layoutStore = useLayoutStore.getState();
    layoutStore.setLink(second, "a", first);
    layoutStore.setSymbol(second, { code: SYMBOL });
    layoutStore.toggleWindowLock(second, first);
    layoutStore.setSymbol(first, { code: HYNIX });
    useLayoutStore.setState({ groupSymbols: { a: HYNIX } });

    const groupA = startActiveReplayWithFakeEngine(first, HYNIX);
    useSelectionStore.setState({ activeCell: second });

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <div data-testid="canvas-area" tabIndex={-1} />
      </>,
    );
    try {
      const canvas = screen.getByTestId("canvas-area");
      expect(fireEvent.keyDown(canvas, { key: " " })).toBe(true);
      expect(fireEvent.keyDown(canvas, { key: "m", code: "KeyM" })).toBe(true);
      expect(fireEvent.keyDown(canvas, { key: "ArrowUp" })).toBe(true);
      expect(fireEvent.keyDown(canvas, { key: "ArrowDown" })).toBe(true);
      expect(fireEvent.keyDown(canvas, { key: "ArrowLeft" })).toBe(true);
      expect(fireEvent.keyDown(canvas, { key: "ArrowRight" })).toBe(true);
      expect(fireEvent.keyDown(canvas, { key: "ArrowRight", shiftKey: true })).toBe(true);
      expect(fireEvent.keyDown(canvas, { key: "Escape" })).toBe(true);

      expect(groupA.togglePlay).not.toHaveBeenCalled();
      expect(groupA.stepTick).not.toHaveBeenCalled();
      expect(groupA.stepSec).not.toHaveBeenCalled();
      expect(groupA.setMode).not.toHaveBeenCalled();
      expect(groupA.dispose).not.toHaveBeenCalled();
      expect(prefsOf("link:a").kind).toBe("time");
      expect(prefsOf("link:a").timeSpeed).toBe(1);
      expect(useReplayStore.getState().replays.has("link:a")).toBe(true);

      act(() => {
        useLayoutStore.getState().toggleWindowLock(second, first);
      });
      expect(fireEvent.keyDown(canvas, { key: " " })).toBe(false);
      expect(groupA.togglePlay).toHaveBeenCalledTimes(1);
      expect(fireEvent.keyDown(canvas, { key: "m", code: "KeyM" })).toBe(false);
      expect(prefsOf("link:a").kind).toBe("tick");
      expect(fireEvent.keyDown(canvas, { key: "ArrowUp" })).toBe(false);
      expect(fireEvent.keyDown(canvas, { key: "ArrowRight" })).toBe(false);
      expect(groupA.stepTick).toHaveBeenCalledWith(1);

      act(() => {
        useLayoutStore.getState().setWindowSymbol(second, { code: SYMBOL });
      });
      expect(fireEvent.keyDown(canvas, { key: " " })).toBe(true);
      expect(groupA.togglePlay).toHaveBeenCalledTimes(1);

      act(() => {
        useLayoutStore.getState().setLink(second, null, first);
      });
      let unlinkedReplay!: ReturnType<typeof startActiveReplayWithFakeEngine>;
      act(() => {
        unlinkedReplay = startActiveReplayWithFakeEngine(second, SYMBOL);
        useSelectionStore.setState({ activeCell: second });
      });

      expect(fireEvent.keyDown(canvas, { key: " " })).toBe(false);
      expect(unlinkedReplay.togglePlay).toHaveBeenCalledTimes(1);
      expect(groupA.togglePlay).toHaveBeenCalledTimes(1);
      expect(fireEvent.keyDown(canvas, { key: "Escape" })).toBe(false);
      expect(useReplayStore.getState().replays.has(unlinkedReplay.key)).toBe(false);
      expect(useReplayStore.getState().replays.has("link:a")).toBe(true);
    } finally {
      view.unmount();
      view.client.clear();
    }
  });

  test("탐색 복기 중에도 고정 불일치 차트가 활성 창이면 Esc·Space·M·화살표가 그룹 복기를 건드리지 않는다", () => {
    const HYNIX: SymbolCode = "000660";
    stubReplayApis();
    const { first, second } = prepareTwoGroupCharts();
    const layoutStore = useLayoutStore.getState();
    layoutStore.setLink(second, "a", first);
    layoutStore.setSymbol(second, { code: SYMBOL });
    layoutStore.toggleWindowLock(second, first);
    layoutStore.setSymbol(first, { code: HYNIX });
    useLayoutStore.setState({ groupSymbols: { a: HYNIX } });

    useReplayStore.getState().open("link:a", first, HYNIX);
    useSelectionStore.setState({ activeCell: second });

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <div data-testid="canvas-area" tabIndex={-1} />
      </>,
    );
    try {
      const canvas = screen.getByTestId("canvas-area");
      expect(fireEvent.keyDown(canvas, { key: "m", code: "KeyM" })).toBe(true);
      expect(fireEvent.keyDown(canvas, { key: "ArrowUp" })).toBe(true);
      expect(fireEvent.keyDown(canvas, { key: " " })).toBe(true);
      expect(fireEvent.keyDown(canvas, { key: "Escape" })).toBe(true);

      const replay = useReplayStore.getState().replays.get("link:a");
      expect(replay?.phase.kind).toBe("explore");
      expect(replay?.prefs.kind).toBe("time");
      expect(replay?.prefs.timeSpeed).toBe(1);
    } finally {
      view.unmount();
      view.client.clear();
    }
  });
});

describe("TickReplayHost 스페이스 규칙", () => {
  function setPausedControl(fake: ReturnType<typeof startActiveReplayWithFakeEngine>, activeSecond: number, playing: boolean) {
    act(() => {
      useReplayStore.getState().setControl(fake.key, fake.runId, {
        playing,
        buffering: false,
        mode: { kind: "time", speed: 1, skipIdleMs: null },
        activeSecond,
        loadedSpanCount: 1,
      });
    });
  }

  async function waitForMeta(view: ReturnType<typeof renderOnChart>) {
    await waitFor(() => {
      const queries = view.client.getQueryCache().getAll();
      expect(queries.some((q) => q.state.status === "success" && JSON.stringify(q.queryKey).includes("meta"))).toBe(true);
    });
  }

  test("틱 복기가 멈춘 채 자료 끊김 시각이면 Space가 재생을 시작하지 않고 재생 중이면 멈춘다", async () => {
    stubReplayApis([[540, 544], [550, 560]], false);
    const chart = prepareWorkspaceLayout();
    const fake = startActiveReplayWithFakeEngine(chart.id);
    setPausedControl(fake, 9 * 3600 + 7 * 60, false);

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <ChartReplayBar replayKey={fake.key} />
        <div data-testid="canvas-area" tabIndex={-1} />
      </>,
    );
    try {
      await waitForMeta(view);
      await waitFor(() => expect((screen.getByTestId("tick-replay-play") as HTMLButtonElement).disabled).toBe(true));
      fireEvent.keyDown(screen.getByTestId("canvas-area"), { key: " " });
      expect(fake.togglePlay).not.toHaveBeenCalled();

      setPausedControl(fake, 9 * 3600 + 7 * 60, true);
      fireEvent.keyDown(screen.getByTestId("canvas-area"), { key: " " });
      expect(fake.togglePlay).toHaveBeenCalledTimes(1);

      setPausedControl(fake, 9 * 3600 + 2 * 60, false);
      fireEvent.keyDown(screen.getByTestId("canvas-area"), { key: " " });
      expect(fake.togglePlay).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
      view.client.clear();
    }
  });

  test("타임라인을 눌러도 포커스를 가져가지 않아 이어서 Space는 재생, 오른쪽 화살표는 한 틱 이동이다", async () => {
    stubReplayApis();
    const chart = prepareWorkspaceLayout();
    const fake = startActiveReplayWithFakeEngine(chart.id);

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <ChartReplayBar replayKey={fake.key} />
      </>,
    );
    try {
      const timeline = await screen.findByTestId("tick-replay-scrubber");
      timeline.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 20, width: 400, height: 20, x: 0, y: 0, toJSON: () => ({}) });
      expect(fireEvent.pointerDown(timeline, { clientX: 100, button: 0, pointerId: 1 })).toBe(false);
      expect(fireEvent.mouseDown(timeline, { button: 0 })).toBe(false);
      expect(fake.seekSec).toHaveBeenCalledTimes(1);
      expect(document.activeElement).not.toBe(timeline);

      const target = document.activeElement ?? document.body;
      expect(fireEvent.keyDown(target, { key: " " })).toBe(false);
      expect(fake.togglePlay).toHaveBeenCalledTimes(1);
      expect(fireEvent.keyDown(target, { key: "ArrowRight" })).toBe(false);
      expect(fake.stepTick).toHaveBeenCalledWith(1);
      expect(fake.stepSec).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      view.client.clear();
    }
  });

  test("휴대폰 탐색 복기의 Space는 예전 규칙대로 봉 시작에서 수집일이면 끊김과 상관없이 틱 재생을 시작한다", async () => {
    stubReplayApis([[540, 544], [550, 560]]);
    const phoneCell = windowId("phone-chart");
    const unregisterSurface = registerPhoneSurface({ openStock: vi.fn(), openScreener: vi.fn() });
    const unregisterChart = registerPhoneChart({
      snapshot: { cellId: phoneCell, symbol: SYMBOL, period: "5m", scale: "normal" },
      setPeriod: vi.fn(),
      setScale: vi.fn(),
      openIndicators: vi.fn(),
    });
    const barStart = Date.parse("2026-11-25T09:05:00+09:00") / 1000;
    useReplayStore.getState().open("phone", phoneCell, SYMBOL);
    useReplayStore.getState().point("phone", {
      symbol: SYMBOL,
      bar: { start: barStart, end: barStart + 300, period: "5m" },
      close: 71_000,
    });

    const view = renderOnChart(
      <>
        <TickReplayHost />
        <div data-testid="phone-area" tabIndex={-1} />
      </>,
    );
    try {
      await waitFor(() => {
        const queries = view.client.getQueryCache().getAll();
        expect(queries.some((q) => q.state.status === "success" && JSON.stringify(q.queryKey).includes("days"))).toBe(true);
      });
      await waitFor(() => {
        expect(fireEvent.keyDown(screen.getByTestId("phone-area"), { key: " " })).toBe(false);
        expect(tickReplayStateOf("phone").kind).toBe("tick");
      });
      const state = tickReplayStateOf("phone");
      if (state.kind === "tick") {
        expect(state.target).toEqual({ date: DATE, start: { kind: "atSec", sec: 9 * 3600 + 5 * 60 }, autoPlay: true });
      }
    } finally {
      view.unmount();
      view.client.clear();
      unregisterChart();
      unregisterSurface();
    }
  });
});
