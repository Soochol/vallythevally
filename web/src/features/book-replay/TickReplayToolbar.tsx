import { type PointerEvent, type RefObject, useEffect, useRef, useState } from "react";
import type { ActiveTickReplayState } from "../../stores/tickReplay";
import { ChevronIcon, CloseIcon, PauseIcon, PlayIcon, TargetIcon } from "../icons";
import { Popover } from "../overlay/Popover";
import {
  type PlaybackMode,
  type ReplayEngineFrame,
  TICK_REPLAY_RATES,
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
import { REPLAY_ARCHIVE_TITLE } from "./ReplayStrip";

export interface SessionPillSpec {
  readonly kind: "gap" | "vi" | "extended" | "open";
  readonly tone: "danger" | "warning" | "neutral" | "accent";
  readonly label: string;
}

export interface TickReplayScrubberBinding {
  readonly clockRef: RefObject<HTMLSpanElement | null>;
  readonly sessionPillRef: RefObject<HTMLSpanElement | null>;
  readonly fillRef: RefObject<HTMLDivElement | null>;
  readonly thumbRef: RefObject<HTMLDivElement | null>;
  readonly scrubberRef: RefObject<HTMLDivElement | null>;
  readonly startSec: number;
  readonly endSec: number;
  readonly onScrubDown: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onScrubMove: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onScrubUp: () => void;
}

export interface TickReplayDesktopLayerProps {
  readonly active: ActiveTickReplayState;
  readonly symbolName: string;
  readonly onSwitchToExplore: () => void;
  readonly onExit: () => void;
}

export interface PhoneTickReplayBarProps {
  readonly active: ActiveTickReplayState;
  readonly scrubber: TickReplayScrubberBinding;
  readonly onSwitchToExplore: () => void;
  readonly onExit: () => void;
}

export interface PhoneTickReplayScrubberProps {
  readonly active: ActiveTickReplayState;
  readonly scrubber: TickReplayScrubberBinding;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function setText(el: HTMLElement | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

export function sessionPillFor(inGap: boolean, singlePrice: boolean, cursorSec: number): SessionPillSpec {
  if (inGap) return { kind: "gap", tone: "danger", label: "수집 끊김" };
  if (singlePrice) return { kind: "vi", tone: "warning", label: "단일가" };
  if (cursorSec < REGULAR_START_MIN * 60) return { kind: "extended", tone: "neutral", label: "장전" };
  if (cursorSec >= REGULAR_END_MIN * 60) return { kind: "extended", tone: "neutral", label: "장후" };
  return { kind: "open", tone: "accent", label: "정규장" };
}

export function speedChipLabel(mode: PlaybackMode): string {
  return mode.kind === "time" ? `${mode.speed}x` : `${mode.rateHz}틱/s`;
}

export function useTickReplayScrubber(
  active: ActiveTickReplayState | null,
  options: { readonly withMs: boolean },
): TickReplayScrubberBinding {
  const { withMs } = options;
  const clockRef = useRef<HTMLSpanElement>(null);
  const sessionPillRef = useRef<HTMLSpanElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const scrubberRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);

  const session = active?.session ?? null;
  const engine = active?.engine ?? null;
  const activeSecond = active?.control.activeSecond ?? PREMARKET_START_MIN * 60;
  const fallbackSecRef = useRef(activeSecond);
  fallbackSecRef.current = activeSecond;

  const startSec = session?.sessionStartSec ?? PREMARKET_START_MIN * 60;
  const endSec = session?.sessionEndSec ?? REGULAR_END_MIN * 60;
  const spanSec = Math.max(1, endSec - startSec);

  useEffect(() => {
    if (active === null) {
      scrubbingRef.current = false;
      return;
    }

    const paintValues = (cursorSec: number, inGap: boolean, singlePrice: boolean) => {
      const clockText = formatReplayClock(cursorSec, withMs);
      setText(clockRef.current, clockText);
      if (sessionPillRef.current) {
        const pill = sessionPillFor(inGap, singlePrice, cursorSec);
        sessionPillRef.current.dataset.kind = pill.kind;
        sessionPillRef.current.dataset.tone = pill.tone;
        setText(sessionPillRef.current, pill.label);
      }
      const ratio = clamp((cursorSec - startSec) / spanSec, 0, 1);
      const pct = `${(ratio * 100).toFixed(3)}%`;
      if (fillRef.current) fillRef.current.style.width = pct;
      if (thumbRef.current) thumbRef.current.style.left = pct;
      if (scrubberRef.current) {
        scrubberRef.current.setAttribute("aria-valuenow", String(Math.round(cursorSec)));
        scrubberRef.current.setAttribute("aria-valuetext", clockText);
      }
    };

    if (!engine) {
      paintValues(fallbackSecRef.current, false, false);
      return;
    }

    return engine.subscribeFrame((frame: ReplayEngineFrame) => {
      paintValues(frame.cursorMs / 1_000, frame.inGap, frame.singlePrice);
    });
  }, [active !== null, engine, startSec, spanSec, withMs]);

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
    clockRef,
    sessionPillRef,
    fillRef,
    thumbRef,
    scrubberRef,
    startSec,
    endSec,
    onScrubDown,
    onScrubMove,
    onScrubUp,
  };
}

export function TickSpeedMenu({ active }: { readonly active: ActiveTickReplayState }) {
  const { engine, control } = active;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (engine === null) setOpen(false);
  }, [engine]);

  const setTimeSpeed = (speed: WorkspaceTimeSpeed) => {
    const skipIdleMs = control.mode.kind === "time" ? control.mode.skipIdleMs : null;
    engine?.setMode({ kind: "time", speed, skipIdleMs });
    setOpen(false);
  };

  const setTickRate = (rateHz: TickReplayRate) => {
    const filter = control.mode.kind === "tick" ? control.mode.filter : "all";
    engine?.setMode({ kind: "tick", rateHz, filter });
    setOpen(false);
  };

  const switchToTime = () => {
    if (control.mode.kind === "time") return;
    engine?.setMode({ kind: "time", speed: 1, skipIdleMs: null });
  };

  const switchToTick = () => {
    if (control.mode.kind === "tick") return;
    engine?.setMode({ kind: "tick", rateHz: 5, filter: "all" });
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="replay-btn replay-speed"
        data-testid="tick-replay-speed-trigger"
        aria-label="재생 배속"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={engine === null}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{speedChipLabel(control.mode)}</span>
        <ChevronIcon size={10} />
      </button>
      {open && engine !== null && (
        <Popover
          anchor={triggerRef}
          onClose={() => setOpen(false)}
          role="menu"
          aria-label="재생 배속"
          placement="bottom"
          className="topbar-popover replay-speed-menu"
        >
          <div className="replay-speed-seg" role="group" aria-label="재생 방식" data-testid="tick-replay-mode-switch">
            <button type="button" aria-pressed={control.mode.kind === "time"} onClick={switchToTime}>
              시간
            </button>
            <button type="button" aria-pressed={control.mode.kind === "tick"} onClick={switchToTick}>
              틱
            </button>
          </div>
          {control.mode.kind === "time" ? (
            <div className="replay-speed-grid" role="group" aria-label="배속 선택" data-testid="tick-replay-time-speeds">
              {WORKSPACE_TIME_SPEEDS.map((sp) => {
                const selected = control.mode.kind === "time" && control.mode.speed === sp;
                return (
                  <button
                    key={sp}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    aria-pressed={selected}
                    onClick={() => setTimeSpeed(sp)}
                  >
                    {`${sp}x`}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="replay-speed-grid" role="group" aria-label="틱 속도 선택" data-testid="tick-replay-tick-rates">
              {TICK_REPLAY_RATES.map((rate) => {
                const selected = control.mode.kind === "tick" && control.mode.rateHz === rate;
                return (
                  <button
                    key={rate}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    aria-pressed={selected}
                    onClick={() => setTickRate(rate)}
                  >
                    {`${rate}틱/s`}
                  </button>
                );
              })}
            </div>
          )}
        </Popover>
      )}
    </>
  );
}

export function TickReplayDesktopLayer({
  active,
  symbolName,
  onSwitchToExplore,
  onExit,
}: TickReplayDesktopLayerProps) {
  const { target, load, engine, isArchive, control } = active;
  const scrubber = useTickReplayScrubber(active, { withMs: true });

  return (
    <>
      <button
        type="button"
        className="replay-btn replay-explore-switch"
        data-testid="replay-mode-explore"
        aria-label="포인터 탐색"
        title="틱 재생을 멈추고 포인터 탐색으로 전환"
        onClick={onSwitchToExplore}
      >
        <TargetIcon size={13} />
        <span className="replay-w-xl">탐색</span>
      </button>
      <span className="replay-sep" aria-hidden="true" />
      <button
        type="button"
        className="replay-btn replay-mono replay-w-xl"
        data-testid="tick-replay-step-prev"
        aria-label="이전 틱"
        disabled={engine === null}
        onClick={() => engine?.stepTick(-1)}
      >
        −1틱
      </button>
      <button
        type="button"
        className="replay-btn replay-play"
        data-testid="tick-replay-play"
        data-playing={control.playing ? "true" : "false"}
        aria-label={control.playing ? "멈춤" : "재생"}
        title={control.playing ? "멈춤 (Space)" : "재생 (Space)"}
        disabled={engine === null}
        onClick={() => engine?.togglePlay()}
      >
        {control.playing ? <PauseIcon size={11} /> : <PlayIcon size={10} />}
      </button>
      <button
        type="button"
        className="replay-btn replay-mono replay-w-xl"
        data-testid="tick-replay-step-next"
        aria-label="다음 틱"
        disabled={engine === null}
        onClick={() => engine?.stepTick(1)}
      >
        +1틱
      </button>
      <span className="replay-sep replay-w-lg" aria-hidden="true" />
      <span className="replay-sym replay-w-lg" data-testid="tick-replay-symbol">{symbolName}</span>
      <span className="replay-date replay-w-xl" data-testid="tick-replay-date">{formatShortDay(target.date)}</span>
      <span ref={scrubber.clockRef} className="replay-clock" data-testid="tick-replay-clock">
        {formatReplayClock(control.activeSecond, true)}
      </span>
      <span
        ref={scrubber.sessionPillRef}
        className="ui-badge replay-pill replay-w-lg"
        data-testid="tick-replay-session"
        data-kind="open"
        data-tone="accent"
      >
        정규장
      </span>
      {isArchive && (
        <span
          className="ui-badge replay-badge-archive replay-w-lg"
          data-tone="warning"
          data-testid="tick-replay-archive-badge"
          title={REPLAY_ARCHIVE_TITLE}
        >
          KRX 단독
        </span>
      )}
      {(load.kind === "loading" || control.buffering) && (
        <span className="replay-status" data-testid="tick-replay-buffering">불러오는 중</span>
      )}
      {load.kind === "empty" && (
        <span className="replay-status" data-testid="tick-replay-error">{load.reason}</span>
      )}
      {load.kind === "error" && (
        <span className="replay-status" data-tone="error" data-testid="tick-replay-error">{load.message}</span>
      )}
      <span className="replay-edge replay-w-xl" data-testid="tick-replay-start-edge">{formatReplayHM(scrubber.startSec)}</span>
      <div
        ref={scrubber.scrubberRef}
        className="replay-scrub"
        role="slider"
        tabIndex={0}
        aria-label="재생 시각 스크러버"
        aria-valuemin={scrubber.startSec}
        aria-valuemax={scrubber.endSec}
        aria-valuenow={control.activeSecond}
        aria-valuetext={formatReplayClock(control.activeSecond, true)}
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
      </div>
      <span className="replay-edge replay-w-xl" data-testid="tick-replay-end-edge">{formatReplayHM(scrubber.endSec)}</span>
      <TickSpeedMenu active={active} />
      <button
        type="button"
        className="replay-btn replay-btn-icon replay-exit"
        data-testid="tick-replay-exit"
        aria-label="실시간 복귀"
        title="실시간 복귀 (Esc)"
        onClick={onExit}
      >
        <CloseIcon size={13} />
      </button>
    </>
  );
}

export function PhoneTickReplayBar({
  active,
  scrubber,
  onSwitchToExplore,
  onExit,
}: PhoneTickReplayBarProps) {
  const { load, engine, isArchive, control } = active;

  return (
    <>
      <button
        type="button"
        className="replay-btn replay-btn-icon"
        data-testid="replay-mode-explore"
        aria-label="포인터 탐색"
        title="틱 재생을 멈추고 포인터 탐색으로 전환"
        onClick={onSwitchToExplore}
      >
        <TargetIcon size={14} />
      </button>
      <button
        type="button"
        className="replay-btn replay-play"
        data-testid="tick-replay-play"
        data-playing={control.playing ? "true" : "false"}
        aria-label={control.playing ? "멈춤" : "재생"}
        disabled={engine === null}
        onClick={() => engine?.togglePlay()}
      >
        {control.playing ? <PauseIcon size={12} /> : <PlayIcon size={11} />}
      </button>
      <span ref={scrubber.clockRef} className="replay-clock" data-testid="tick-replay-clock">
        {formatReplayClock(control.activeSecond, false)}
      </span>
      <span
        ref={scrubber.sessionPillRef}
        className="ui-badge replay-pill"
        data-testid="tick-replay-session"
        data-kind="open"
        data-tone="accent"
      >
        정규장
      </span>
      {isArchive && (
        <span
          className="ui-badge replay-badge-archive"
          data-tone="warning"
          data-testid="tick-replay-archive-badge"
          title={REPLAY_ARCHIVE_TITLE}
        >
          KRX 단독
        </span>
      )}
      {(load.kind === "loading" || control.buffering) && (
        <span className="replay-status" data-testid="tick-replay-buffering">불러오는 중</span>
      )}
      {load.kind === "empty" && (
        <span className="replay-status" data-testid="tick-replay-error">{load.reason}</span>
      )}
      {load.kind === "error" && (
        <span className="replay-status" data-tone="error" data-testid="tick-replay-error">{load.message}</span>
      )}
      <span className="replay-fill" aria-hidden="true" />
      <TickSpeedMenu active={active} />
      <button
        type="button"
        className="replay-btn replay-btn-icon replay-exit"
        data-testid="tick-replay-exit"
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
      </div>
      <span className="replay-edge" data-testid="tick-replay-end-edge">{formatReplayHM(scrubber.endSec)}</span>
    </>
  );
}
