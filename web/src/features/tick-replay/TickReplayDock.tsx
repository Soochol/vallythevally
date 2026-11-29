import { type PointerEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { WindowId } from "../../layout/kinds";
import type { ActiveTickReplayState } from "../../stores/tickReplay";
import { formatReplayAt, REPLAY_ARCHIVE_TITLE } from "../book-replay/ReplayStrip";
import { GripIcon, PauseIcon, PlayIcon } from "../icons";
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
import "./tickReplayDock.css";

export interface DockPos {
  readonly x: number;
  readonly y: number;
}

interface DraggableDockProps {
  readonly mode: "explore" | "tick";
  readonly testId: string;
  readonly ariaLabel: string;
  readonly playing?: boolean;
  readonly anchorCellId?: WindowId;
  readonly workspaceRef: RefObject<HTMLElement | null>;
  readonly pos: DockPos | null;
  readonly onPosChange: (next: DockPos | null) => void;
  readonly children: ReactNode;
}

export interface ExploreReplayDockProps {
  readonly symbolName: string | null;
  readonly pointedAt: UnixSeconds | null;
  readonly canStartTick: boolean;
  readonly startDisabledReason?: string;
  readonly anchorCellId: WindowId;
  readonly workspaceRef: RefObject<HTMLElement | null>;
  readonly pos: DockPos | null;
  readonly onPosChange: (next: DockPos | null) => void;
  readonly onStartTick: () => void;
  readonly onExit: () => void;
}

interface TickReplayDockProps {
  readonly active: ActiveTickReplayState;
  readonly symbolName: string;
  readonly workspaceRef: RefObject<HTMLElement | null>;
  readonly pos: DockPos | null;
  readonly onPosChange: (next: DockPos | null) => void;
  readonly onSwitchToExplore: () => void;
  readonly onExit: () => void;
}

const EDGE_MARGIN = 8;
const INTERACTIVE_DOCK_CONTROL = "button:not([data-drag-handle]), [role='slider'], input, select, textarea, a";

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function setText(el: HTMLElement | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

function isInteractiveDockControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_DOCK_CONTROL) !== null;
}

function sessionPillFor(inGap: boolean, singlePrice: boolean, cursorSec: number): { readonly kind: string; readonly label: string } {
  if (inGap) return { kind: "gap", label: "수집 끊김" };
  if (singlePrice) return { kind: "vi", label: "단일가" };
  if (cursorSec < REGULAR_START_MIN * 60) return { kind: "extended", label: "장전" };
  if (cursorSec >= REGULAR_END_MIN * 60) return { kind: "extended", label: "장후" };
  return { kind: "open", label: "정규장" };
}

