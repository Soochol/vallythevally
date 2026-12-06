// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { windowId } from "../../layout/kinds";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useBookReplayStore } from "../../stores/bookReplay";
import {
  type ActiveTickReplayState,
  DEFAULT_PLAYBACK_PREFS,
  useTickReplayStore,
} from "../../stores/tickReplay";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { DEFAULT_SKIP_IDLE_MS, type PlaybackMode, type ReplayEngine, type ReplayEngineFrame } from "../replay-core/replayEngine";
import type { ReplaySession } from "../replay-core/replayModel";
import type { ExploreReplayTarget } from "../tick-replay/useExploreReplayTarget";
import { PhoneTickReplayScrubber } from "./PhoneReplayBar";
import { ReplayMorph, type ReplayToolbarMode } from "./ReplayMorph";
import { REPLAY_REASON } from "./replay";
import {
  hasActiveReplayOption,
  parseJumpClockSec,
  type ReplayBarState,
  sessionPillFor,
  speedChipLabel,
  tickScrubOverlayFor,
} from "./replayControls";
import { ReplayDesktopBar } from "./TickReplayToolbar";
import { useTickReplayScrubber } from "./useTickReplayScrubber";

function makeTarget(overrides: Partial<ExploreReplayTarget> = {}): ExploreReplayTarget {
  return {
    symbolName: "삼성전자",
    barSec: 9 * 3600 + 2 * 60,
    dateText: "11-25",
    canStartTick: true,
    startDisabledReason: "수집 데이터 없음",
    statusNote: undefined,
    startTick: vi.fn(),
    ...overrides,
  };
}

function makeFakeEngine(initialCursorMs = (9 * 3600 + 2 * 60 + 13) * 1_000) {
  const listeners = new Set<(frame: ReplayEngineFrame) => void>();
  let currentFrame = {
    cursorMs: initialCursorMs,
    playing: false,
    buffering: false,
    inGap: false,
    singlePrice: false,
  } as ReplayEngineFrame;
  const setMode = vi.fn<(mode: PlaybackMode) => void>();
  const togglePlay = vi.fn();
  const stepTick = vi.fn<(delta: number) => void>();
  const seekSec = vi.fn<(sec: number) => void>();
  const emitFrame = (patch: Partial<ReplayEngineFrame>) => {
    currentFrame = { ...currentFrame, ...patch };
    for (const listener of listeners) listener(currentFrame);
  };
  const engine = {
    subscribeFrame(listener: (f: ReplayEngineFrame) => void) {
      listeners.add(listener);
      listener(currentFrame);
      return () => {
        listeners.delete(listener);
      };
    },
    setMode,
    togglePlay,
    stepTick,
    seekSec,
    dispose: vi.fn(),
  } as unknown as ReplayEngine;
  return { engine, setMode, togglePlay, stepTick, seekSec, emitFrame };
}

function makeActiveTick(
  engine: ReplayEngine | null,
  overrides: Partial<ActiveTickReplayState> = {},
): ActiveTickReplayState {
  const session = {
    sessionStartSec: 8 * 3600,
    sessionEndSec: 20 * 3600,
  } as ReplaySession;
  return {
    kind: "active",
    runId: 1,
    target: {
      cellId: windowId("cell-0"),
      symbol: "005930" as SymbolCode,
      link: "a",
      date: "20261125",
      start: { kind: "atSec", sec: 9 * 3600 + 2 * 60 + 13 },
      autoPlay: false,
    },
    load: { kind: "ready" },
    session,
    engine,
    isArchive: false,
    control: {
      playing: false,
      buffering: false,
      mode: { kind: "time", speed: 1, skipIdleMs: null },
      activeSecond: 9 * 3600 + 2 * 60 + 13,
      loadedSpanCount: 1,
    },
    ...overrides,
  };
}

