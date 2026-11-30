import { type CSSProperties, memo, type PointerEvent, type UIEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Bar } from "../../api/generated/Bar";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatPrice, MINUS } from "../../lib/format";
import type { BrokerCards } from "../../stores/layout";
import { formatClock, formatQuantity, withSign } from "../market-window/format";
import { visibleRowRange } from "../order/priceRange";
import {
  barBins,
  barBinSeconds,
  barPeakWithoutFirst,
  bigTradeThreshold,
  boardAxisLabels,
  boardColumnRowCount,
  boardColumns,
  boardHourTicks,
  type BoardAxis,
  type BrokerTrack,
  type BrokerTrackEvent,
  cumulativeUntil,
  eventCountUntil,
  eventsUntil,
  formatBrokerShare,
  isBigTrade,
  isColumnEndCard,
  isForeignBroker,
  TOP_BROKER_LIMIT,
} from "./board";
import { axisGapRanges, estimatedAvgPrice, type AxisGapRange } from "./history";

const signed = (value: number) => withSign(value, formatQuantity(Math.abs(value)).replace("-", MINUS));
const signedTone = (value: number) => (value > 0 ? "up" : value < 0 ? "down" : "none");
const BAR_VIEW_WIDTH = 600;
const BOTH_RAIL_RESERVE_PX = 160;
const BOTH_RECENT_LIMIT = 3;
const NUMBER_ROW_HEIGHT_PX = 18;
const NUMBER_ROW_OVERSCAN = 16;
const NUMBER_VIEWPORT_HEIGHT_PX = 144;
const CURSOR_STEP_SECONDS = 60;
const EMPTY_OVERFLOW: readonly BrokerTrack[] = [];
const EMPTY_BARS: readonly Bar[] = [];

export function quantizeCursorTime(axis: BoardAxis, ratio: number, stepSeconds: number): UnixSeconds {
  const span = axis.to - axis.from;
  if (span <= 0) return axis.from;
  const step = Math.max(1, stepSeconds);
  const offset = Math.max(0, Math.min(span, ratio * span));
  const bucketStart = axis.from + Math.floor(offset / step) * step;
  return Math.min(axis.to, bucketStart + step - 1);
}

