import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { CloseIcon, PauseIcon, PlayIcon, StepNextIcon, StepPrevIcon, TargetIcon } from "../../ui/icons";
import { formatReplayClock, formatShortDay } from "../../replay/replayModel";
import {
  parseJumpClockSec,
  type ReplayBarState,
  scrubOverlayFor,
} from "./replayControls";
import { ReplaySettingsControl } from "./ReplaySettingsControl";
import { REPLAY_ARCHIVE_TITLE } from "./ReplayStrip";
import { useTickReplayScrubber } from "./useTickReplayScrubber";

export interface ReplayDesktopBarProps {
  readonly state: ReplayBarState;
  readonly open?: boolean;
  readonly onSwitchToExplore: () => void;
  readonly onExit: () => void;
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
  const [editingClock, setEditingClock] = useState(false);
  const [jumpInput, setJumpInput] = useState("");
  const jumpInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (engine === null) setEditingClock(false);
  }, [engine]);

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
      <ReplaySettingsControl active={active} open={open} />
      <button
        type="button"
        className="replay-btn replay-btn-icon replay-exit"
        data-testid={isTick ? "tick-replay-exit" : "explore-replay-exit"}
        aria-label="실시간 복귀"
        title="실시간 복귀 (Esc)"
        onClick={onExit}
      >
        <CloseIcon size={13} />
      </button>
    </>
  );
}