function DraggableReplayDock({
  mode,
  testId,
  ariaLabel,
  playing,
  anchorCellId,
  workspaceRef,
  pos,
  onPosChange,
  children,
}: DraggableDockProps) {
  const dockRef = useRef<HTMLElement>(null);
  const [dragging, setDragging] = useState(false);
  const [anchorPos, setAnchorPos] = useState<DockPos | null>(null);
  const posRef = useRef(pos);
  posRef.current = pos;
  const onPosChangeRef = useRef(onPosChange);
  onPosChangeRef.current = onPosChange;
  const dragRef = useRef<{
    readonly pointerId: number;
    readonly originX: number;
    readonly originY: number;
    readonly startX: number;
    readonly startY: number;
    readonly maxX: number;
    readonly maxY: number;
  } | null>(null);

  useLayoutEffect(() => {
    const workspace = workspaceRef.current;
    const dock = dockRef.current;
    if (!workspace || !dock || pos !== null || anchorCellId === undefined) {
      setAnchorPos(null);
      return;
    }
    const updateAnchor = () => {
      const chartEl = workspace.querySelector<HTMLElement>(`[data-cell="${anchorCellId}"]`);
      if (!chartEl) {
        setAnchorPos(null);
        return;
      }
      const chartRect = chartEl.getBoundingClientRect();
      const wsRect = workspace.getBoundingClientRect();
      const dockRect = dock.getBoundingClientRect();
      if (chartRect.width <= 0 || chartRect.height <= 0 || dockRect.width <= 0 || dockRect.height <= 0) return;
      const chartLeft = chartRect.left - wsRect.left - workspace.clientLeft;
      const chartTop = chartRect.top - wsRect.top - workspace.clientTop;
      const maxX = Math.max(EDGE_MARGIN, workspace.clientWidth - dockRect.width - EDGE_MARGIN);
      const maxY = Math.max(EDGE_MARGIN, workspace.clientHeight - dockRect.height - EDGE_MARGIN);
      const nextX = clamp(chartLeft + (chartRect.width - dockRect.width) / 2, EDGE_MARGIN, maxX);
      const nextY = clamp(chartTop + chartRect.height - dockRect.height - EDGE_MARGIN, EDGE_MARGIN, maxY);
      setAnchorPos((prev) => (prev !== null && Math.abs(prev.x - nextX) < 0.5 && Math.abs(prev.y - nextY) < 0.5 ? prev : { x: nextX, y: nextY }));
    };
    updateAnchor();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateAnchor);
    observer.observe(workspace);
    observer.observe(dock);
    const chartEl = workspace.querySelector<HTMLElement>(`[data-cell="${anchorCellId}"]`);
    if (chartEl) observer.observe(chartEl);
    return () => observer.disconnect();
  }, [workspaceRef, pos, anchorCellId]);

  useEffect(() => {
    const workspace = workspaceRef.current;
    const dock = dockRef.current;
    if (!workspace || !dock || typeof ResizeObserver === "undefined") return;
    const clampToWorkspace = () => {
      const prev = posRef.current;
      if (prev === null) return;
      const dockRect = dock.getBoundingClientRect();
      const maxX = Math.max(EDGE_MARGIN, workspace.clientWidth - dockRect.width - EDGE_MARGIN);
      const maxY = Math.max(EDGE_MARGIN, workspace.clientHeight - dockRect.height - EDGE_MARGIN);
      const nextX = clamp(prev.x, EDGE_MARGIN, maxX);
      const nextY = clamp(prev.y, EDGE_MARGIN, maxY);
      if (nextX !== prev.x || nextY !== prev.y) {
        onPosChangeRef.current({ x: nextX, y: nextY });
      }
    };
    const observer = new ResizeObserver(clampToWorkspace);
    observer.observe(workspace);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [workspaceRef]);

  const onDockPointerDown = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.button !== 0 || isInteractiveDockControl(event.target)) return;
    const dock = dockRef.current;
    const workspace = workspaceRef.current;
    if (!dock || !workspace) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const dockRect = dock.getBoundingClientRect();
    const wsRect = workspace.getBoundingClientRect();
    dragRef.current = {
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      startX: dockRect.left - wsRect.left - workspace.clientLeft,
      startY: dockRect.top - wsRect.top - workspace.clientTop,
      maxX: Math.max(EDGE_MARGIN, workspace.clientWidth - dockRect.width - EDGE_MARGIN),
      maxY: Math.max(EDGE_MARGIN, workspace.clientHeight - dockRect.height - EDGE_MARGIN),
    };
    setDragging(true);
  };

  const onDockPointerMove = (event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    onPosChange({
      x: clamp(drag.startX + event.clientX - drag.originX, EDGE_MARGIN, drag.maxX),
      y: clamp(drag.startY + event.clientY - drag.originY, EDGE_MARGIN, drag.maxY),
    });
  };

  const onDockPointerEnd = (event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const effectivePos = pos ?? anchorPos;
  const posStyle = effectivePos === null
    ? undefined
    : { left: `${effectivePos.x}px`, top: `${effectivePos.y}px`, bottom: "auto", transform: "none" };

  return (
    <section
      ref={dockRef}
      className="trd-dock"
      role="region"
      aria-label={ariaLabel}
      data-testid={testId}
      data-replay-dock=""
      data-mode={mode}
      data-playing={playing === undefined ? undefined : playing ? "true" : "false"}
      data-dragging={dragging ? "true" : "false"}
      style={posStyle}
      onPointerDown={onDockPointerDown}
      onPointerMove={onDockPointerMove}
      onPointerUp={onDockPointerEnd}
      onPointerCancel={onDockPointerEnd}
      onLostPointerCapture={onDockPointerEnd}
    >
      {children}
    </section>
  );
}