const CardBarsPlot = memo(function CardBarsPlot({
  bins,
  peak,
  height,
  axis,
  hourTicks,
}: {
  bins: readonly number[];
  peak: number;
  height: number;
  axis: BoardAxis;
  hourTicks: readonly UnixSeconds[];
}) {
  const mid = height / 2;
  const maxBar = mid - 2;
  const count = Math.max(bins.length, 1);
  const slotWidth = BAR_VIEW_WIDTH / count;
  const barWidth = Math.max(1.2, Math.min(4, slotWidth - Math.max(0.4, slotWidth * 0.25)));
  const span = axis.to - axis.from;
  return (
    <svg viewBox={`0 0 ${BAR_VIEW_WIDTH} ${height}`} width="100%" height={height} preserveAspectRatio="none" aria-hidden>
      {span > 0 && hourTicks.map((tick) => {
        const x = ((tick - axis.from) / span) * BAR_VIEW_WIDTH;
        return (
          <line
            key={tick}
            x1={x}
            x2={x}
            y1={0}
            y2={height}
            stroke="var(--line-subtle)"
            vectorEffect="non-scaling-stroke"
            data-testid="broker-hour-line"
          />
        );
      })}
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

const BrokerNumberRows = memo(function BrokerNumberRows({
  rows,
  bigThreshold,
}: {
  rows: readonly BrokerTrackEvent[];
  bigThreshold: number;
}) {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(NUMBER_VIEWPORT_HEIGHT_PX);

  const handleScroll = useCallback((event: UIEvent<HTMLSpanElement>) => {
    const el = event.currentTarget;
    const nextTop = Math.floor(el.scrollTop / NUMBER_ROW_HEIGHT_PX) * NUMBER_ROW_HEIGHT_PX;
    const nextHeight = el.clientHeight || NUMBER_VIEWPORT_HEIGHT_PX;
    setScrollTop((prev) => (prev === nextTop ? prev : nextTop));
    setViewportHeight((prev) => (prev === nextHeight ? prev : nextHeight));
  }, []);

  const range = rows.length > 0
    ? visibleRowRange(scrollTop, viewportHeight, rows.length, NUMBER_ROW_HEIGHT_PX, NUMBER_ROW_OVERSCAN)
    : { start: 0, end: 0 };
  const visible = rows.slice(range.start, range.end);
  const paddingTop = range.start * NUMBER_ROW_HEIGHT_PX;
  const paddingBottom = (rows.length - range.end) * NUMBER_ROW_HEIGHT_PX;

  return (
    <span
      className="br-nums"
      data-testid="broker-numbers"
      data-mode="numbers"
      onScroll={handleScroll}
      onClick={(event) => {
        if (event.target === event.currentTarget && event.nativeEvent.offsetX >= event.currentTarget.clientWidth) {
          event.stopPropagation();
        }
      }}
    >
      {rows.length === 0 ? (
        <span className="br-num-row"><i>-</i><em data-tone="none">-</em></span>
      ) : (
        <span className="br-nums-list" style={{ paddingTop, paddingBottom }}>
          {visible.map((event) => {
            const big = isBigTrade(event.net, bigThreshold);
            const tone = signedTone(event.net);
            return (
              <span
                key={event.t}
                className="br-num-row"
                data-testid="broker-number-row"
                data-big={big ? "" : undefined}
                data-side={big ? tone : undefined}
              >
                <i>
                  {formatClock(event.t).slice(0, 5)}
                  {big && <span className="br-num-dot" aria-hidden />}
                </i>
                <em data-tone={tone}>{signed(event.net)}</em>
              </span>
            );
          })}
        </span>
      )}
    </span>
  );
});

const BrokerBothRail = memo(function BrokerBothRail({
  eventCount,
  isSellSide,
  avgPrice,
  recent,
}: {
  eventCount: number;
  isSellSide: boolean;
  avgPrice: number | null;
  recent: readonly BrokerTrackEvent[];
}) {
  return (
    <dl className="br-rail" data-testid="broker-numbers" data-mode="both">
      <dt>건수</dt>
      <dd data-testid="broker-event-count">{formatQuantity(eventCount)}</dd>
      <dt>{isSellSide ? "추정매도가" : "추정매수가"}</dt>
      <dd data-testid="broker-est-price">{avgPrice === null ? "-" : formatPrice(avgPrice, false)}</dd>
      <div className="br-rail-recent" data-testid="broker-rail-recent">
        {recent.length === 0 ? (
          <div className="br-rail-row"><i>-</i></div>
        ) : (
          recent.map((event) => (
            <div key={event.t} className="br-rail-row" data-testid="broker-number-row">
              <i>{formatClock(event.t).slice(0, 5)}</i>
              <em data-tone={signedTone(event.net)}>{signed(event.net)}</em>
            </div>
          ))
        )}
      </div>
    </dl>
  );
});

const BrokerCard = memo(function BrokerCard({
  track,
  rank,
  maxAbs,
  totalAbs,
  bars,
  axis,
  hourTicks,
  axisLabels,
  showAxis,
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
  rank: number;
  maxAbs: number;
  totalAbs: number;
  bars: readonly Bar[];
  axis: BoardAxis;
  hourTicks: readonly UnixSeconds[];
  axisLabels: readonly string[];
  showAxis: boolean;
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
  const barHeight = mode === "both" ? 52 : 56;
  const { bins, peak } = useMemo(
    () => ({ bins: barBins(track, axis, binSeconds), peak: barPeakWithoutFirst(track, axis, binSeconds) }),
    [track, axis, binSeconds],
  );
  const cumulative = cumulativeUntil(track, cursor);
  const rows = useMemo(
    () => (mode === "bars" ? [] : eventsUntil(track, cursor, mode === "numbers" ? track.events.length : BOTH_RECENT_LIMIT)),
    [track, cursor, mode],
  );
  const eventCount = useMemo(
    () => (mode === "both" ? eventCountUntil(track, cursor) : 0),
    [mode, track, cursor],
  );
  const avgPrice = useMemo(
    () => (mode === "both" ? estimatedAvgPrice(track, bars, cursor) : null),
    [mode, track, bars, cursor],
  );
  const bigThreshold = useMemo(
    () => (mode === "numbers" ? bigTradeThreshold(rows) : Infinity),
    [mode, rows],
  );
  const latestEvent = rows[0] ?? null;
  const foreign = isForeignBroker(track.name);
  const latestCumulative = track.cumulative ?? 0;
  const absLatest = Math.abs(latestCumulative);
  const magWidth = maxAbs > 0 ? Math.min(100, (absLatest / maxAbs) * 100) : 0;
  const share = totalAbs > 0 ? absLatest / totalAbs : 0;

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

  const plot = (
    <span className="br-plot-wrap">
      <span className="br-scale" data-testid="broker-bar-scale">±{formatQuantity(peak)}</span>
      <span className="br-bars" data-testid="broker-bars" onPointerMove={handleMove} onPointerLeave={() => onHoverRatio(null)}>
        <CardBarsPlot bins={bins} peak={peak} height={barHeight} axis={axis} hourTicks={hourTicks} />
        <CardGapLayer ranges={gapRanges} />
        {dimFuture && showCursor && <span className="br-future" data-testid="broker-future-shade" aria-hidden />}
        {showCursor && <span className="br-cursor" data-testid="broker-cursor" />}
      </span>
      {showAxis && (
        <span className="br-axis" data-testid="broker-time-axis">
          {axisLabels.map((label, index) => (
            <span key={index}>{label}</span>
          ))}
        </span>
      )}
    </span>
  );

  return (
    <button type="button" className="br-card" data-testid="broker-card" data-broker={track.name} data-outside={outside ? "" : undefined} aria-pressed={selected} onClick={() => onSelect(track.code)}>
      <div className="br-card-head">
        <span className="br-rank" data-testid="broker-rank" data-top={rank <= 3 ? "" : undefined}>
          {String(rank).padStart(2, "0")}
        </span>
        <span className="br-card-name">
          <b>{track.name}</b>
          {foreign && <span className="br-fb">외</span>}
        </span>
        <span className="br-card-cum" data-testid="broker-cumulative" data-tone={cumulative === null ? "none" : signedTone(cumulative)}>
          {cumulative === null ? "-" : signed(cumulative)}
        </span>
      </div>
      {mode !== "numbers" && (
        <span className="br-mag" data-testid="broker-magnitude" title="상위 10 중 최대 대비 규모 · 관측 전체 대비 비중">
          <span className="br-mag-track">
            <span className="br-mag-fill" data-tone={signedTone(latestCumulative)} style={{ width: `${magWidth.toFixed(1)}%` }} />
          </span>
          <span className="br-mag-pct">{formatBrokerShare(share)}</span>
        </span>
      )}
      {mode === "bars" && plot}
      {mode === "both" && (
        <div className="br-both-grid">
          {plot}
          <BrokerBothRail
            eventCount={eventCount}
            isSellSide={(cumulative ?? latestCumulative) < 0}
            avgPrice={avgPrice}
            recent={rows}
          />
        </div>
      )}
      {mode === "numbers" && (
        <>
          <span className="br-num-sum" data-testid="broker-number-summary">
            <span>
              <i>비중</i>
              <b>{formatBrokerShare(share)}</b>
            </span>
            <span>
              <i>건수</i>
              <b>{formatQuantity(rows.length)}</b>
            </span>
            <span>
              <i>마지막 순간</i>
              <b data-tone={latestEvent ? signedTone(latestEvent.net) : "none"}>
                {latestEvent ? signed(latestEvent.net) : "-"}
              </b>
            </span>
          </span>
          <span className="br-num-th" data-testid="broker-number-head">
            <span>시각</span>
            <span>증감</span>
          </span>
          <BrokerNumberRows rows={rows} bigThreshold={bigThreshold} />
        </>
      )}
    </button>
  );
});

export function BoardView({
  tracks,
  overflow = EMPTY_OVERFLOW,
  totalAbs,
  bars = EMPTY_BARS,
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
  totalAbs?: number;
  bars?: readonly Bar[];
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
    const measure = () => {
      if (element.clientWidth > 0) setWidth(element.clientWidth);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const columns = boardColumns(width);
  const plotWidth = Math.max(1, width / columns - (mode === "both" && columns === 2 ? BOTH_RAIL_RESERVE_PX : 0));
  const binSeconds = barBinSeconds(plotWidth);
  const stepSeconds = Math.min(binSeconds, CURSOR_STEP_SECONDS);
  const hasOverflow = overflow.length > 0;
  const colRows = boardColumnRowCount(tracks.length, columns);
  const maxAbs = useMemo(() => Math.max(0, ...tracks.map((track) => Math.abs(track.cumulative ?? 0))), [tracks]);
  const effectiveTotalAbs = useMemo(
    () => totalAbs ?? [...tracks, ...overflow].reduce((sum, track) => sum + Math.abs(track.cumulative ?? 0), 0),
    [totalAbs, tracks, overflow],
  );
  const hourTicks = useMemo(() => boardHourTicks(axis), [axis]);
  const axisLabels = useMemo(() => boardAxisLabels(axis), [axis]);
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
  const cardsStyle = mode !== "numbers" && !hasOverflow && columns === 2 ? ({ gridTemplateRows: `repeat(${colRows}, auto)` } as CSSProperties) : undefined;

  return (
    <div ref={containerRef} className="br-body" style={cursorStyle} onPointerLeave={() => handleHoverRatio(null)}>
      <div className="br-cards" data-mode={mode} data-cols={columns} data-all={hasOverflow ? "" : undefined} style={cardsStyle}>
        {tracks.map((track, index) => (
          <BrokerCard
            key={track.code}
            track={track}
            rank={index + 1}
            maxAbs={maxAbs}
            totalAbs={effectiveTotalAbs}
            bars={bars}
            axis={axis}
            hourTicks={hourTicks}
            axisLabels={axisLabels}
            showAxis={isColumnEndCard(index, tracks.length, columns, hasOverflow)}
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
        {hasOverflow && (
          <>
            <div className="br-outside-divider" data-testid="broker-outside-divider">
              상위 {TOP_BROKER_LIMIT} 밖 · {overflow.length}곳
            </div>
            {overflow.map((track, index) => (
              <BrokerCard
                key={track.code}
                track={track}
                rank={tracks.length + index + 1}
                maxAbs={maxAbs}
                totalAbs={effectiveTotalAbs}
                bars={bars}
                axis={axis}
                hourTicks={hourTicks}
                axisLabels={axisLabels}
                showAxis={false}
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
