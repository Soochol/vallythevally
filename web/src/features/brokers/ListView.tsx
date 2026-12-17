import { type CSSProperties, Fragment, memo, type PointerEvent, useCallback, useEffect, useMemo, useRef } from "react";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { MINUS } from "../../lib/format";
import { formatQuantity, withSign } from "../market-window/format";
import { ColHead } from "../ui/ColHead";
import { Figure, WindowSummary } from "../ui/WindowRows";
import { cumulativeUntil, foreignSum, isForeignBroker, listOrder, TOP_BROKER_LIMIT, type BoardAxis, type BrokerTrack, type TrackRun } from "./board";
import { quantizeCursorTime } from "./BoardView";

const signed = (value: number) => withSign(value, formatQuantity(Math.abs(value)).replace("-", MINUS));
const SPARK_W = 200;
const SPARK_H = 22;
const CURSOR_STEP_SECONDS = 60;
const EMPTY_RUNS: readonly TrackRun[] = [];

const TrajectoryPlot = memo(function TrajectoryPlot({ runs, cumulative, axis }: { runs: readonly TrackRun[]; cumulative: number | null; axis: BoardAxis }) {
  const geometry = useMemo(() => {
    if (runs.length === 0) return null;
    const span = Math.max(axis.to - axis.from, 1);
    let low = 0;
    let high = 0;
    for (const run of runs) {
      for (const point of run.points) {
        if (point.cumulative < low) low = point.cumulative;
        if (point.cumulative > high) high = point.cumulative;
      }
    }
    const ySpan = high - low || 1;
    const x = (t: UnixSeconds) => ((t - axis.from) / span) * SPARK_W;
    const y = (value: number) => SPARK_H - 1 - ((value - low) / ySpan) * (SPARK_H - 2);
    const zeroY = y(0);
    const solids = runs.map((run) => {
      if (run.points.length === 1) {
        const only = run.points[0]!;
        return { points: null, area: null, dot: { x: x(only.t), y: y(only.cumulative) } };
      }
      const points = run.points.map((point) => `${x(point.t)},${y(point.cumulative)}`).join(" ");
      const firstX = x(run.points[0]!.t);
      const lastX = x(run.points[run.points.length - 1]!.t);
      const area = `${firstX},${zeroY} ${points} ${lastX},${zeroY}`;
      return { points, area, dot: null };
    });
    const bridges: { x1: number; y1: number; x2: number; y2: number }[] = [];
    for (let i = 1; i < runs.length; i++) {
      const previous = runs[i - 1]!.points[runs[i - 1]!.points.length - 1]!;
      const next = runs[i]!.points[0]!;
      bridges.push({ x1: x(previous.t), y1: y(previous.cumulative), x2: x(next.t), y2: y(next.cumulative) });
    }
    return { zeroY, solids, bridges };
  }, [runs, axis]);

  if (geometry === null) return null;
  const color = (cumulative ?? 0) > 0 ? "var(--up)" : (cumulative ?? 0) < 0 ? "var(--down)" : "var(--text-3)";

  return (
    <svg viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} width="100%" height={SPARK_H} preserveAspectRatio="none" aria-hidden>
      {geometry.solids.map((solid, index) => (
        <Fragment key={index}>
          {solid.area && <polygon points={solid.area} fill={color} opacity={0.12} />}
          {solid.points && <polyline points={solid.points} fill="none" stroke={color} strokeWidth={1.3} vectorEffect="non-scaling-stroke" />}
          {solid.dot && <line x1={solid.dot.x} x2={solid.dot.x} y1={solid.dot.y} y2={solid.dot.y} stroke={color} strokeWidth={4} strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
        </Fragment>
      ))}
      {geometry.bridges.map((bridge, index) => (
        <line key={index} x1={bridge.x1} y1={bridge.y1} x2={bridge.x2} y2={bridge.y2} stroke={color} opacity={0.5} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
});

export function ListView({
  tracks,
  runsByCode,
  axis,
  cursor,
  onCursor,
}: {
  tracks: readonly BrokerTrack[];
  runsByCode: ReadonlyMap<string, readonly TrackRun[]>;
  axis: BoardAxis;
  cursor: UnixSeconds | null;
  onCursor(t: UnixSeconds | null): void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);
  const pendingRatioRef = useRef<number | null>(null);
  const lastCursorRef = useRef<UnixSeconds | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const { rows, sellStart } = useMemo(() => listOrder(tracks), [tracks]);
  const span = axis.to - axis.from;
  const cursorRatio = cursor !== null && span > 0 && cursor >= axis.from && cursor <= axis.to ? (cursor - axis.from) / span : null;

  const { nets, foreignTotal, topNet } = useMemo(() => {
    const netsAtCursor = rows.map((row) => cumulativeUntil(row, cursor));
    const topNetSum = netsAtCursor
      .map((net) => net ?? 0)
      .sort((a, b) => Math.abs(b) - Math.abs(a))
      .slice(0, TOP_BROKER_LIMIT)
      .reduce((sum, net) => sum + net, 0);
    return { nets: netsAtCursor, foreignTotal: foreignSum(rows, cursor), topNet: topNetSum };
  }, [rows, cursor]);

  const setHoverRatio = useCallback(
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
        const nextTime = quantizeCursorTime(axis, nextRatio, CURSOR_STEP_SECONDS);
        if (lastCursorRef.current !== nextTime) {
          lastCursorRef.current = nextTime;
          onCursor(nextTime);
        }
      });
    },
    [axis, onCursor],
  );

  const handleMove = (event: PointerEvent<HTMLSpanElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (event.clientX - rect.left) / rect.width;
    if (ratio < 0 || ratio > 1) {
      setHoverRatio(null);
      return;
    }
    setHoverRatio(ratio);
  };

  const cursorStyle = cursorRatio !== null ? ({ "--br-cursor-sync": `${cursorRatio * 100}%` } as CSSProperties) : undefined;

  return (
    <>
      <ColHead className="br-list-head">
        <span>거래원</span>
        <span>순매수 흐름</span>
        <span className="br-list-head-net">순매수</span>
      </ColHead>
      <div ref={containerRef} className="br-body" style={cursorStyle} onPointerLeave={() => setHoverRatio(null)}>
        <div className="br-list">
          {rows.map((row, index) => {
            const net = nets[index] ?? null;
            const foreign = isForeignBroker(row.name);
            const tone = net === null || net === 0 ? "none" : net > 0 ? "up" : "down";
            return (
              <Fragment key={row.code}>
                {index === sellStart && sellStart > 0 && <div className="br-hr" data-testid="broker-sell-divider" aria-hidden />}
                <div className="br-row" data-testid="broker-row">
                  <span className="br-row-label">
                    <span data-testid="broker-name">{row.name}</span>
                    {foreign && <span className="win-tag">외국계</span>}
                  </span>
                  <span className="br-spark" onPointerMove={handleMove} onPointerLeave={() => setHoverRatio(null)}>
                    <TrajectoryPlot runs={runsByCode.get(row.code) ?? EMPTY_RUNS} cumulative={row.cumulative} axis={axis} />
                    {cursorRatio !== null && <span className="br-cursor" data-testid="broker-cursor" />}
                  </span>
                  <span className="br-row-net" data-tone={tone}>
                    <span data-testid="broker-cumulative">{net === null ? "-" : signed(net)}</span>
                  </span>
                </div>
              </Fragment>
            );
          })}
        </div>
      </div>
      <WindowSummary className="br-foot">
        <Figure label={`상위 ${TOP_BROKER_LIMIT} 순매수`} tone={topNet > 0 ? "up" : topNet < 0 ? "down" : undefined} data-testid="broker-top-net">{signed(topNet)}</Figure>
        <Figure className="br-foot-foreign" label="외국계 합계" tone={foreignTotal === null || foreignTotal === 0 ? undefined : foreignTotal > 0 ? "up" : "down"}>
          <span data-testid="broker-foreign-sum">{foreignTotal === null ? "-" : signed(foreignTotal)}</span>
        </Figure>
      </WindowSummary>
    </>
  );
}
