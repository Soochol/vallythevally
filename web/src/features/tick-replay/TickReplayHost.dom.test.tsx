// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { windowId } from "../../layout/kinds";
import { registerListWindow, resetActiveWindow, touchWindow } from "../../stores/activeWindow";
import { useBookReplayStore } from "../../stores/bookReplay";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useServerClock } from "../../stores/serverClock";
import {
  DEFAULT_PLAYBACK_PREFS,
  useTickReplayStore,
} from "../../stores/tickReplay";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import type { PlaybackMode, ReplayEngine } from "../replay-core/replayEngine";
import type { ReplaySession } from "../replay-core/replayModel";
import { registerPhoneSurface } from "../surface/surfacePort";
import { TickReplayHost } from "./TickReplayHost";

const SYMBOL = "005930" as SymbolCode;
const DATE = "20261125";
const BAR_START = Date.parse("2026-11-25T09:02:00+09:00") / 1000;

function makeFakeEngine() {
  const togglePlay = vi.fn();
  const stepTick = vi.fn<(delta: number) => void>();
  const stepSec = vi.fn<(delta: number) => void>();
  const setMode = vi.fn<(mode: PlaybackMode) => void>();
  const dispose = vi.fn();
  const engine = {
    togglePlay,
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
  return { engine, togglePlay, stepTick, stepSec, setMode, dispose };
}

function stubReplayApis() {
  return stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") {
      return { body: { available: true } };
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
          covered: [[540, 545]],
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

function startActiveReplayWithFakeEngine(cellId = windowId("cell-0")) {
  const fake = makeFakeEngine();
  const runId = useTickReplayStore.getState().start({
    cellId,
    symbol: SYMBOL,
    link: "a",
    date: DATE,
    start: { kind: "atSec", sec: 9 * 3600 + 2 * 60 },
    autoPlay: false,
  });
  useTickReplayStore.getState().attachEngine(runId, {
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
  return { runId, ...fake };
}

resetDomAfterEach();

beforeEach(() => {
  resetActiveWindow();
  useTickReplayStore.getState().stop();
  useTickReplayStore.setState({ playbackPrefs: DEFAULT_PLAYBACK_PREFS });
  useBookReplayStore.getState().clear();
  useUiStore.getState().setBookReplay(false);
  useSelectionStore.setState({ dialog: null });
});

afterEach(() => {
  resetActiveWindow();
  useTickReplayStore.getState().stop();
  useTickReplayStore.setState({ playbackPrefs: DEFAULT_PLAYBACK_PREFS });
  useBookReplayStore.getState().clear();
  useUiStore.getState().setBookReplay(false);
  useServerClock.setState({ serverTimeOrigin: null });
});

describe("TickReplayHost 키보드·오버레이 가드", () => {
  test("ActiveTickReplayHost는 인터랙티브 컨트롤의 Space와 ARIA 위젯의 좌우 화살표를 가로채지 않는다", () => {
    stubReplayApis();
    const chart = prepareWorkspaceLayout();
    const fake = startActiveReplayWithFakeEngine(chart.id);
    const customButtonArrow = vi.fn();

    const view = renderWithProviders(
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

    const view = renderWithProviders(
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
    expect(useTickReplayStore.getState().state.kind).toBe("active");

    const wizardDialog = document.createElement("div");
    wizardDialog.setAttribute("role", "dialog");
    document.body.appendChild(wizardDialog);
    fireEvent.keyDown(canvas, { key: "Escape" });
    fireEvent.keyDown(canvas, { key: " " });
    expect(useTickReplayStore.getState().state.kind).toBe("active");
    expect(fake.togglePlay).not.toHaveBeenCalled();
    wizardDialog.remove();

    fireEvent.keyDown(canvas, { key: "Escape" });
    expect(useTickReplayStore.getState().state.kind).toBe("idle");

    view.unmount();
    view.client.clear();
  });

  test("ExploreReplayHost는 인터랙티브 컨트롤의 Space를 가로채지 않고 비인터랙티브 영역에서만 틱 재생을 시작한다", async () => {
    stubReplayApis();
    const chart = prepareWorkspaceLayout();
    useUiStore.getState().setBookReplay(true);
    useBookReplayStore.getState().setHovered({
      cellId: chart.id,
      symbol: SYMBOL,
      bar: { start: BAR_START, end: BAR_START + 60, period: "1m" },
      close: 71_000,
    });

    const view = renderWithProviders(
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
      expect(useTickReplayStore.getState().state.kind).toBe("idle");
    }

    expect(fireEvent.keyDown(screen.getByTestId("explore-toolbar"), { key: " " })).toBe(false);
    expect(useTickReplayStore.getState().state.kind).toBe("active");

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
      useUiStore.getState().setBookReplay(true);
      const exploreView = renderWithProviders(
        <>
          <TickReplayHost />
          <div role="toolbar" data-testid="explore-toolbar" tabIndex={-1} />
          <div role="slider" aria-valuenow={0} tabIndex={0} data-testid="explore-slider" />
        </>,
      );

      await waitFor(() => {
        const queries = exploreView.client.getQueryCache().getAll();
        expect(queries.some((q) => q.state.status === "success" && JSON.stringify(q.queryKey).includes("access"))).toBe(true);
      });

      const exploreBar = screen.getByTestId("explore-toolbar");
      expect(fireEvent.keyDown(exploreBar, { key: "ArrowUp" })).toBe(false);
      expect(useTickReplayStore.getState().playbackPrefs.timeSpeed).toBe(2);
      expect(fireEvent.keyDown(exploreBar, { key: "ArrowDown" })).toBe(false);
      expect(useTickReplayStore.getState().playbackPrefs.timeSpeed).toBe(1);
      expect(fireEvent.keyDown(screen.getByTestId("explore-slider"), { key: "ArrowUp" })).toBe(true);
      expect(useTickReplayStore.getState().playbackPrefs.timeSpeed).toBe(1);

      expect(fireEvent.keyDown(exploreBar, { key: "m", code: "KeyM" })).toBe(false);
      expect(useTickReplayStore.getState().playbackPrefs.kind).toBe("tick");
      expect(chartWindows(useLayoutStore.getState().layout)[0]?.period).toBe("1m");

      exploreView.unmount();
      exploreView.client.clear();

      useTickReplayStore.setState({ playbackPrefs: DEFAULT_PLAYBACK_PREFS });
      const fake = startActiveReplayWithFakeEngine(chart.id);
      const tickView = renderWithProviders(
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
    const watchId = windowId("watch-0");
    const rankingId = windowId("ranking");
    const unregisterWatch = registerListWindow(watchId);
    const unregisterRanking = registerListWindow(rankingId);

    const view = renderWithProviders(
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
      expect(useTickReplayStore.getState().playbackPrefs.kind).toBe("time");
      expect(fake.setMode).not.toHaveBeenCalled();

      touchWindow(watchId);
      expect(fireEvent.keyDown(tickBar, { key: "ArrowDown" })).toBe(true);
      expect(fireEvent.keyDown(tickBar, { key: "ArrowUp" })).toBe(true);
      expect(useTickReplayStore.getState().playbackPrefs.timeSpeed).toBe(1);
      expect(fake.setMode).not.toHaveBeenCalled();

      touchWindow(rankingId);
      expect(fireEvent.keyDown(tickBar, { key: "ArrowDown" })).toBe(true);
      expect(fireEvent.keyDown(tickBar, { key: "ArrowUp" })).toBe(true);
      expect(useTickReplayStore.getState().playbackPrefs.timeSpeed).toBe(1);
      expect(fake.setMode).not.toHaveBeenCalled();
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
    useBookReplayStore.getState().point(
      "005930",
      {
        start: Math.floor(Date.parse("2026-11-09T09:10:00+09:00") / 1000),
        end: Math.floor(Date.parse("2026-11-09T09:15:00+09:00") / 1000),
        period: "5m",
      },
      70_000,
      chart.id,
    );
    const unregisterPhone = registerPhoneSurface({
      openStock: vi.fn(),
      openScreener: vi.fn(),
    });
    const view = renderWithProviders(
      <>
        <TickReplayHost />
        <div data-testid="phone-home-area" tabIndex={-1} />
      </>,
    );
    try {
      const area = screen.getByTestId("phone-home-area");
      expect(fireEvent.keyDown(area, { key: " " })).toBe(true);
      expect(fireEvent.keyDown(area, { key: "Escape" })).toBe(true);
      expect(useTickReplayStore.getState().state.kind).toBe("idle");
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

    const view = renderWithProviders(
      <Profiler id="tick-replay-host" onRender={onRender}>
        <TickReplayHost />
      </Profiler>,
    );
    try {
      const rendersAfterMount = onRender.mock.calls.length;
      act(() => {
        useTickReplayStore.getState().setControl(fake.runId, {
          playing: true,
          buffering: false,
          mode: { kind: "time", speed: 1, skipIdleMs: null },
          activeSecond: 9 * 3600 + 2 * 60 + 1,
          loadedSpanCount: 1,
        });
        useTickReplayStore.getState().setControl(fake.runId, {
          playing: true,
          buffering: false,
          mode: { kind: "time", speed: 1, skipIdleMs: null },
          activeSecond: 9 * 3600 + 2 * 60 + 2,
          loadedSpanCount: 1,
        });
        useTickReplayStore.getState().setLoad(fake.runId, {
          kind: "error",
          message: "수집 호가를 불러오지 못했습니다",
        });
      });
      expect(onRender.mock.calls.length).toBe(rendersAfterMount);
    } finally {
      view.unmount();
      view.client.clear();
    }
  });
});
