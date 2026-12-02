import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type ActiveTickReplayState,
  canStepPlaybackSpeed,
  playbackModeFromPrefs,
  type ReplayPlaybackPrefs,
  syncPrefsFromMode,
  useTickReplayStore,
} from "../../stores/tickReplay";
import { ChevronIcon, CloseIcon, PauseIcon, PlayIcon, StepNextIcon, StepPrevIcon, TargetIcon } from "../icons";
import { Popover } from "../overlay/Popover";
import {
  type PlaybackMode,
  type ReplayEngineFrame,
  TICK_REPLAY_RATES,
  type TickEventFilter,
  type TickReplayRate,
  WORKSPACE_TIME_SPEEDS,
  type WorkspaceTimeSpeed,
} from "../replay-core/replayEngine";
import {
  formatReplayClock,
  formatReplayHM,
  formatShortDay,
  PREMARKET_START_MIN,
  REGULAR_END_MIN,
  REGULAR_START_MIN,
} from "../replay-core/replayModel";
import type { ExploreReplayTarget } from "../tick-replay/useExploreReplayTarget";
import { REPLAY_ARCHIVE_TITLE } from "./ReplayStrip";

export interface SessionPillSpec {
  readonly kind: "ended" | "gap" | "vi" | "extended" | "open" | "explore" | "picked" | "unavailable";
  readonly tone: "danger" | "warning" | "neutral" | "accent";
  readonly label: string;
}

export type ReplayBarState =
  | { readonly mode: "explore"; readonly target: ExploreReplayTarget }
  | { readonly mode: "tick"; readonly active: ActiveTickReplayState; readonly symbolName: string };

export interface TickReplayScrubberBinding {
  readonly clockMainRef: RefObject<HTMLSpanElement | null>;
  readonly clockMsRef: RefObject<HTMLSpanElement | null>;
  readonly sessionPillRef: RefObject<HTMLSpanElement | null>;
  readonly fillRef: RefObject<HTMLDivElement | null>;
  readonly thumbRef: RefObject<HTMLDivElement | null>;
  readonly scrubberRef: RefObject<HTMLDivElement | null>;
  readonly startSec: number;
  readonly endSec: number;
  readonly ended: boolean;
  readonly onScrubDown: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onScrubMove: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onScrubUp: () => void;
}

export interface ReplayDesktopBarProps {
  readonly state: ReplayBarState;
  readonly open?: boolean;
  readonly onSwitchToExplore: () => void;
  readonly onExit: () => void;
}

export interface PhoneReplayBarProps {
  readonly state: ReplayBarState;
  readonly scrubber: TickReplayScrubberBinding;
  readonly onSwitchToExplore: () => void;
  readonly onExit: () => void;
}

export interface PhoneTickReplayScrubberProps {
  readonly active: ActiveTickReplayState;
  readonly scrubber: TickReplayScrubberBinding;
}

interface ScrubOverlaySpec {
  readonly testId: string;
  readonly text: string;
  readonly tone?: "error";
}

const TICK_FILTER_OPTIONS: readonly { readonly value: TickEventFilter; readonly label: string }[] = [
  { value: "all", label: "전체" },
  { value: "trade", label: "체결" },
  { value: "book", label: "호가" },
];

