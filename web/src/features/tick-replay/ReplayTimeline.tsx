import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { fillsThrough } from "../../journal/replayFills";
import { formatReplayClock } from "../../replay/replayModel";
import { TipDrop } from "../overlay/TipDrop";
import { useOrderWindowAccount } from "../order/useOrderAccount";
import { useFillAccount } from "../replay-fills/useFillAccount";
import { useReplayDayFills } from "../replay-fills/useReplayFills";
import { ReplayFillDots } from "./ReplayFillDots";
import { fillDots } from "./replayFillDots";
import { gapRanges, ratioAtSec, replayGapAt, secAtRatio, volumeMinutes } from "./replayTimeline";
import type { ChartReplayModel } from "./useChartReplayModel";

const TICK_ARROW_SEC = 10;
const TICK_SHIFT_ARROW_SEC = 60;
const EXPLORE_ARROW_SEC = 60;
const EXPLORE_SHIFT_ARROW_SEC = 600;

const DOT_DRAG_PX = 4;

const percent = (ratio: number): string => `${(ratio * 100).toFixed(3)}%`;

interface Hover {
  readonly ratio: number;
}

interface GrabbedDot {
  readonly second: number;
  readonly clientX: number;
}

export function ReplayTimeline({ model }: { readonly model: ChartReplayModel }) {
  const { range, mode, currentSec, day, engine } = model;
  const rootRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const grabbedDotRef = useRef<GrabbedDot | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const tick = mode === "tick";
  const currentMinute = currentSec === null ? null : Math.floor(currentSec / 60);
  const firstMinute = Math.floor(range.startSec / 60);
  const minuteCount = Math.max(1, Math.ceil(range.endSec / 60) - firstMinute);

  const minutes = useMemo(
    () => volumeMinutes(day.meta, range, tick ? currentSec : null),
    [day.meta, range, tick, tick ? currentMinute : null],
  );
  const gaps = useMemo(() => gapRanges(day.meta), [day.meta]);
  const account = useFillAccount(useOrderWindowAccount().current, day.date !== null);
  const dayFills = useReplayDayFills(model.replay.symbol, day.date, account);
  const dotSecond = tick ? currentSec : null;
  const dotCount = dotSecond === null ? dayFills.fills.length : fillsThrough(dayFills.fills, dotSecond).length;
  const dots = useMemo(
    () => fillDots(dotSecond === null ? dayFills.fills : fillsThrough(dayFills.fills, dotSecond), range, dayFills.clock),
    [dayFills.fills, dayFills.clock, range, dotSecond === null, dotCount],
  );
  const maxVolume = useMemo(() => minutes.reduce((max, point) => Math.max(max, point.volume), 0), [minutes]);

  const bars = useMemo(
    () =>
      minutes.map((point) => {
        const height = maxVolume > 0 ? (point.volume / maxVolume) * 100 : 0;
        const done = currentMinute !== null && point.minute <= currentMinute;
        return (
          <rect
            key={point.minute}
            data-minute={point.minute}
            data-done={done ? "true" : undefined}
            x={point.minute - firstMinute + 0.1}
            width={0.8}
            y={100 - height}
            height={height}
          />
        );
      }),
    [minutes, maxVolume, firstMinute, currentMinute],
  );

  useLayoutEffect(() => {
    const root = rootRef.current;
    const head = headRef.current;
    if (root === null) return;
    const paint = (sec: number | null) => {
      if (head !== null) {
        head.hidden = sec === null;
        if (sec !== null) head.style.left = percent(ratioAtSec(sec, range));
      }
      if (sec !== null) {
        root.setAttribute("aria-valuenow", String(Math.round(sec)));
        root.setAttribute("aria-valuetext", formatReplayClock(sec, false));
      }
    };
    if (engine === null) {
      paint(currentSec);
      return;
    }
    return engine.subscribeFrame((frame) => paint(frame.cursorMs / 1_000));
  }, [engine, range, currentSec]);

  const ratioOf = (event: ReactPointerEvent<HTMLDivElement>): number => {
    const rect = event.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    draggingRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    model.pickRatio(ratioOf(event));
  };

  const grabDot = (event: ReactPointerEvent<HTMLButtonElement>, second: number) => {
    if (event.button !== 0) return;
    draggingRef.current = true;
    grabbedDotRef.current = { second, clientX: event.clientX };
    rootRef.current?.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const ratio = ratioOf(event);
    setHover({ ratio });
    if (grabbedDotRef.current !== null) {
      if (Math.abs(event.clientX - grabbedDotRef.current.clientX) < DOT_DRAG_PX) return;
      grabbedDotRef.current = null;
    }
    if (draggingRef.current) model.pickRatio(ratio);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    draggingRef.current = false;
    grabbedDotRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const dot = grabbedDotRef.current;
    endDrag(event);
    if (dot !== null) model.pick(dot.second);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const step = tick
      ? (event.shiftKey ? TICK_SHIFT_ARROW_SEC : TICK_ARROW_SEC)
      : (event.shiftKey ? EXPLORE_SHIFT_ARROW_SEC : EXPLORE_ARROW_SEC);
    const base = currentSec ?? range.startSec;
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = base - step;
    else if (event.key === "ArrowRight") next = base + step;
    else if (event.key === "Home") next = range.startSec;
    else if (event.key === "End") next = range.endSec - 1;
    if (next === null) return;
    event.preventDefault();
    model.pick(Math.max(range.startSec, Math.min(range.endSec - 1, next)));
  };

  const hoverAnchor = (ratio: number) => {
    const box = rootRef.current?.getBoundingClientRect();
    return box && { left: box.left + box.width * ratio, right: box.left + box.width * ratio, top: box.top, bottom: box.bottom };
  };
  const hoverSec = hover === null ? null : secAtRatio(hover.ratio, range);
  const hoverMinute = hoverSec === null ? null : Math.floor(hoverSec / 60);
  const hoverGap = hoverSec === null ? null : replayGapAt(day.meta, hoverSec, tick);
  const hoverVolume = hoverMinute === null || hoverGap !== null
    ? null
    : minutes.find((point) => point.minute === hoverMinute)?.volume ?? null;
  const tipText = hoverSec === null
    ? ""
    : hoverGap !== null
      ? `${formatReplayClock(hoverSec, false).slice(0, 5)} · 자료 끊김`
      : hoverVolume !== null
        ? `${formatReplayClock(hoverSec, false).slice(0, 5)} · 거래량 ${hoverVolume.toLocaleString("ko-KR")}`
        : formatReplayClock(hoverSec, false).slice(0, 5);

  return (
    <div className="chart-replay-timeline-wrap">
      <div
        ref={rootRef}
        className="chart-replay-timeline"
        role="slider"
        tabIndex={0}
        aria-label="재생 시각"
        aria-valuemin={Math.round(range.startSec)}
        aria-valuemax={Math.round(range.endSec)}
        aria-valuenow={currentSec === null ? Math.round(range.startSec) : Math.round(currentSec)}
        aria-valuetext={currentSec === null ? undefined : formatReplayClock(currentSec, false)}
        data-testid="tick-replay-scrubber"
        onPointerDown={onPointerDown}
        onMouseDown={(event) => event.preventDefault()}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={endDrag}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKeyDown}
      >
        <svg
          className="chart-replay-volume"
          viewBox={`0 0 ${minuteCount} 100`}
          preserveAspectRatio="none"
          aria-hidden="true"
          data-testid="chart-replay-volume"
        >
          {bars}
        </svg>
        {gaps.map((gap) => (
          <div
            key={gap.startSec}
            className="chart-replay-gap"
            data-testid="chart-replay-gap"
            style={{
              left: percent(ratioAtSec(gap.startSec, range)),
              width: percent(ratioAtSec(gap.endSec, range) - ratioAtSec(gap.startSec, range)),
            }}
          />
        ))}
        <div ref={headRef} className="chart-replay-head" data-testid="chart-replay-head" hidden={currentSec === null} />
        {hover !== null && (
          <TipDrop anchor={() => hoverAnchor(hover.ratio)} within={() => rootRef.current?.getBoundingClientRect()} placement="top-center" follows contentKey="replay" testId="chart-replay-tip">{tipText}</TipDrop>
        )}
      </div>
      {dots.length > 0 && <ReplayFillDots dots={dots} range={range} onPick={model.pick} onGrab={grabDot} />}
    </div>
  );
}