export function ExploreReplayDock({
  symbolName,
  pointedAt,
  canStartTick,
  startDisabledReason,
  anchorCellId,
  workspaceRef,
  pos,
  onPosChange,
  onStartTick,
  onExit,
}: ExploreReplayDockProps) {
  return (
    <DraggableReplayDock
      mode="explore"
      testId="explore-replay-dock"
      ariaLabel="복기 탐색 바"
      anchorCellId={anchorCellId}
      workspaceRef={workspaceRef}
      pos={pos}
      onPosChange={onPosChange}
    >
      <div className="trd-row">
        <button
          type="button"
          className="trd-grip"
          data-drag-handle=""
          data-testid="explore-replay-drag-handle"
          aria-label="리모콘 옮기기"
          title="끌어서 리모콘 옮기기"
        >
          <GripIcon size={14} />
        </button>

        <div className="trd-seg" role="group" aria-label="복기 방식" data-testid="replay-mode-switch">
          <button
            type="button"
            className="trd-seg-btn"
            data-testid="replay-mode-explore"
            aria-pressed="true"
          >
            포인터 탐색
          </button>
          <button
            type="button"
            className="trd-seg-btn"
            data-testid="replay-mode-tick"
            aria-pressed="false"
            disabled={!canStartTick}
            title={canStartTick ? "가리킨 봉에서 틱 재생 시작 (Space)" : startDisabledReason}
            onClick={onStartTick}
          >
            틱 재생
          </button>
        </div>

        <div className="trd-meta">
          {pointedAt !== null && symbolName !== null ? (
            <>
              <span className="trd-symbol" data-testid="explore-replay-symbol">{symbolName}</span>
              <span className="trd-clock trd-explore-clock" data-testid="explore-replay-time">
                {formatReplayAt(pointedAt)}
              </span>
              <span className="ui-badge trd-pill" data-kind="open" data-tone="accent">1분 스냅샷</span>
            </>
          ) : (
            <span className="trd-hint-text" data-testid="explore-replay-guide">
              분봉 차트를 가리키면 그 시각 호가 · Space로 틱 재생
            </span>
          )}
        </div>

        <div className="trd-actions">
          <button
            type="button"
            className="trd-btn trd-play trd-start-tick"
            data-testid="explore-replay-start-tick"
            disabled={!canStartTick}
            title={canStartTick ? "가리킨 봉 시각부터 틱 재생 (Space)" : startDisabledReason}
            onClick={onStartTick}
          >
            <PlayIcon size={10} />
            <kbd className="trd-space-kbd">Space</kbd>{" "}
            <span>여기서 틱 재생</span>
          </button>
          <button
            type="button"
            className="trd-btn trd-exit"
            data-testid="explore-replay-exit"
            onClick={onExit}
          >
            실시간 복귀
          </button>
        </div>
      </div>
    </DraggableReplayDock>
  );
}

