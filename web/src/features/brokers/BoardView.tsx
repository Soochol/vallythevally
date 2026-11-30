import { type CSSProperties, memo, type PointerEvent, type UIEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { MINUS } from "../../lib/format";
import type { BrokerCards } from "../../stores/layout";
import { formatClock, formatQuantity, withSign } from "../market-window/format";
import { visibleRowRange } from "../order/priceRange";
import { barBins, barBinSeconds, barPeakWithoutFirst, type BrokerTrackEvent, cumulativeUntil, eventsUntil, isForeignBroker, TOP_BROKER_LIMIT, type BoardAxis, type BrokerTrack } from "./board";
import { axisGapRanges, type AxisGapRange } from "./history";

const signed = (value: number) => withSign(value, formatQuantity(Math.abs(value)).replace("-", MINUS));
const signedTone = (value: number) => (value > 0 ? "up" : value < 0 ? "down" : "none");
const BAR_VIEW_WIDTH = 184;
const NUMBER_ROW_HEIGHT_PX = 16;
const NUMBER_ROW_OVERSCAN = 16;
const NUMBER_VIEWPORT_HEIGHT_PX = 104;
const CURSOR_STEP_SECONDS = 60;
const EMPTY_OVERFLOW: readonly BrokerTrack[] = [];

export function quantizeCursorTime(axis: BoardAxis, ratio: number, stepSeconds: number): UnixSeconds {
  const span = axis.to - axis.from;
  if (span <= 0) return axis.from;
  const step = Math.max(1, stepSeconds);
  const offset = Math.max(0, Math.min(span, ratio * span));
  const bucketStart = axis.from + Math.floor(offset / step) * step;
  return Math.min(axis.to, bucketStart + step - 1);
}

const CardBarsPlot = memo(function CardBarsPlot({ bins, peak, height }: { bins: readonly number[]; peak: number; height: number }) {
  const mid = height / 2;
  const maxBar = mid - 2;
  const count = Math.max(bins.length, 1);
  const slotWidth = BAR_VIEW_WIDTH / count;
  const barWidth = Math.max(1.5, Math.min(3, slotWidth - 0.8));
  return (
    <svg viewBox={`0 0 ${BAR_VIEW_WIDTH} ${height}`} width="100%" height={height} preserveAspectRatio="none" aria-hidden>
      <line x1={0} x2={BAR_VIEW_WIDTH} y1={mid} y2={mid} stroke="var(--line-strong)" vectorEffect="non-scaling-stroke" />
      {bins.map((value, index) => {
        if (value === 0) return null;
        const barHeight = Math.max(1, Math.min(maxBar, (Math.abs(value) / peak) * maxBar));
        const x = (index / count) * BAR_VIEW_WIDTH;
        const y = value > 0 ? mid - barHeight : mid;
        return <rect key={index} x={x} y={y} width={barWidth} height={barHeight} fill={value > 0 ? "var(--up)" : "var(--down)"} />;
      })}
    </svg>
  );
});

const CardGapLayer = memo(function CardGapLayer({ ranges }: { ranges: readonly AxisGapRange[] }) {
  if (ranges.length === 0) return null;
  return (
    <span className="br-gaps" aria-hidden>
      {ranges.map((range, index) => (
        <span key={index} className="br-gap" data-testid="broker-gap" style={{ left: `${range.left}%`, width: `${range.width}%` }} />
      ))}
    </span>
  );
});

const BrokerNumberRows = memo(function BrokerNumberRows({ rows, mode }: { rows: readonly BrokerTrackEvent[]; mode: "both" | "numbers" }) {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(NUMBER_VIEWPORT_HEIGHT_PX);

  const handleScroll = useCallback((event: UIEvent<HTMLSpanElement>) => {
    const el = event.currentTarget;
    const nextTop = Math.floor(el.scrollTop / NUMBER_ROW_HEIGHT_PX) * NUMBER_ROW_HEIGHT_PX;
    const nextHeight = el.clientHeight || NUMBER_VIEWPORT_HEIGHT_PX;
    setScrollTop((prev) => (prev === nextTop ? prev : nextTop));
    setViewportHeight((prev) => (prev === nextHeight ? prev : nextHeight));
  }, []);

  const windowed = mode === "numbers" && rows.length > 0;
  const range = windowed
    ? visibleRowRange(scrollTop, viewportHeight, rows.length, NUMBER_ROW_HEIGHT_PX, NUMBER_ROW_OVERSCAN)
    : { start: 0, end: rows.length };
  const visible = windowed ? rows.slice(range.start, range.end) : rows;
  const paddingTop = windowed ? range.start * NUMBER_ROW_HEIGHT_PX : 0;
  const paddingBottom = windowed ? (rows.length - range.end) * NUMBER_ROW_HEIGHT_PX : 0;

  return (
    <span
      className="br-nums"
      data-testid="broker-numbers"
      data-mode={mode}
      onScroll={mode === "numbers" ? handleScroll : undefined}
      onClick={(event) => {
        if (mode === "numbers" && event.target === event.currentTarget && event.nativeEvent.offsetX >= event.currentTarget.clientWidth) {
          event.stopPropagation();
        }
      }}
    >
      {rows.length === 0 ? (
        <span className="br-num-row"><i>-</i></span>
      ) : windowed ? (
        <span className="br-nums-list" style={{ paddingTop, paddingBottom }}>
          {visible.map((event) => (
            <span key={event.t} className="br-num-row" data-testid="broker-number-row">
              <i>{formatClock(event.t).slice(0, 5)}</i>
              <em data-tone={signedTone(event.net)}>{signed(event.net)}</em>
              <em className="br-num-cum" data-tone={signedTone(event.cumulative)}>{signed(event.cumulative)}</em>
            </span>
          ))}
        </span>
      ) : (
        visible.map((event) => (
          <span key={event.t} className="br-num-row" data-testid="broker-number-row">
            <i>{formatClock(event.t).slice(0, 5)}</i>
            <em data-tone={signedTone(event.net)}>{signed(event.net)}</em>
            <em className="br-num-cum" data-tone={signedTone(event.cumulative)}>{signed(event.cumulative)}</em>
          </span>
        ))
      )}
    </span>
  );
});

const BrokerCard = memo(function BrokerCard({
  track,
  axis,
  gapRanges,
  mode,
  binSeconds,
  cursor,
  showCursor,
  dimFuture,
  selected,
  outside = false,
  onSelect,
  onHoverRatio,
}: {
  track: BrokerTrack;
  axis: BoardAxis;
  gapRanges: readonly AxisGapRange[];
  mode: BrokerCards;
  binSeconds: number;
  cursor: UnixSeconds | null;
  showCursor: boolean;
  dimFuture: boolean;
  selected: boolean;
  outside?: boolean;
  onSelect(code: string): void;
  onHoverRatio(ratio: number | null): void;
}) {
  const barHeight = mode === "both" ? 46 : 64;
  const { bins, peak } = useMemo(
    () => ({ bins: barBins(track, axis, binSeconds), peak: barPeakWithoutFirst(track, axis, binSeconds) }),
    [track, axis, binSeconds],
  );
  const cumulative = cumulativeUntil(track, cursor);
  const rows = useMemo(
    () => (mode === "bars" ? [] : eventsUntil(track, cursor, mode === "numbers" ? track.events.length : 4)),
    [track, cursor, mode],
  );
  const foreign = isForeignBroker(track.name);

  const handleMove = (event: PointerEvent<HTMLSpanElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (event.clientX - rect.left) / rect.width;
    if (ratio < 0 || ratio > 1) {
      onHoverRatio(null);
      return;
    }
    onHoverRatio(ratio);
  };

  return (
    <button type="button" className="br-card" data-testid="broker-card" data-broker={track.name} data-outside={outside ? "" : undefined} aria-pressed={selected} onClick={() => onSelect(track.code)}>
      <div className="br-card-head">
        <span className="br-card-name">
          <b>{track.name}</b>
          {foreign && <span className="br-fb">외</span>}
        </span>
        <span className="br-card-cum" data-testid="broker-cumulative" data-tone={cumulative === null ? "none" : signedTone(cumulative)}>
          {cumulative === null ? "-" : signed(cumulative)}
        </span>
      </div>
      {mode !== "numbers" && (
        <span className="br-bars" data-testid="broker-bars" onPointerMove={handleMove} onPointerLeave={() => onHoverRatio(null)}>
          <CardBarsPlot bins={bins} peak={peak} height={barHeight} />
          <CardGapLayer ranges={gapRanges} />
          {dimFuture && showCursor && <span className="br-future" data-testid="broker-future-shade" aria-hidden />}
          {showCursor && <span className="br-cursor" data-testid="broker-cursor" />}
        </span>
      )}
      {mode !== "bars" && <BrokerNumberRows rows={rows} mode={mode} />}
    </button>
  );
});

export function BoardView({
  tracks,
  overflow = EMPTY_OVERFLOW,
  axis,
  gaps,
  mode,
  cursor,
  dimFuture = false,
  selected,
  onSelect,
  onCursor,
}: {
  tracks: readonly BrokerTrack[];
  overflow?: readonly BrokerTrack[];
  axis: BoardAxis;
  gaps: readonly (readonly [UnixSeconds, UnixSeconds])[];
  mode: BrokerCards;
  cursor: UnixSeconds | null;
  dimFuture?: boolean;
  selected: string | null;
  onSelect(code: string): void;
  onCursor(t: UnixSeconds | null): void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const rafRef = useRef<number | null>(null);
  const pendingRatioRef = useRef<number | null>(null);
  const lastCursorRef = useRef<UnixSeconds | null>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (element === null) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const columns = width < 460 ? 2 : 3;
  const binSeconds = barBinSeconds(width / columns);
  const stepSeconds = Math.min(binSeconds, CURSOR_STEP_SECONDS);
  const gapRanges = useMemo(() => axisGapRanges(gaps, axis), [gaps, axis]);
  const span = axis.to - axis.from;
  const cursorRatio = cursor !== null && span > 0 && cursor >= axis.from && cursor <= axis.to ? (cursor - axis.from) / span : null;

  const handleHoverRatio = useCallback(
    (ratio: number | null) => {
      if (ratio === null) {
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        pendingRatioRef.current = null;
        containerRef.current?.style.removeProperty("--br-cursor");
        if (lastCursorRef.current !== null) {
          lastCursorRef.current = null;
          onCursor(null);
        }
        return;
      }
      pendingRatioRef.current = ratio;
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        const nextRatio = pendingRatioRef.current;
        if (nextRatio === null) return;
        containerRef.current?.style.setProperty("--br-cursor", `${nextRatio * 100}%`);
        const nextTime = quantizeCursorTime(axis, nextRatio, stepSeconds);
        if (lastCursorRef.current !== nextTime) {
          lastCursorRef.current = nextTime;
          onCursor(nextTime);
        }
      });
    },
    [axis, stepSeconds, onCursor],
  );

  const cursorStyle = cursorRatio !== null ? ({ "--br-cursor-sync": `${cursorRatio * 100}%` } as CSSProperties) : undefined;

  return (
    <div ref={containerRef} className="br-body" style={cursorStyle} onPointerLeave={() => handleHoverRatio(null)}>
      <div className="br-cards">
        {tracks.map((track) => (
          <BrokerCard
            key={track.code}
            track={track}
            axis={axis}
            gapRanges={gapRanges}
            mode={mode}
            binSeconds={binSeconds}
            cursor={cursor}
            showCursor={cursorRatio !== null}
            dimFuture={dimFuture}
            selected={selected === track.code}
            onSelect={onSelect}
            onHoverRatio={handleHoverRatio}
          />
        ))}
        {overflow.length > 0 && (
          <>
            <div className="br-outside-divider" data-testid="broker-outside-divider">
              상위 {TOP_BROKER_LIMIT} 밖 · {overflow.length}곳
            </div>
            {overflow.map((track) => (
              <BrokerCard
                key={track.code}
                track={track}
                axis={axis}
                gapRanges={gapRanges}
                mode={mode}
                binSeconds={binSeconds}
                cursor={cursor}
                showCursor={cursorRatio !== null}
                dimFuture={dimFuture}
                selected={selected === track.code}
                outside
                onSelect={onSelect}
                onHoverRatio={handleHoverRatio}
              />
            ))}
          </>
        )}
      </div>
    </div>
  );
}