const END_EPSILON_SEC = 0.15;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function setText(el: HTMLElement | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

export function sessionPillFor(
  inGap: boolean,
  singlePrice: boolean,
  cursorSec: number,
  ended = false,
): SessionPillSpec {
  if (ended) return { kind: "ended", tone: "neutral", label: "끝" };
  if (inGap) return { kind: "gap", tone: "danger", label: "수집 끊김" };
  if (singlePrice) return { kind: "vi", tone: "warning", label: "단일가" };
  if (cursorSec < REGULAR_START_MIN * 60) return { kind: "extended", tone: "neutral", label: "장전" };
  if (cursorSec >= REGULAR_END_MIN * 60) return { kind: "extended", tone: "neutral", label: "장후" };
  return { kind: "open", tone: "accent", label: "정규장" };
}

function exploreSessionPillFor(target: ExploreReplayTarget): SessionPillSpec {
  if (target.symbolName === null) {
    return { kind: "explore", tone: "neutral", label: "탐색" };
  }
  if (target.canStartTick) {
    return { kind: "picked", tone: "accent", label: "선택됨" };
  }
  if (target.statusNote) {
    return { kind: "unavailable", tone: "neutral", label: target.statusNote };
  }
  return { kind: "explore", tone: "neutral", label: "탐색" };
}

export function speedChipLabel(mode: PlaybackMode): string {
  return mode.kind === "time" ? `${mode.speed}x` : `${mode.rateHz}틱/s`;
}

export function hasActiveReplayOption(prefs: ReplayPlaybackPrefs): boolean {
  return prefs.kind === "time" ? prefs.skipIdleMs !== null : prefs.tickFilter !== "all";
}

export function parseJumpClockSec(raw: string): number | null {
  const match = raw.trim().match(/^(\d{1,2}):?(\d{2})(?::?(\d{2}))?$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] !== undefined ? Number(match[3]) : 0;
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

function scrubOverlayFor(state: ReplayBarState, ended: boolean): ScrubOverlaySpec | null {
  if (state.mode === "explore") {
    if (state.target.symbolName === null) {
      return { testId: "explore-replay-guide", text: "차트 시점 가리키기" };
    }
    if (!state.target.canStartTick) {
      return {
        testId: "explore-replay-status",
        text: state.target.statusNote ?? state.target.startDisabledReason,
      };
    }
    return { testId: "explore-replay-ready", text: "Space · 틱 재생" };
  }
  return tickScrubOverlayFor(state.active, ended);
}

function tickScrubOverlayFor(active: ActiveTickReplayState, ended: boolean): ScrubOverlaySpec | null {
  const { load, control } = active;
  if (load.kind === "loading" || control.buffering) {
    return { testId: "tick-replay-buffering", text: "불러오는 중" };
  }
  if (load.kind === "empty") {
    return { testId: "tick-replay-error", text: load.reason };
  }
  if (load.kind === "error") {
    return { testId: "tick-replay-error", text: load.message, tone: "error" };
  }
  if (ended) {
    return { testId: "tick-replay-ended", text: "끝 · Space 처음부터" };
  }
  return null;
}

function applySessionPill(el: HTMLSpanElement | null, pill: SessionPillSpec): void {
  if (!el) return;
  el.dataset.kind = pill.kind;
  el.dataset.tone = pill.tone;
  setText(el, pill.label);
}

export function useTickReplayScrubber(
  state: ReplayBarState | null,
  options: { readonly withMs: boolean },
): TickReplayScrubberBinding {
  const { withMs } = options;
  const clockMainRef = useRef<HTMLSpanElement>(null);
  const clockMsRef = useRef<HTMLSpanElement>(null);
  const sessionPillRef = useRef<HTMLSpanElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const scrubberRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);
  const endedRef = useRef(false);
  const [ended, setEnded] = useState(false);

  const active = state?.mode === "tick" ? state.active : null;
  const exploreTarget = state?.mode === "explore" ? state.target : null;

  const runId = active?.runId ?? null;
  const session = active?.session ?? null;
  const engine = active?.engine ?? null;
  const activeSecond = active?.control.activeSecond ?? PREMARKET_START_MIN * 60;
  const fallbackSecRef = useRef(activeSecond);
  fallbackSecRef.current = activeSecond;

  const startSec = session?.sessionStartSec ?? PREMARKET_START_MIN * 60;
  const endSec = session?.sessionEndSec ?? REGULAR_END_MIN * 60;
  const spanSec = Math.max(1, endSec - startSec);

  const exploreBarSec = exploreTarget?.barSec ?? null;
  const exploreSymbol = exploreTarget?.symbolName ?? null;
  const exploreCanStart = exploreTarget?.canStartTick ?? false;
  const exploreStatusNote = exploreTarget?.statusNote;

  useLayoutEffect(() => {
    const syncEnded = (next: boolean) => {
      if (endedRef.current !== next) {
        endedRef.current = next;
        setEnded(next);
      }
    };

    if (state === null) {
      scrubbingRef.current = false;
      syncEnded(false);
      return;
    }

    if (state.mode === "explore") {
      scrubbingRef.current = false;
      syncEnded(false);
      const clockMain = exploreBarSec !== null ? formatReplayClock(exploreBarSec, false) : "--:--:--";
      const clockMs = withMs && exploreBarSec !== null ? ".000" : "";
      setText(clockMainRef.current, clockMain);
      setText(clockMsRef.current, clockMs);
      applySessionPill(sessionPillRef.current, exploreSessionPillFor(state.target));
      const ratio = exploreBarSec !== null ? clamp((exploreBarSec - startSec) / spanSec, 0, 1) : 0;
      const pct = exploreBarSec !== null ? `${(ratio * 100).toFixed(3)}%` : "0%";
      if (fillRef.current) fillRef.current.style.width = pct;
      if (thumbRef.current) thumbRef.current.style.left = pct;
      if (scrubberRef.current) {
        scrubberRef.current.setAttribute("aria-valuenow", String(exploreBarSec !== null ? Math.round(exploreBarSec) : startSec));
        scrubberRef.current.setAttribute("aria-valuetext", `${clockMain}${clockMs}`);
      }
      return;
    }

    const paintTickValues = (cursorSec: number, inGap: boolean, singlePrice: boolean, isEnded: boolean) => {
      const clockText = formatReplayClock(cursorSec, withMs);
      const mainText = clockText.slice(0, 8);
      const msText = withMs ? clockText.slice(8) : "";
      setText(clockMainRef.current, mainText);
      setText(clockMsRef.current, msText);
      applySessionPill(sessionPillRef.current, sessionPillFor(inGap, singlePrice, cursorSec, isEnded));
      const ratio = clamp((cursorSec - startSec) / spanSec, 0, 1);
      const pct = `${(ratio * 100).toFixed(3)}%`;
      if (fillRef.current) fillRef.current.style.width = pct;
      if (thumbRef.current) thumbRef.current.style.left = pct;
      if (scrubberRef.current) {
        scrubberRef.current.setAttribute("aria-valuenow", String(Math.round(cursorSec)));
        scrubberRef.current.setAttribute("aria-valuetext", clockText);
      }
      syncEnded(isEnded);
    };

    if (!engine) {
      paintTickValues(fallbackSecRef.current, false, false, false);
      return;
    }

    return engine.subscribeFrame((frame: ReplayEngineFrame) => {
      const cursorSec = frame.cursorMs / 1_000;
      const isEnded = !frame.playing && !frame.buffering && cursorSec >= endSec - END_EPSILON_SEC;
      paintTickValues(cursorSec, frame.inGap, frame.singlePrice, isEnded);
    });
  }, [
    state === null ? "none" : state.mode,
    runId,
    engine,
    startSec,
    endSec,
    spanSec,
    withMs,
    exploreBarSec,
    exploreSymbol,
    exploreCanStart,
    exploreStatusNote,
  ]);

  const scrubFromClientX = (clientX: number, targetEl: HTMLDivElement) => {
    if (!engine) return;
    const rect = targetEl.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    engine.seekSec(startSec + ratio * spanSec);
  };

  const onScrubDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!engine) return;
    event.preventDefault();
    scrubbingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    scrubFromClientX(event.clientX, event.currentTarget);
  };

  const onScrubMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    scrubFromClientX(event.clientX, event.currentTarget);
  };

  const onScrubUp = () => {
    scrubbingRef.current = false;
  };

  return {
    clockMainRef,
    clockMsRef,
    sessionPillRef,
    fillRef,
    thumbRef,
    scrubberRef,
    startSec,
    endSec,
    ended,
    onScrubDown,
    onScrubMove,
    onScrubUp,
  };
}