function renderDesktopBar(state: ReplayBarState, open = true) {
  const onSwitchToExplore = vi.fn();
  const onExit = vi.fn();
  const view = render(
    <div role="toolbar" aria-label="호가 복기 툴바">
      <ReplayDesktopBar
        state={state}
        open={open}
        onSwitchToExplore={onSwitchToExplore}
        onExit={onExit}
      />
    </div>,
  );
  return {
    ...view,
    onSwitchToExplore,
    onExit,
    rerenderState: (nextState: ReplayBarState, nextOpen = true) =>
      view.rerender(
        <div role="toolbar" aria-label="호가 복기 툴바">
          <ReplayDesktopBar
            state={nextState}
            open={nextOpen}
            onSwitchToExplore={onSwitchToExplore}
            onExit={onExit}
          />
        </div>,
      ),
  };
}

function renderMorph(mode: ReplayToolbarMode | null) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  const wrap = (nextMode: ReplayToolbarMode | null) => (
    <QueryClientProvider client={client}>
      <ReplayMorph mode={nextMode} />
    </QueryClientProvider>
  );
  const result = render(wrap(mode));
  return {
    ...result,
    rerenderMode: (nextMode: ReplayToolbarMode | null) => result.rerender(wrap(nextMode)),
  };
}

beforeEach(() => {
  installDomShims();
  useServerModeStore.setState({ kind: "public" });
  useUiStore.getState().setBookReplay(false);
  useBookReplayStore.getState().clear();
  useTickReplayStore.getState().stop();
  useTickReplayStore.setState({ playbackPrefs: DEFAULT_PLAYBACK_PREFS });
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

describe("TickReplayToolbar helpers", () => {
  test("sessionPillFor, speedChipLabel, parseJumpClockSec는 구간·방식·시각 점프를 정확히 처리한다", () => {
    expect(sessionPillFor(false, false, 15 * 3600 + 30 * 60, true)).toEqual({ kind: "ended", tone: "neutral", label: "끝" });
    expect(sessionPillFor(true, false, 9 * 3600)).toEqual({ kind: "gap", tone: "danger", label: "수집 끊김" });
    expect(sessionPillFor(false, true, 9 * 3600)).toEqual({ kind: "vi", tone: "warning", label: "단일가" });
    expect(sessionPillFor(false, false, 8 * 3600 + 30)).toEqual({ kind: "extended", tone: "neutral", label: "장전" });
    expect(sessionPillFor(false, false, 9 * 3600 + 30)).toEqual({ kind: "open", tone: "accent", label: "정규장" });
    expect(sessionPillFor(false, false, 16 * 3600)).toEqual({ kind: "extended", tone: "neutral", label: "장후" });

    expect(speedChipLabel({ kind: "time", speed: 0.5, skipIdleMs: null })).toBe("0.5x");
    expect(speedChipLabel({ kind: "time", speed: 5, skipIdleMs: null })).toBe("5x");
    expect(speedChipLabel({ kind: "tick", rateHz: 15, filter: "all" })).toBe("15틱/s");

    expect(hasActiveReplayOption(DEFAULT_PLAYBACK_PREFS)).toBe(false);
    expect(hasActiveReplayOption({ ...DEFAULT_PLAYBACK_PREFS, skipIdleMs: DEFAULT_SKIP_IDLE_MS })).toBe(true);
    expect(hasActiveReplayOption({ ...DEFAULT_PLAYBACK_PREFS, kind: "tick", tickFilter: "all" })).toBe(false);
    expect(hasActiveReplayOption({ ...DEFAULT_PLAYBACK_PREFS, kind: "tick", tickFilter: "trade" })).toBe(true);

    expect(parseJumpClockSec("09:15:30")).toBe(9 * 3600 + 15 * 60 + 30);
    expect(parseJumpClockSec("09:15")).toBe(9 * 3600 + 15 * 60);
    expect(parseJumpClockSec("091530")).toBe(9 * 3600 + 15 * 60 + 30);
    expect(parseJumpClockSec("25:00:00")).toBeNull();
    expect(parseJumpClockSec("abc")).toBeNull();
  });
});

describe("ReplayDesktopBar", () => {
  test("탐색 미선택·선택·수집 없음 상태에서 통합 툴바 골격과 오버레이·재생 버튼 상태를 바꾼다", () => {
    const unpicked = makeTarget({
      symbolName: null,
      barSec: null,
      dateText: null,
      canStartTick: false,
      startDisabledReason: "분봉 차트의 봉을 먼저 가리키세요",
    });
    const view = renderDesktopBar({ mode: "explore", target: unpicked });

    const playBtn = screen.getByTestId("tick-replay-play");
    expect(screen.getByTestId("replay-mode-explore").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("tick-replay-step-prev").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("tick-replay-step-next").hasAttribute("disabled")).toBe(true);
    expect(playBtn.hasAttribute("disabled")).toBe(true);
    expect(playBtn.getAttribute("aria-label")).toBe("여기서 틱 재생");
    expect(screen.getByTestId("tick-replay-clock").textContent).toBe("--:--:--");
    expect(screen.getByTestId("tick-replay-session").textContent).toBe("탐색");
    expect(screen.getByTestId("explore-replay-guide").textContent).toBe("차트 시점 가리키기");
    const trigger = screen.getByTestId("tick-replay-speed-trigger");
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("tick-replay-option-dot")).toBeNull();
    expect(screen.queryByTestId("tick-replay-settings-popover")).toBeNull();

    fireEvent.wheel(trigger, { deltaY: -100 });
    expect(screen.getByTestId("tick-replay-speed-value").textContent).toBe("2x");

    const unavailable = makeTarget({
      canStartTick: false,
      statusNote: "수집 없음",
    });
    view.rerenderState({ mode: "explore", target: unavailable });
    expect(playBtn.hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("explore-replay-status").textContent).toBe("수집 없음");
    expect(screen.getByTestId("tick-replay-session").textContent).toBe("수집 없음");

    const picked = makeTarget({ canStartTick: true });
    view.rerenderState({ mode: "explore", target: picked });
    expect(playBtn.hasAttribute("disabled")).toBe(false);
    expect(screen.getByTestId("tick-replay-clock").textContent).toBe("09:02:00.000");
    expect(screen.getByTestId("tick-replay-session").textContent).toBe("선택됨");
    expect(screen.getByTestId("tick-replay-date").textContent).toBe("11-25");
    expect(screen.getByTestId("explore-replay-ready").textContent).toBe("Space · 틱 재생");

    fireEvent.click(playBtn);
    expect(picked.startTick).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("explore-replay-exit"));
    expect(view.onExit).toHaveBeenCalledTimes(1);
  });

  test("틱 재생 상태에서 배속 칩 휠·설정 팝오버·옵션 점·Esc 닫기·외부 종료 자동 닫힘·시각 점프·끝 오버레이가 동작한다", () => {
    const fake = makeFakeEngine();
    const active = makeActiveTick(fake.engine, { isArchive: true });
    useTickReplayStore.setState({ state: active });
    const view = renderDesktopBar({ mode: "tick", active, symbolName: "삼성전자" });

    expect(screen.getByTestId("replay-mode-explore").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("tick-replay-date").textContent).toBe("11-25");
    expect(screen.getByTestId("tick-replay-clock").textContent).toBe("09:02:13.000");
    expect(screen.getByTestId("tick-replay-session").textContent).toBe("정규장");
    expect(screen.getByTestId("tick-replay-archive-badge").textContent).toBe("KRX 단독");
    expect(screen.queryByTestId("tick-replay-start-edge")).toBeNull();
    expect(screen.queryByTestId("tick-replay-end-edge")).toBeNull();
    expect(screen.queryByTestId("tick-replay-option-dot")).toBeNull();

    fireEvent.click(screen.getByTestId("tick-replay-play"));
    expect(fake.togglePlay).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("tick-replay-step-prev"));
    fireEvent.click(screen.getByTestId("tick-replay-step-next"));
    expect(fake.stepTick).toHaveBeenNthCalledWith(1, -1);
    expect(fake.stepTick).toHaveBeenNthCalledWith(2, 1);

    const trigger = screen.getByTestId("tick-replay-speed-trigger");
    expect(screen.getByTestId("tick-replay-speed-value").textContent).toBe("1x");
    fireEvent.wheel(trigger, { deltaY: 100 });
    expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "time", speed: 0.5, skipIdleMs: null });
    fireEvent.wheel(trigger, { deltaY: -100 });
    expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "time", speed: 1, skipIdleMs: null });
    fireEvent.wheel(trigger, { deltaY: -100 });
    expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "time", speed: 2, skipIdleMs: null });

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const popover = screen.getByTestId("tick-replay-settings-popover");
    expect(popover.getAttribute("role")).toBe("dialog");
    expect(popover.getAttribute("aria-label")).toBe("재생 설정");

    fireEvent.click(within(popover).getByRole("button", { name: "10x" }));
    expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "time", speed: 10, skipIdleMs: null });

    const skipBtn = within(popover).getByTestId("tick-replay-skip-idle");
    expect(skipBtn.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(skipBtn);
    expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "time", speed: 10, skipIdleMs: DEFAULT_SKIP_IDLE_MS });

    const skipActive = makeActiveTick(fake.engine, {
      isArchive: true,
      control: {
        ...active.control,
        mode: { kind: "time", speed: 10, skipIdleMs: DEFAULT_SKIP_IDLE_MS },
      },
    });
    useTickReplayStore.setState({ state: skipActive });
    view.rerenderState({ mode: "tick", active: skipActive, symbolName: "삼성전자" });
    expect(screen.getByTestId("tick-replay-option-dot")).toBeTruthy();

    fireEvent.click(within(popover).getByTestId("tick-replay-pop-step-prev"));
    fireEvent.click(within(popover).getByTestId("tick-replay-pop-step-next"));
    expect(fake.stepTick).toHaveBeenNthCalledWith(3, -1);
    expect(fake.stepTick).toHaveBeenNthCalledWith(4, 1);

    const modeSwitch = screen.getByTestId("tick-replay-mode-switch");
    const timeRadio = within(modeSwitch).getByRole("radio", { name: "시간 기준" });
    const tickRadio = within(modeSwitch).getByRole("radio", { name: "틱 기준" });
    expect(timeRadio.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(timeRadio, { key: "ArrowRight" });
    expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "tick", rateHz: 5, filter: "all" });

    fireEvent.keyDown(popover, { code: "KeyM", key: "m" });
    expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "time", speed: 10, skipIdleMs: DEFAULT_SKIP_IDLE_MS });

    fireEvent.click(tickRadio);
    expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "tick", rateHz: 5, filter: "all" });

    const tickModeActive = makeActiveTick(fake.engine, {
      isArchive: true,
      control: {
        ...active.control,
        mode: { kind: "tick", rateHz: 5, filter: "all" },
      },
    });
    useTickReplayStore.setState({ state: tickModeActive });
    view.rerenderState({ mode: "tick", active: tickModeActive, symbolName: "삼성전자" });

    expect(screen.getByTestId("tick-replay-speed-value").textContent).toBe("5틱/s");
    expect(screen.queryByTestId("tick-replay-option-dot")).toBeNull();
    fireEvent.click(within(popover).getByRole("button", { name: "15틱/s" }));
    expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "tick", rateHz: 15, filter: "all" });

    const filterGroup = screen.getByTestId("tick-replay-filter");
    fireEvent.click(within(filterGroup).getByRole("radio", { name: "체결" }));
    expect(fake.setMode).toHaveBeenLastCalledWith({ kind: "tick", rateHz: 15, filter: "trade" });

    const filteredActive = makeActiveTick(fake.engine, {
      isArchive: true,
      control: {
        ...active.control,
        mode: { kind: "tick", rateHz: 15, filter: "trade" },
      },
    });
    useTickReplayStore.setState({ state: filteredActive });
    view.rerenderState({ mode: "tick", active: filteredActive, symbolName: "삼성전자" });
    expect(screen.getByTestId("tick-replay-option-dot")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("tick-replay-settings-popover")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(view.onExit).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    expect(screen.getByTestId("tick-replay-settings-popover")).toBeTruthy();
    view.rerenderState({ mode: "tick", active: filteredActive, symbolName: "삼성전자" }, false);
    expect(screen.queryByTestId("tick-replay-settings-popover")).toBeNull();
    view.rerenderState({ mode: "tick", active: filteredActive, symbolName: "삼성전자" }, true);
    expect(screen.queryByTestId("tick-replay-settings-popover")).toBeNull();

    fireEvent.click(screen.getByTestId("tick-replay-clock"));
    const jumpInput = screen.getByRole("textbox", { name: "시각 점프 (HH:MM:SS)" });
    fireEvent.change(jumpInput, { target: { value: "09:15:30" } });
    fireEvent.keyDown(jumpInput, { key: "Enter" });
    expect(fake.seekSec).toHaveBeenCalledWith(9 * 3600 + 15 * 60 + 30);
    expect(screen.queryByRole("textbox", { name: "시각 점프 (HH:MM:SS)" })).toBeNull();

    act(() => {
      fake.emitFrame({ cursorMs: 20 * 3600 * 1_000 - 100, playing: false, buffering: false });
    });
    expect(screen.getByTestId("tick-replay-session").textContent).toBe("끝");
    expect(screen.getByTestId("tick-replay-ended").textContent).toBe("끝 · Space 처음부터");

    fireEvent.click(screen.getByTestId("replay-mode-explore"));
    expect(view.onSwitchToExplore).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("tick-replay-exit"));
    expect(view.onExit).toHaveBeenCalledTimes(1);
  });

  test("start 직후 empty·error로 전이해도 데스크톱·모바일 스크럽 바가 불러오는 중에 고정되지 않고 오류 문구를 보인다", () => {
    const edge = {
      kind: "before_earliest" as const,
      title: "이 날짜 이전 자료는 없습니다" as const,
      detail: "11/26부터 있습니다",
    };

    const bufferingEmpty = makeActiveTick(null, {
      session: null,
      load: { kind: "empty", edge, programEdge: edge },
      control: {
        playing: false,
        buffering: true,
        mode: { kind: "time", speed: 1, skipIdleMs: null },
        activeSecond: 9 * 3600,
        loadedSpanCount: 0,
      },
    });
    expect(tickScrubOverlayFor(bufferingEmpty, false)).toEqual({
      testId: "tick-replay-error",
      text: "이 날짜 이전 자료는 없습니다 · 11/26부터 있습니다",
    });
    expect(
      tickScrubOverlayFor({ ...bufferingEmpty, load: { kind: "error", message: REPLAY_REASON.failed } }, false),
    ).toEqual({
      testId: "tick-replay-error",
      text: REPLAY_REASON.failed,
      tone: "error",
    });

    const runId = useTickReplayStore.getState().start({
      cellId: windowId("cell-0"),
      symbol: "005930" as SymbolCode,
      link: "a",
      date: "20261124",
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    useTickReplayStore.getState().setLoad(runId, { kind: "empty", edge, programEdge: edge });
    const emptyActive = useTickReplayStore.getState().state;
    if (emptyActive.kind !== "active") throw new Error("active state expected");

    function PhoneScrubberHarness({ active }: { readonly active: ActiveTickReplayState }) {
      const scrubber = useTickReplayScrubber({ mode: "tick", active, symbolName: "삼성전자" }, { withMs: false });
      return <PhoneTickReplayScrubber active={active} scrubber={scrubber} />;
    }

    const desktopView = renderDesktopBar({ mode: "tick", active: emptyActive, symbolName: "삼성전자" });
    expect(screen.queryByTestId("tick-replay-buffering")).toBeNull();
    expect(screen.getByTestId("tick-replay-error").textContent).toBe("이 날짜 이전 자료는 없습니다 · 11/26부터 있습니다");

    useTickReplayStore.getState().setLoad(runId, { kind: "error", message: REPLAY_REASON.failed });
    const errorActive = useTickReplayStore.getState().state;
    if (errorActive.kind !== "active") throw new Error("active state expected");

    desktopView.rerenderState({ mode: "tick", active: errorActive, symbolName: "삼성전자" });
    expect(screen.queryByTestId("tick-replay-buffering")).toBeNull();
    expect(screen.getByTestId("tick-replay-error").textContent).toBe(REPLAY_REASON.failed);
    desktopView.unmount();

    const phoneView = render(<PhoneScrubberHarness active={emptyActive} />);
    expect(screen.queryByTestId("tick-replay-buffering")).toBeNull();
    expect(screen.getByTestId("tick-replay-error").textContent).toBe("이 날짜 이전 자료는 없습니다 · 11/26부터 있습니다");

    phoneView.rerender(<PhoneScrubberHarness active={errorActive} />);
    expect(screen.queryByTestId("tick-replay-buffering")).toBeNull();
    expect(screen.getByTestId("tick-replay-error").textContent).toBe(REPLAY_REASON.failed);
    phoneView.unmount();
  });
});

