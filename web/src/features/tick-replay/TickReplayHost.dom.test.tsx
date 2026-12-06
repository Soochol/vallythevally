// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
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
import { BookWindow } from "../book/BookWindow";
import { ProgramWindow } from "../program/ProgramWindow";
import type { PlaybackMode, ReplayEngine } from "../replay-core/replayEngine";
import type { ReplaySession } from "../replay-core/replayModel";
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

  test("ActiveTickReplayHost는 미수집 과거일에 edge를 담아 호가 창이 제목과 보조 줄을 함께 그린다", async () => {
    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) {
        return { body: { symbol: SYMBOL, days: [DATE] } };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
        return {
          body: {
            symbol: SYMBOL,
            date: "20261124",
            coverage: "day_not_collected",
            resolution: "tick",
            spanMinutes: 5,
            previousClose: null,
            covered: [],
            gapsMs: [],
            spans: [],
            minutes: [],
          },
        };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}`) {
        return { body: { code: SYMBOL, name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
      }
      return { body: {} };
    });

    useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-26T10:00:00+09:00") - performance.now() });
    const chart = prepareWorkspaceLayout();
    const bookId = useLayoutStore.getState().openWindow("book", undefined, { link: chart.link })!;
    useSelectionStore.setState({ activeCell: chart.id });
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: "20261124",
      start: { kind: "dayStart" },
      autoPlay: false,
    });

    const view = renderWithProviders(
      <>
        <TickReplayHost />
        <BookWindow id={bookId} />
      </>,
    );

    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind).toBe("active");
        if (state.kind !== "active") return;
        expect(state.load).toEqual({
          kind: "empty",
          reason: "이 날짜 이전 자료는 없습니다 · 11/25부터 있습니다",
          edge: {
            kind: "before_earliest",
            title: "이 날짜 이전 자료는 없습니다",
            detail: "11/25부터 있습니다",
          },
          programEdge: {
            kind: "before_earliest",
            title: "이 날짜 이전 자료는 없습니다",
            detail: "11/25부터 있습니다",
          },
        });
      });

      const bookWin = screen.getByTestId("book-window");
      expect(bookWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
      expect(bookWin.querySelector(".ui-state-body")?.textContent).toBe("11/25부터 있습니다");
    } finally {
      view.unmount();
      view.client.clear();
    }
  });

  test("ActiveTickReplayHost는 프로그램 창 edge 계산에서 archiveDays를 제외해 첫 프로그램 수집일과 중간 빈 날 힌트를 맞춘다", async () => {
    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) {
        return { body: { symbol: SYMBOL, days: ["20261102", "20261106"], archiveDays: ["20261102"] } };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
        return {
          body: {
            symbol: SYMBOL,
            date: call.url.searchParams.get("date") ?? "20261106",
            coverage: "day_not_collected",
            resolution: "tick",
            spanMinutes: 5,
            previousClose: null,
            covered: [],
            gapsMs: [],
            spans: [],
            minutes: [],
          },
        };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/program-trades`) {
        return { body: { symbol: SYMBOL, skippedRows: 0, points: [] } };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}`) {
        return { body: { code: SYMBOL, name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
      }
      return { body: {} };
    });

    useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-09T10:00:00+09:00") - performance.now() });
    const chart = prepareWorkspaceLayout();
    const bookId = useLayoutStore.getState().openWindow("book", undefined, { link: chart.link })!;
    const programId = useLayoutStore.getState().openWindow("program", undefined, { link: chart.link })!;
    useSelectionStore.setState({ activeCell: chart.id });

    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: "20261101",
      start: { kind: "dayStart" },
      autoPlay: false,
    });

    const beforeView = renderWithProviders(
      <>
        <TickReplayHost />
        <BookWindow id={bookId} />
        <ProgramWindow id={programId} />
      </>,
    );

    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "empty").toBe(true);
      });
      const bookWin = screen.getByTestId("book-window");
      const programWin = screen.getByTestId("program-window");
      expect(bookWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
      expect(bookWin.querySelector(".ui-state-body")?.textContent).toBe("11/02부터 있습니다");
      expect(programWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
      expect(programWin.querySelector(".ui-state-body")?.textContent).toBe("11/06부터 있습니다");
      expect(programWin.querySelector('[data-testid="replay-strip"]')?.textContent).toBe(
        "이 날짜 이전 자료는 없습니다 · 11/06부터 있습니다",
      );
    } finally {
      beforeView.unmount();
      beforeView.client.clear();
    }

    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: "20261104",
      start: { kind: "dayStart" },
      autoPlay: false,
    });

    const betweenView = renderWithProviders(
      <>
        <TickReplayHost />
        <BookWindow id={bookId} />
        <ProgramWindow id={programId} />
      </>,
    );

    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind === "active" && state.load.kind === "empty").toBe(true);
      });
      const bookWin = screen.getByTestId("book-window");
      const programWin = screen.getByTestId("program-window");
      expect(bookWin.querySelector(".ui-state-title")?.textContent).toBe("이 날은 자료가 없습니다");
      expect(bookWin.querySelector(".ui-state-body")).toBeNull();
      expect(programWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
      expect(programWin.querySelector(".ui-state-body")?.textContent).toBe("11/06부터 있습니다");
    } finally {
      betweenView.unmount();
      betweenView.client.clear();
    }
  });

  test("ActiveTickReplayHost는 target.date가 days에 없으면 fallback meta 실패보다 먼저 HistoryEdge로 판정한다", async () => {
    stubFetch((call) => {
      if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/days`) {
        return { body: { symbol: SYMBOL, days: [DATE] } };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}/book-replay/meta`) {
        return {
          status: 500,
          body: { error: { code: "internal", message: "fallback failed", reason: null, retryAt: null, manualActionRequired: false } },
        };
      }
      if (call.pathname === `/api/symbols/${SYMBOL}`) {
        return { body: { code: SYMBOL, name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
      }
      return { body: {} };
    });

    useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-26T10:00:00+09:00") - performance.now() });
    const chart = prepareWorkspaceLayout();
    const bookId = useLayoutStore.getState().openWindow("book", undefined, { link: chart.link })!;
    useSelectionStore.setState({ activeCell: chart.id });
    useTickReplayStore.getState().start({
      cellId: chart.id,
      symbol: SYMBOL,
      link: chart.link,
      date: "20261124",
      start: { kind: "dayStart" },
      autoPlay: false,
    });

    const view = renderWithProviders(
      <>
        <TickReplayHost />
        <BookWindow id={bookId} />
      </>,
    );

    try {
      await waitFor(() => {
        const state = useTickReplayStore.getState().state;
        expect(state.kind).toBe("active");
        if (state.kind !== "active") return;
        expect(state.load.kind).toBe("empty");
      });

      const state = useTickReplayStore.getState().state;
      expect(state.kind).toBe("active");
      if (state.kind === "active") {
        expect(state.load).toEqual({
          kind: "empty",
          reason: "이 날짜 이전 자료는 없습니다 · 11/25부터 있습니다",
          edge: {
            kind: "before_earliest",
            title: "이 날짜 이전 자료는 없습니다",
            detail: "11/25부터 있습니다",
          },
          programEdge: {
            kind: "before_earliest",
            title: "이 날짜 이전 자료는 없습니다",
            detail: "11/25부터 있습니다",
          },
        });
      }

      const bookWin = screen.getByTestId("book-window");
      expect(bookWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
      expect(bookWin.querySelector(".ui-state-body")?.textContent).toBe("11/25부터 있습니다");
    } finally {
      view.unmount();
      view.client.clear();
    }
  });
});