function usePlaybackControls(active: ActiveTickReplayState | null) {
  const storePrefs = useTickReplayStore((s) => s.playbackPrefs);
  const effectivePrefs = active !== null ? syncPrefsFromMode(storePrefs, active.control.mode) : storePrefs;
  const mode = active !== null ? active.control.mode : playbackModeFromPrefs(effectivePrefs);

  const setKind = (kind: PlaybackMode["kind"]) => {
    useTickReplayStore.getState().setPlaybackKind(kind);
  };

  const setTimeSpeed = (speed: WorkspaceTimeSpeed) => {
    useTickReplayStore.getState().setTimeSpeed(speed);
  };

  const setTickRate = (rateHz: TickReplayRate) => {
    useTickReplayStore.getState().setTickRate(rateHz);
  };

  const stepSpeed = (delta: -1 | 1) => {
    useTickReplayStore.getState().stepPlaybackSpeed(delta);
  };

  const setFilter = (filter: TickEventFilter) => {
    useTickReplayStore.getState().setTickFilter(filter);
  };

  const toggleSkip = () => {
    useTickReplayStore.getState().toggleSkipIdle();
  };

  return {
    prefs: effectivePrefs,
    mode,
    canStepDown: canStepPlaybackSpeed(effectivePrefs, -1),
    canStepUp: canStepPlaybackSpeed(effectivePrefs, 1),
    setKind,
    setTimeSpeed,
    setTickRate,
    stepSpeed,
    setFilter,
    toggleSkip,
  };
}