export function TickReplayDock({
  active,
  symbolName,
  workspaceRef,
  pos,
  onPosChange,
  onSwitchToExplore,
  onExit,
}: TickReplayDockProps) {
  const { target, load, session, engine, isArchive, control } = active;
  const clockRef = useRef<HTMLSpanElement>(null);
  const sessionPillRef = useRef<HTMLSpanElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const scrubberRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);

  const startSec = session?.sessionStartSec ?? PREMARKET_START_MIN * 60;
  const endSec = session?.sessionEndSec ?? REGULAR_END_MIN * 60;
  const spanSec = Math.max(1, endSec - startSec);

  useEffect(() => {
    const paint = (frame: ReplayEngineFrame) => {
      const cursorSec = frame.cursorMs / 1_000;
      setText(clockRef.current, formatReplayClock(cursorSec, true));
      if (sessionPillRef.current) {
        const pill = sessionPillFor(frame.inGap, frame.singlePrice, cursorSec);
        sessionPillRef.current.dataset.kind = pill.kind;
        sessionPillRef.current.dataset.tone = pill.kind === "open" ? "accent" : pill.kind === "vi" ? "warning" : pill.kind === "gap" ? "danger" : "neutral";
        setText(sessionPillRef.current, pill.label);
      }
      const ratio = clamp((cursorSec - startSec) / spanSec, 0, 1);
      const pct = `${(ratio * 100).toFixed(3)}%`;
      if (fillRef.current) fillRef.current.style.width = pct;
      if (thumbRef.current) thumbRef.current.style.left = pct;
      if (scrubberRef.current) scrubberRef.current.setAttribute("aria-valuenow", String(Math.round(cursorSec)));
    };

    if (!engine) {
      setText(clockRef.current, formatReplayClock(control.activeSecond, true));
      if (sessionPillRef.current) {
        const pill = sessionPillFor(false, false, control.activeSecond);
        sessionPillRef.current.dataset.kind = pill.kind;
        sessionPillRef.current.dataset.tone = pill.kind === "open" ? "accent" : pill.kind === "vi" ? "warning" : pill.kind === "gap" ? "danger" : "neutral";
        setText(sessionPillRef.current, pill.label);
      }
      const ratio = clamp((control.activeSecond - startSec) / spanSec, 0, 1);
      const pct = `${(ratio * 100).toFixed(3)}%`;
      if (fillRef.current) fillRef.current.style.width = pct;
      if (thumbRef.current) thumbRef.current.style.left = pct;
      return;
    }

    return engine.subscribeFrame(paint);
  }, [engine, startSec, spanSec]);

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

  const setMode = (mode: PlaybackMode) => {
    engine?.setMode(mode);
  };

  const setTimeSpeed = (speed: WorkspaceTimeSpeed) => {
    const skipIdleMs = control.mode.kind === "time" ? control.mode.skipIdleMs : null;
    setMode({ kind: "time", speed, skipIdleMs });
  };

  const setTickRate = (rateHz: TickReplayRate) => {
    const filter = control.mode.kind === "tick" ? control.mode.filter : "all";
    setMode({ kind: "tick", rateHz, filter });
  };

  const switchToTime = () => {
    if (control.mode.kind === "time") return;
    setMode({ kind: "time", speed: 1, skipIdleMs: null });
  };

  const switchToTick = () => {
    if (control.mode.kind === "tick") return;
    setMode({ kind: "tick", rateHz: 5, filter: "all" });
  };

  return (
    <DraggableReplayDock
      mode="tick"
      testId="tick-replay-dock"
      ariaLabel="틱 복기 재생 리모콘"
      playing={control.playing}
      workspaceRef={workspaceRef}
      pos={pos}
      onPosChange={onPosChange}
    >
      <div className="trd-row">
        <button
          type="button"
          className="trd-grip"
          data-drag-handle=""
          data-testid="tick-replay-drag-handle"
          aria-label="리모콘 옮기기"
          title="끌어서 리모콘 옮기기"
        >
          <GripIcon size={14} />
        </button>

        <div className="trd-seg" role="group" aria-label="복기 방식" data-testid="replay-mode-switch">
          <button
            type="button"
            className="trd-seg-btn"
            data-testid="replay-mode-explore"
            aria-pressed="false"
            title="틱 재생을 멈추고 포인터 탐색으로 전환"
            onClick={onSwitchToExplore}
          >
            포인터 탐색
          </button>
          <button
            type="button"
            className="trd-seg-btn"
            data-testid="replay-mode-tick"
            aria-pressed="true"
          >
            틱 재생
          </button>
        </div>

        <div className="trd-meta">
          <span className="trd-symbol" data-testid="tick-replay-symbol">{symbolName}</span>
          <span className="trd-date" data-testid="tick-replay-date">{formatShortDay(target.date)}</span>
          <span ref={clockRef} className="trd-clock" data-testid="tick-replay-clock">
            {formatReplayClock(control.activeSecond, true)}
          </span>
          <span ref={sessionPillRef} className="ui-badge trd-pill" data-testid="tick-replay-session" data-kind="open" data-tone="accent">
            정규장
          </span>
          {isArchive && (
            <span className="ui-badge trd-badge-archive" data-tone="warning" data-testid="tick-replay-archive-badge" title={REPLAY_ARCHIVE_TITLE}>
              KRX 단독
            </span>
          )}
          {(load.kind === "loading" || control.buffering) && (
            <span className="trd-status-note" data-testid="tick-replay-buffering">불러오는 중</span>
          )}
          {load.kind === "empty" && (
            <span className="trd-status-note" data-testid="tick-replay-error">{load.reason}</span>
          )}
          {load.kind === "error" && (
            <span className="trd-status-note" data-tone="error" data-testid="tick-replay-error">{load.message}</span>
          )}
        </div>

        <button
          type="button"
          className="trd-btn trd-exit"
          data-testid="tick-replay-exit"
          onClick={onExit}
        >
          실시간 복귀
        </button>
      </div>

      <div className="trd-row">
        <div className="trd-controls">
          <div className="trd-transport" role="group" aria-label="틱 복기 재생 제어">
            <button
              type="button"
              className="trd-btn trd-mono"
              data-testid="tick-replay-step-prev"
              aria-label="이전 틱"
              disabled={engine === null}
              onClick={() => engine?.stepTick(-1)}
            >
              -1틱
            </button>
            <button
              type="button"
              className="trd-btn trd-play"
              data-testid="tick-replay-play"
              data-playing={control.playing ? "true" : "false"}
              disabled={engine === null}
              onClick={() => engine?.togglePlay()}
            >
              {control.playing ? <PauseIcon size={12} /> : <PlayIcon size={10} />}
              <span>{control.playing ? "멈춤" : "재생"}</span>
            </button>
            <button
              type="button"
              className="trd-btn trd-mono"
              data-testid="tick-replay-step-next"
              aria-label="다음 틱"
              disabled={engine === null}
              onClick={() => engine?.stepTick(1)}
            >
              +1틱
            </button>
          </div>

          <div className="trd-seg" role="group" aria-label="재생 방식" data-testid="tick-replay-mode-switch">
            <button
              type="button"
              className="trd-seg-btn"
              aria-pressed={control.mode.kind === "time"}
              disabled={engine === null}
              onClick={switchToTime}
            >
              시간
            </button>
            <button
              type="button"
              className="trd-seg-btn"
              aria-pressed={control.mode.kind === "tick"}
              disabled={engine === null}
              onClick={switchToTick}
            >
              틱
            </button>
          </div>

          {control.mode.kind === "time" ? (
            <div className="trd-seg trd-mono" role="group" aria-label="배속 선택" data-testid="tick-replay-time-speeds">
              {WORKSPACE_TIME_SPEEDS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  className="trd-seg-btn"
                  aria-pressed={control.mode.kind === "time" && control.mode.speed === sp}
                  disabled={engine === null}
                  onClick={() => setTimeSpeed(sp)}
                >
                  {`${sp}x`}
                </button>
              ))}
            </div>
          ) : (
            <div className="trd-seg trd-mono" role="group" aria-label="틱 속도 선택" data-testid="tick-replay-tick-rates">
              {TICK_REPLAY_RATES.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  className="trd-seg-btn"
                  aria-pressed={control.mode.kind === "tick" && control.mode.rateHz === rate}
                  disabled={engine === null}
                  onClick={() => setTickRate(rate)}
                >
                  {`${rate}틱/s`}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="trd-scrub-row">
        <span className="trd-scrub-edge">{formatReplayHM(startSec)}</span>
        <div
          ref={scrubberRef}
          className="trd-scrubber"
          role="slider"
          tabIndex={0}
          aria-label="재생 시각 스크러버"
          aria-valuemin={startSec}
          aria-valuemax={endSec}
          aria-valuenow={control.activeSecond}
          aria-disabled={engine === null ? "true" : undefined}
          data-testid="tick-replay-scrubber"
          onPointerDown={onScrubDown}
          onPointerMove={onScrubMove}
          onPointerUp={onScrubUp}
          onPointerCancel={onScrubUp}
        >
          <div className="trd-scrubber-rail">
            <div ref={fillRef} className="trd-scrubber-fill" />
          </div>
          <div ref={thumbRef} className="trd-scrubber-thumb" />
        </div>
        <span className="trd-scrub-edge">{formatReplayHM(endSec)}</span>
      </div>
    </DraggableReplayDock>
  );
}
