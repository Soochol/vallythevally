import { useRef } from "react";
import {
  type ActiveTickReplayState,
  PHONE_SCOPE_KEY,
  type ReplayPlaybackPrefs,
  useReplayStore,
} from "../../stores/replay";
import { CloseIcon, PauseIcon, PlayIcon, TargetIcon } from "../../ui/icons";
import type { PlaybackMode, TickEventFilter } from "../../replay/replayEngine";
import { formatReplayClock, formatReplayHM } from "../../replay/replayModel";
import {
  type ReplayBarState,
  speedChipLabel,
  TICK_FILTER_OPTIONS,
  tickScrubOverlayFor,
  usePlaybackControls,
} from "./replayControls";
import { REPLAY_ARCHIVE_TITLE } from "./ReplayStrip";
import type { TickReplayScrubberBinding } from "./useTickReplayScrubber";
import { useWheelStep } from "./useWheelStep";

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
  useWheelStep(stepperRef, onStep);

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
      aria-label="빈 구간 건너뛰기"
      aria-pressed={prefs.skipIdleMs !== null}
      title="빈 구간 건너뛰기"
      onClick={onToggleSkip}
    >
      건너뛰기
    </button>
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
  const controls = usePlaybackControls(PHONE_SCOPE_KEY);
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
          onClick={() => useReplayStore.getState().setPlaybackKind(PHONE_SCOPE_KEY, "time")}
        >
          시간
        </button>
        <button
          type="button"
          aria-pressed={controls.prefs.kind === "tick"}
          onClick={() => useReplayStore.getState().setPlaybackKind(PHONE_SCOPE_KEY, "tick")}
        >
          틱
        </button>
      </div>
      <ReplaySpeedStepper
        mode={controls.mode}
        canStepDown={controls.canStepDown}
        canStepUp={controls.canStepUp}
        onStep={(delta) => useReplayStore.getState().stepPlaybackSpeed(PHONE_SCOPE_KEY, delta)}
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
  const controls = usePlaybackControls(PHONE_SCOPE_KEY);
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
          onSetFilter={(filter) => useReplayStore.getState().setTickFilter(PHONE_SCOPE_KEY, filter)}
          onToggleSkip={() => useReplayStore.getState().toggleSkipIdle(PHONE_SCOPE_KEY)}
        />
      </div>
    </>
  );
}