function ReplaySpeedStepper({
  mode,
  canStepDown,
  canStepUp,
  onStep,
}: {
  readonly mode: PlaybackMode;
  readonly canStepDown: boolean;
  readonly canStepUp: boolean;
  readonly onStep: (delta: -1 | 1) => void;
}) {
  const stepperRef = useRef<HTMLDivElement>(null);
  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;

  useEffect(() => {
    const el = stepperRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      onStepRef.current(event.deltaY > 0 ? -1 : 1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <div ref={stepperRef} className="replay-stepper" data-testid="tick-replay-speed-stepper">
      <button
        type="button"
        data-testid="tick-replay-speed-down"
        aria-label="배속 낮추기"
        title="배속 낮추기 (↓)"
        disabled={!canStepDown}
        onClick={() => onStep(-1)}
      >
        ‹
      </button>
      <output data-testid="tick-replay-speed-value">{speedChipLabel(mode)}</output>
      <button
        type="button"
        data-testid="tick-replay-speed-up"
        aria-label="배속 높이기"
        title="배속 높이기 (↑)"
        disabled={!canStepUp}
        onClick={() => onStep(1)}
      >
        ›
      </button>
    </div>
  );
}

function ReplayExtraControl({
  prefs,
  onSetFilter,
  onToggleSkip,
}: {
  readonly prefs: ReplayPlaybackPrefs;
  readonly onSetFilter: (filter: TickEventFilter) => void;
  readonly onToggleSkip: () => void;
}) {
  if (prefs.kind === "tick") {
    return (
      <div
        className="replay-seg replay-seg-soft replay-filter-seg"
        role="group"
        aria-label="틱 필터"
        data-testid="tick-replay-filter"
      >
        {TICK_FILTER_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={prefs.tickFilter === option.value}
            onClick={() => onSetFilter(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    );
  }
  return (
    <button
      type="button"
      className="replay-skip-btn"
      data-testid="tick-replay-skip-idle"
      aria-pressed={prefs.skipIdleMs !== null}
      title="빈 구간 건너뛰기"
      onClick={onToggleSkip}
    >
      <span className="replay-skip-prefix">빈 구간 </span>
      <span>건너뛰기</span>
    </button>
  );
}

function ReplaySpeedTrigger({
  triggerRef,
  mode,
  hasActiveOption,
  open,
  onToggle,
  onStep,
}: {
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly mode: PlaybackMode;
  readonly hasActiveOption: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onStep: (delta: -1 | 1) => void;
}) {
  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;

  useEffect(() => {
    const el = triggerRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      onStepRef.current(event.deltaY > 0 ? -1 : 1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [triggerRef]);

  const label = speedChipLabel(mode);

  return (
    <button
      ref={triggerRef}
      type="button"
      className="replay-speed-trigger"
      data-testid="tick-replay-speed-trigger"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`재생 설정 (${label})`}
      title="클릭: 재생 설정 · 휠: 배속 조절"
      onClick={onToggle}
    >
      <output data-testid="tick-replay-speed-value">{label}</output>
      {hasActiveOption && (
        <span className="replay-opt-dot" data-testid="tick-replay-option-dot" aria-hidden="true" />
      )}
      <ChevronIcon size={11} />
    </button>
  );
}

function ReplaySettingsPopover({
  anchor,
  prefs,
  canStepTick,
  onSetKind,
  onSetTimeSpeed,
  onSetTickRate,
  onToggleSkip,
  onSetFilter,
  onStepTick,
  onClose,
}: {
  readonly anchor: RefObject<HTMLButtonElement | null>;
  readonly prefs: ReplayPlaybackPrefs;
  readonly canStepTick: boolean;
  readonly onSetKind: (kind: PlaybackMode["kind"]) => void;
  readonly onSetTimeSpeed: (speed: WorkspaceTimeSpeed) => void;
  readonly onSetTickRate: (rateHz: TickReplayRate) => void;
  readonly onToggleSkip: () => void;
  readonly onSetFilter: (filter: TickEventFilter) => void;
  readonly onStepTick: (delta: -1 | 1) => void;
  readonly onClose: () => void;
}) {
  return (
    <Popover
      anchor={anchor}
      placement="bottom"
      solid
      role="dialog"
      aria-label="재생 설정"
      data-testid="tick-replay-settings-popover"
      className="topbar-popover replay-settings-popover"
      onClose={onClose}
    >
      <div className="replay-pop-sec">
        <div className="replay-pop-head">
          <span>재생 방식</span>
          <kbd>M</kbd>
        </div>
        <div
          className="replay-pop-seg"
          role="group"
          aria-label="재생 방식"
          data-testid="tick-replay-mode-switch"
        >
          <button
            type="button"
            aria-pressed={prefs.kind === "time"}
            onClick={() => onSetKind("time")}
          >
            시간 기준
          </button>
          <button
            type="button"
            aria-pressed={prefs.kind === "tick"}
            onClick={() => onSetKind("tick")}
          >
            틱 기준
          </button>
        </div>
      </div>

      <div className="replay-pop-sec">
        <div className="replay-pop-head">
          <span>{prefs.kind === "time" ? "시간 배속" : "초당 틱 속도"}</span>
          <span><kbd>↑</kbd><kbd>↓</kbd> / 휠</span>
        </div>
        <div className="replay-pop-grid">
          {prefs.kind === "time"
            ? WORKSPACE_TIME_SPEEDS.map((speed) => (
              <button
                key={speed}
                type="button"
                className="replay-pop-chip"
                aria-pressed={prefs.timeSpeed === speed}
                onClick={() => onSetTimeSpeed(speed)}
              >
                {`${speed}x`}
              </button>
            ))
            : TICK_REPLAY_RATES.map((rate) => (
              <button
                key={rate}
                type="button"
                className="replay-pop-chip"
                aria-pressed={prefs.tickRateHz === rate}
                onClick={() => onSetTickRate(rate)}
              >
                {`${rate}틱/s`}
              </button>
            ))}
        </div>
      </div>

      {prefs.kind === "time" ? (
        <div className="replay-pop-sec">
          <div className="replay-pop-head">
            <span>시간 옵션</span>
          </div>
          <button
            type="button"
            className="replay-pop-toggle"
            data-testid="tick-replay-skip-idle"
            aria-pressed={prefs.skipIdleMs !== null}
            onClick={onToggleSkip}
          >
            <span>빈 구간 건너뛰기 (2초+)</span>
            <span>{prefs.skipIdleMs !== null ? "켬" : "끔"}</span>
          </button>
        </div>
      ) : (
        <div className="replay-pop-sec">
          <div className="replay-pop-head">
            <span>틱 이벤트 필터</span>
          </div>
          <div
            className="replay-pop-seg"
            role="group"
            aria-label="틱 필터"
            data-testid="tick-replay-filter"
          >
            {TICK_FILTER_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={prefs.tickFilter === option.value}
                onClick={() => onSetFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="replay-pop-sec">
        <div className="replay-pop-head">
          <span>틱 한 칸 이동</span>
          <span><kbd>←</kbd><kbd>→</kbd></span>
        </div>
        <div className="replay-pop-seg">
          <button
            type="button"
            data-testid="tick-replay-pop-step-prev"
            disabled={!canStepTick}
            onClick={() => onStepTick(-1)}
          >
            ‹ 이전 틱
          </button>
          <button
            type="button"
            data-testid="tick-replay-pop-step-next"
            disabled={!canStepTick}
            onClick={() => onStepTick(1)}
          >
            다음 틱 ›
          </button>
        </div>
      </div>

      <div className="replay-pop-keys">
        <span><kbd>Space</kbd> 재생/멈춤</span>
        <span><kbd>Esc</kbd> 팝오버 닫기</span>
      </div>
    </Popover>
  );
}

export function ReplayDesktopBar({
  state,
  open = true,
  onSwitchToExplore,
  onExit,
}: ReplayDesktopBarProps) {
  const scrubber = useTickReplayScrubber(state, { withMs: true });
  const active = state.mode === "tick" ? state.active : null;
  const engine = active?.engine ?? null;
  const controls = usePlaybackControls(active);
  const [editingClock, setEditingClock] = useState(false);
  const [jumpInput, setJumpInput] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const jumpInputRef = useRef<HTMLInputElement>(null);
  const speedTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (engine === null) setEditingClock(false);
  }, [engine]);

  useEffect(() => {
    if (!open) setSettingsOpen(false);
  }, [open]);

  useEffect(() => {
    if (!editingClock) return;
    jumpInputRef.current?.focus();
    jumpInputRef.current?.select();
  }, [editingClock]);

  const isTick = state.mode === "tick";
  const playing = isTick && state.active.control.playing;
  const isArchive = isTick && state.active.isArchive;
  const dateText = isTick ? formatShortDay(state.active.target.date) : (state.target.dateText ?? "");
  const stackTitle = isTick
    ? `${state.symbolName} · ${dateText}`
    : state.target.symbolName !== null
      ? (dateText !== "" ? `${state.target.symbolName} · ${dateText}` : state.target.symbolName)
      : "차트에서 시점 가리키기";
  const overlay = scrubOverlayFor(state, scrubber.ended);
  const playDisabled = isTick ? engine === null : !state.target.canStartTick;
  const playLabel = isTick ? (playing ? "멈춤" : "재생") : "여기서 틱 재생";
  const playTitle = isTick
    ? (playing ? "멈춤 (Space)" : "재생 (Space)")
    : (state.target.canStartTick ? "가리킨 봉 시각부터 틱 재생 (Space)" : state.target.startDisabledReason);
  const onPlayClick = isTick ? () => engine?.togglePlay() : state.target.startTick;

  const openClockJump = () => {
    if (!isTick || engine === null || editingClock) return;
    const currentText = scrubber.clockMainRef.current?.textContent;
    const fallback = formatReplayClock(state.active.control.activeSecond, false);
    setJumpInput(currentText && currentText.includes(":") ? currentText : fallback);
    setEditingClock(true);
  };

  const commitClockJump = () => {
    if (engine !== null) {
      const sec = parseJumpClockSec(jumpInput);
      if (sec !== null) engine.seekSec(sec);
    }
    setEditingClock(false);
  };

  const onJumpKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      commitClockJump();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setEditingClock(false);
    }
  };

  return (
    <>
      <div className="replay-zone-play">
        <button
          type="button"
          className="replay-btn replay-btn-icon replay-explore-switch"
          data-testid="replay-mode-explore"
          aria-label="포인터 탐색"
          aria-pressed={!isTick}
          title={isTick ? "틱 재생을 멈추고 포인터 탐색으로 전환" : "포인터 탐색"}
          onClick={() => {
            if (isTick) onSwitchToExplore();
          }}
        >
          <TargetIcon size={13} />
        </button>
        <button
          type="button"
          className="replay-btn replay-btn-icon replay-step"
          data-testid="tick-replay-step-prev"
          aria-label="이전 틱"
          title="이전 틱 (←)"
          disabled={engine === null}
          onClick={() => engine?.stepTick(-1)}
        >
          <StepPrevIcon size={10} />
        </button>
        <button
          type="button"
          className="replay-btn replay-play"
          data-testid="tick-replay-play"
          data-playing={playing ? "true" : "false"}
          aria-label={playLabel}
          title={playTitle}
          disabled={playDisabled}
          onClick={onPlayClick}
        >
          {playing ? <PauseIcon size={11} /> : <PlayIcon size={10} />}
        </button>
        <button
          type="button"
          className="replay-btn replay-btn-icon replay-step"
          data-testid="tick-replay-step-next"
          aria-label="다음 틱"
          title="다음 틱 (→)"
          disabled={engine === null}
          onClick={() => engine?.stepTick(1)}
        >
          <StepNextIcon size={10} />
        </button>
        <div
          className="replay-stack"
          data-editable={isTick && engine !== null ? "true" : undefined}
          title={stackTitle}
          onClick={openClockJump}
        >
          <span className="replay-stack-l1" data-testid="tick-replay-clock">
            <span ref={scrubber.clockMainRef} />
            <span ref={scrubber.clockMsRef} className="replay-clock-ms" />
          </span>
          <span className="replay-stack-l2">
            <span
              ref={scrubber.sessionPillRef}
              className="replay-session-txt"
              data-testid="tick-replay-session"
              data-kind="explore"
              data-tone="neutral"
            />
            <span className="replay-stack-date" data-testid="tick-replay-date">{dateText}</span>
            {isArchive && (
              <span
                className="replay-stack-arch"
                data-testid="tick-replay-archive-badge"
                title={REPLAY_ARCHIVE_TITLE}
              >
                KRX 단독
              </span>
            )}
          </span>
          {editingClock && (
            <input
              ref={jumpInputRef}
              type="text"
              className="replay-clock-input"
              aria-label="시각 점프 (HH:MM:SS)"
              value={jumpInput}
              onChange={(event) => setJumpInput(event.target.value)}
              onKeyDown={onJumpKeyDown}
              onBlur={() => setEditingClock(false)}
              onClick={(event) => event.stopPropagation()}
            />
          )}
        </div>
        <div
          ref={scrubber.scrubberRef}
          className="replay-scrub"
          role="slider"
          tabIndex={0}
          aria-label="재생 시각 스크러버"
          aria-valuemin={scrubber.startSec}
          aria-valuemax={scrubber.endSec}
          aria-valuenow={isTick ? state.active.control.activeSecond : (state.target.barSec ?? scrubber.startSec)}
          aria-disabled={engine === null ? "true" : undefined}
          data-testid="tick-replay-scrubber"
          onPointerDown={scrubber.onScrubDown}
          onPointerMove={scrubber.onScrubMove}
          onPointerUp={scrubber.onScrubUp}
          onPointerCancel={scrubber.onScrubUp}
        >
          <div className="replay-rail">
            <div ref={scrubber.fillRef} className="replay-rail-fill" />
          </div>
          <div ref={scrubber.thumbRef} className="replay-thumb" />
          {overlay !== null && (
            <span
              className="replay-scrub-ovl"
              data-testid={overlay.testId}
              data-tone={overlay.tone}
            >
              {overlay.text}
            </span>
          )}
        </div>
      </div>
      <ReplaySpeedTrigger
        triggerRef={speedTriggerRef}
        mode={controls.mode}
        hasActiveOption={hasActiveReplayOption(controls.prefs)}
        open={settingsOpen && open}
        onToggle={() => setSettingsOpen((prev) => !prev)}
        onStep={controls.stepSpeed}
      />
      <button
        type="button"
        className="replay-btn replay-btn-icon replay-exit"
        data-testid={isTick ? "tick-replay-exit" : "explore-replay-exit"}
        aria-label="실시간 복귀"
        title="실시간 복귀 (Esc)"
        onClick={() => {
          setSettingsOpen(false);
          onExit();
        }}
      >
        <CloseIcon size={13} />
      </button>
      {settingsOpen && open && (
        <ReplaySettingsPopover
          anchor={speedTriggerRef}
          prefs={controls.prefs}
          canStepTick={engine !== null}
          onSetKind={controls.setKind}
          onSetTimeSpeed={controls.setTimeSpeed}
          onSetTickRate={controls.setTickRate}
          onToggleSkip={controls.toggleSkip}
          onSetFilter={controls.setFilter}
          onStepTick={(delta) => engine?.stepTick(delta)}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </>
  );
}

export function PhoneReplayBar({
  state,
  scrubber,
  onSwitchToExplore,
  onExit,
}: PhoneReplayBarProps) {
  const isTick = state.mode === "tick";
  const active = isTick ? state.active : null;
  const engine = active?.engine ?? null;
  const playing = isTick && state.active.control.playing;
  const isArchive = isTick && state.active.isArchive;
  const controls = usePlaybackControls(active);
  const playDisabled = isTick ? engine === null : !state.target.canStartTick;
  const playLabel = isTick ? (playing ? "멈춤" : "재생") : "여기서 틱 재생";
  const onPlayClick = isTick ? () => engine?.togglePlay() : state.target.startTick;

  return (
    <>
      <button
        type="button"
        className="replay-btn replay-btn-icon replay-explore-switch"
        data-testid="replay-mode-explore"
        aria-label="포인터 탐색"
        aria-pressed={!isTick}
        title={isTick ? "틱 재생을 멈추고 포인터 탐색으로 전환" : "포인터 탐색"}
        onClick={() => {
          if (isTick) onSwitchToExplore();
        }}
      >
        <TargetIcon size={14} />
      </button>
      <button
        type="button"
        className="replay-btn replay-play"
        data-testid="tick-replay-play"
        data-playing={playing ? "true" : "false"}
        aria-label={playLabel}
        disabled={playDisabled}
        onClick={onPlayClick}
      >
        {playing ? <PauseIcon size={12} /> : <PlayIcon size={11} />}
      </button>
      <div className="phone-replay-stack">
        <span className="replay-stack-l1" data-testid="tick-replay-clock">
          <span ref={scrubber.clockMainRef} />
        </span>
        <span className="replay-stack-l2">
          <span
            ref={scrubber.sessionPillRef}
            className="replay-session-txt"
            data-testid="tick-replay-session"
            data-kind="explore"
            data-tone="neutral"
          />
          {!isTick && state.target.symbolName === null && (
            <span className="replay-stack-note" data-testid="explore-replay-guide">차트 누르기</span>
          )}
          {!isTick && state.target.symbolName !== null && !state.target.canStartTick && (
            <span className="replay-stack-note" data-testid="explore-replay-status">
              {state.target.statusNote ?? state.target.startDisabledReason}
            </span>
          )}
          {!isTick && state.target.symbolName !== null && state.target.canStartTick && state.target.dateText !== null && (
            <span className="replay-stack-date" data-testid="tick-replay-date">{state.target.dateText}</span>
          )}
          {isArchive && (
            <span
              className="replay-stack-arch"
              data-testid="tick-replay-archive-badge"
              title={REPLAY_ARCHIVE_TITLE}
            >
              KRX 단독
            </span>
          )}
        </span>
      </div>
      <div
        className="replay-seg replay-seg-soft phone-replay-mode"
        role="group"
        aria-label="재생 방식"
        data-testid="tick-replay-mode-switch"
      >
        <button
          type="button"
          aria-pressed={controls.prefs.kind === "time"}
          onClick={() => controls.setKind("time")}
        >
          시간
        </button>
        <button
          type="button"
          aria-pressed={controls.prefs.kind === "tick"}
          onClick={() => controls.setKind("tick")}
        >
          틱
        </button>
      </div>
      <ReplaySpeedStepper
        mode={controls.mode}
        canStepDown={controls.canStepDown}
        canStepUp={controls.canStepUp}
        onStep={controls.stepSpeed}
      />
      <button
        type="button"
        className="replay-btn replay-btn-icon replay-exit"
        data-testid={isTick ? "tick-replay-exit" : "explore-replay-exit"}
        aria-label="실시간 복귀"
        title="실시간 복귀"
        onClick={onExit}
      >
        <CloseIcon size={14} />
      </button>
    </>
  );
}

export function PhoneTickReplayScrubber({ active, scrubber }: PhoneTickReplayScrubberProps) {
  const { engine, control } = active;
  const controls = usePlaybackControls(active);
  const overlay = tickScrubOverlayFor(active, scrubber.ended);

  return (
    <>
      <span className="replay-edge" data-testid="tick-replay-start-edge">{formatReplayHM(scrubber.startSec)}</span>
      <div
        ref={scrubber.scrubberRef}
        className="replay-scrub"
        role="slider"
        tabIndex={0}
        aria-label="재생 시각 스크러버"
        aria-valuemin={scrubber.startSec}
        aria-valuemax={scrubber.endSec}
        aria-valuenow={control.activeSecond}
        aria-valuetext={formatReplayClock(control.activeSecond, false)}
        aria-disabled={engine === null ? "true" : undefined}
        data-testid="tick-replay-scrubber"
        onPointerDown={scrubber.onScrubDown}
        onPointerMove={scrubber.onScrubMove}
        onPointerUp={scrubber.onScrubUp}
        onPointerCancel={scrubber.onScrubUp}
      >
        <div className="replay-rail">
          <div ref={scrubber.fillRef} className="replay-rail-fill" />
        </div>
        <div ref={scrubber.thumbRef} className="replay-thumb" />
        {overlay !== null && (
          <span
            className="replay-scrub-ovl"
            data-testid={overlay.testId}
            data-tone={overlay.tone}
          >
            {overlay.text}
          </span>
        )}
      </div>
      <span className="replay-edge" data-testid="tick-replay-end-edge">{formatReplayHM(scrubber.endSec)}</span>
      <div className="phone-replay-extra">
        <ReplayExtraControl
          prefs={controls.prefs}
          onSetFilter={controls.setFilter}
          onToggleSkip={controls.toggleSkip}
        />
      </div>
    </>
  );
}