describe("ReplayMorph", () => {
  test("mode가 null이면 아무것도 그리지 않는다", () => {
    const { container } = renderMorph(null);
    expect(container.firstChild).toBeNull();
  });

  test("idle, explore, tick 모드에서 단일 레이어와 같은 재생 버튼 노드를 유지하고 접근성 상태를 전환한다", () => {
    const { container, rerenderMode } = renderMorph("idle");

    const shell = container.querySelector(".replay-morph")!;
    const idleBtn = screen.getByRole("button", { name: "호가 복기" });
    const toolbarEl = container.querySelector(".replay-morph-bar") as HTMLElement;
    expect(container.querySelectorAll(".replay-layer")).toHaveLength(1);

    expect(shell.getAttribute("data-mode")).toBe("idle");
    expect(idleBtn.getAttribute("aria-pressed")).toBe("false");
    expect(idleBtn.getAttribute("data-replay-mode")).toBe("idle");
    expect(idleBtn.getAttribute("tabindex")).toBe("0");
    expect(toolbarEl.getAttribute("data-mode")).toBe("idle");
    expect(toolbarEl.getAttribute("aria-hidden")).toBe("true");
    expect(toolbarEl.hasAttribute("inert")).toBe(true);

    fireEvent.click(idleBtn);
    expect(useUiStore.getState().prefs.bookReplay).toBe(true);

    rerenderMode("explore");
    expect(shell.getAttribute("data-mode")).toBe("explore");
    expect(idleBtn.getAttribute("aria-hidden")).toBe("true");
    expect(idleBtn.getAttribute("tabindex")).toBe("-1");
    expect(toolbarEl.getAttribute("data-mode")).toBe("explore");
    expect(toolbarEl.getAttribute("aria-hidden")).toBeNull();
    expect(toolbarEl.hasAttribute("inert")).toBe(false);
    expect(screen.getByRole("toolbar", { name: "호가 복기 툴바" })).toBe(toolbarEl);

    const playBtnInExplore = screen.getByTestId("tick-replay-play");

    fireEvent.click(screen.getByTestId("explore-replay-exit"));
    expect(useUiStore.getState().prefs.bookReplay).toBe(false);

    const fake = makeFakeEngine();
    useTickReplayStore.setState({ state: makeActiveTick(fake.engine) });
    rerenderMode("tick");
    expect(shell.getAttribute("data-mode")).toBe("tick");
    expect(toolbarEl.getAttribute("data-mode")).toBe("tick");
    expect(screen.getByTestId("tick-replay-play")).toBe(playBtnInExplore);
    expect(screen.getByTestId("tick-replay-scrubber")).toBeTruthy();
    expect(screen.getByTestId("tick-replay-speed-trigger")).toBeTruthy();
    expect(screen.queryByTestId("tick-replay-speed-stepper")).toBeNull();

    fireEvent.click(screen.getByTestId("tick-replay-speed-trigger"));
    expect(screen.getByTestId("tick-replay-settings-popover")).toBeTruthy();
    rerenderMode("idle");
    expect(screen.queryByTestId("tick-replay-settings-popover")).toBeNull();
  });

  test("초기 마운트에서는 포커스를 옮기지 않고 idle↔explore↔tick 전환마다 포커스를 관리한다", () => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 100, 30)] as unknown as DOMRectList);

    const { container, rerenderMode } = renderMorph("explore");
    const idleBtn = container.querySelector(".replay-morph-idle") as HTMLElement;
    const toolbarEl = container.querySelector(".replay-morph-bar") as HTMLElement;
    expect(document.activeElement).not.toBe(toolbarEl);

    rerenderMode("idle");
    expect(document.activeElement).toBe(idleBtn);

    rerenderMode("explore");
    expect(document.activeElement).toBe(toolbarEl);

    const fake = makeFakeEngine();
    useTickReplayStore.setState({ state: makeActiveTick(fake.engine) });
    const exitExploreBtn = screen.getByTestId("explore-replay-exit");
    exitExploreBtn.focus();
    expect(document.activeElement).toBe(exitExploreBtn);

    rerenderMode("tick");
    expect(document.activeElement).toBe(toolbarEl);

    const playBtn = screen.getByTestId("tick-replay-play");
    playBtn.focus();
    expect(document.activeElement).toBe(playBtn);

    rerenderMode("explore");
    expect(document.activeElement).toBe(toolbarEl);

    rerenderMode("tick");
    expect(document.activeElement).toBe(toolbarEl);

    rerenderMode("idle");
    expect(document.activeElement).toBe(idleBtn);
  });

  test("재생 설정 팝오버가 열린 상태에서 explore→tick 전환 및 언마운트 컨트롤 KeyM 전환 시에도 팝오버 내부 포커스를 유지한다", () => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 100, 30)] as unknown as DOMRectList);

    const { rerenderMode } = renderMorph("explore");
    fireEvent.click(screen.getByTestId("tick-replay-speed-trigger"));
    const popover = screen.getByTestId("tick-replay-settings-popover");
    const skipBtn = within(popover).getByTestId("tick-replay-skip-idle");
    skipBtn.focus();
    expect(document.activeElement).toBe(skipBtn);

    fireEvent.keyDown(skipBtn, { code: "KeyM", key: "m" });
    expect(useTickReplayStore.getState().playbackPrefs.kind).toBe("tick");
    expect(popover.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute("role")).toBe("radio");

    fireEvent.keyDown(document.activeElement!, { code: "KeyM", key: "m" });
    expect(useTickReplayStore.getState().playbackPrefs.kind).toBe("time");
    expect(popover.contains(document.activeElement)).toBe(true);

    const skipAgain = within(popover).getByTestId("tick-replay-skip-idle");
    skipAgain.focus();
    fireEvent.keyDown(skipAgain, { code: "KeyM", key: "m" });
    expect(useTickReplayStore.getState().playbackPrefs.kind).toBe("tick");
    expect(popover.contains(document.activeElement)).toBe(true);

    const fake = makeFakeEngine();
    useTickReplayStore.setState({ state: makeActiveTick(fake.engine) });
    rerenderMode("tick");

    expect(screen.getByTestId("tick-replay-settings-popover")).toBeTruthy();
    expect(popover.contains(document.activeElement)).toBe(true);
  });
});
