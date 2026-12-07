import { direction as toneOf, formatPrice } from "../../lib/format";
import { VI_DURATION_SEC, type ViExpectedPoint } from "../../stores/viSession";
import { HISTORY_EDGE_TITLE } from "../history-edge/historyEdge";
import {
  type ActiveExpectedSession,
  type ExpectedSparkDirection,
  formatClockSecondHm,
  formatKstHm,
  sessionStartUnix,
} from "./model";

const VI_DEFAULT_DOMAIN_SEC = 150;
const VI_RANDOM_END_MAX_SEC = 149;

export function ExpectedInlineSpark({
  series,
  direction,
  width,
  height,
  className,
  testId,
  ended = false,
}: {
  readonly series: readonly ViExpectedPoint[];
  readonly direction: ExpectedSparkDirection;
  readonly width: number;
  readonly height: number;
  readonly className: string;
  readonly testId?: string;
  readonly ended?: boolean;
}) {
  if (series.length === 0) {
    return (
      <div className="od-xbar-spark-empty" data-testid={testId}>
        대기
      </div>
    );
  }
  const padX = 2;
  const padY = 2;
  const barMaxH = Math.round(height * 0.44);
  const prices = series.map((point) => point.price);
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const priceSpan = maxPrice - minPrice;
  const maxQty = Math.max(0, ...series.map((point) => point.qty));
  const innerWidth = width - padX * 2;
  const innerHeight = height - padY * 2;
  const barWidth = Math.max(1.5, Math.min(6, innerWidth / Math.max(series.length, 1) - 1));

  const coords = series.map((point, index) => {
    const x = series.length === 1 ? padX + innerWidth / 2 : padX + (index / (series.length - 1)) * innerWidth;
    const norm = priceSpan > 0 ? (point.price - minPrice) / priceSpan : 0.5;
    const y = padY + (1 - norm) * innerHeight;
    const barH = maxQty > 0 ? Math.max(1, (point.qty / maxQty) * barMaxH) : 0;
    return { x, y, barH };
  });

  const polyline = coords.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
  const latest = coords[coords.length - 1]!;

  return (
    <svg
      className={className}
      data-testid={testId}
      data-direction={ended ? "ended" : (direction ?? "unknown")}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label="예상체결 추이"
    >
      {coords.map((point, index) => (
        <rect
          key={index}
          className="od-vi-spark-bar"
          x={(point.x - barWidth / 2).toFixed(1)}
          y={(height - point.barH).toFixed(1)}
          width={barWidth.toFixed(1)}
          height={point.barH.toFixed(1)}
        />
      ))}
      {coords.length >= 2 ? (
        <polyline className="od-vi-spark-line" fill="none" points={polyline} />
      ) : (
        <line
          className="od-vi-spark-line"
          x1={padX}
          y1={latest.y.toFixed(1)}
          x2={width - padX}
          y2={latest.y.toFixed(1)}
          strokeDasharray="3 3"
        />
      )}
      <circle className="od-vi-spark-dot" cx={latest.x.toFixed(1)} cy={latest.y.toFixed(1)} r="2" />
    </svg>
  );
}

interface ExpectedChartProps {
  readonly session: ActiveExpectedSession;
  readonly previousClose: number | null;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly showAxis: boolean;
  readonly ended?: boolean;
  readonly outcomePrice?: number | null;
  readonly testId?: string;
}

export function ExpectedChart({
  session,
  previousClose,
  widthPx,
  heightPx,
  showAxis,
  ended = false,
  outcomePrice = null,
  testId,
}: ExpectedChartProps) {
  const series = session.expectedSeries;
  const w = Math.max(160, Math.round(widthPx));
  const h = Math.max(16, Math.round(heightPx));

  if (series.length === 0) {
    return (
      <div className="xh-chart-empty" data-testid={testId}>
        {ended ? HISTORY_EDGE_TITLE.missingDay : "대기 · 첫 예상체결을 기다리는 중"}
      </div>
    );
  }

  const padL = 4;
  const padR = w < 220 ? 38 : 48;
  const padT = h < 32 ? 2 : 6;
  const padB = showAxis ? 14 : h < 32 ? 2 : 4;
  const innerW = Math.max(40, w - padL - padR);
  const innerH = Math.max(8, h - padT - padB);
  const priceAreaH = innerH * 0.7;
  const barAreaH = innerH * 0.28;
  const yBase = padT + innerH;

  const startUnix = sessionStartUnix(session);
  const rawOffsets = startUnix !== null
    ? series.map((point) => Math.max(0, point.t - startUnix))
    : series.map((_, index) => index);
  const maxOffset = Math.max(0, ...rawOffsets);
  const domainEnd =
    session.kind === "vi"
      ? Math.max(VI_DEFAULT_DOMAIN_SEC, session.elapsedSec, maxOffset)
      : Math.max(session.durationSec, maxOffset);
  const useTimeX = startUnix !== null && domainEnd > 0;
  const xOfSec = (sec: number): number =>
    padL + (Math.min(Math.max(0, sec), domainEnd) / Math.max(1, domainEnd)) * innerW;

  const prices = series.map((point) => point.price);
  let lo = Math.min(...prices);
  let hi = Math.max(...prices);
  const refCandidates: number[] = [];
  if (previousClose !== null && previousClose > 0) refCandidates.push(previousClose);
  if (session.kind === "vi" && session.triggerPrice !== null && session.triggerPrice > 0) {
    refCandidates.push(session.triggerPrice);
  }
  if (outcomePrice !== null && outcomePrice > 0) refCandidates.push(outcomePrice);

  const mid = (lo + hi) / 2;
  const span = Math.max(hi - lo, mid * 0.015, 1);
  for (const ref of refCandidates) {
    if (Math.abs(ref - mid) <= span * 1.4) {
      lo = Math.min(lo, ref);
      hi = Math.max(hi, ref);
    }
  }
  if (hi === lo) {
    const step = Math.max(1, Math.round(lo * 0.005));
    hi += step;
    lo -= step;
  }
  const yOfPrice = (price: number): number =>
    padT + (1 - (price - lo) / (hi - lo)) * priceAreaH;

  const maxQty = Math.max(0, ...series.map((point) => point.qty));
  const barW = Math.max(1.2, Math.min(6, (innerW / Math.max(series.length, 32)) * 0.85));

  const plotted = series.map((point, index) => {
    const x = useTimeX
      ? xOfSec(rawOffsets[index]!)
      : series.length === 1
        ? padL + innerW / 2
        : padL + (index / (series.length - 1)) * innerW;
    const y = yOfPrice(point.price);
    const barH = maxQty > 0 ? Math.max(1, (point.qty / maxQty) * barAreaH) : 0;
    return { x, y, barH };
  });

  const lastPoint = series[series.length - 1]!;
  const lastPlotted = plotted[plotted.length - 1]!;
  const refForTone =
    previousClose ?? (session.kind === "vi" ? session.triggerPrice : null);
  const priceTone = ended
    ? "ended"
    : refForTone !== null && refForTone > 0
      ? toneOf(lastPoint.price - refForTone)
      : session.kind === "vi" && session.direction !== null
        ? session.direction
        : "flat";

  let stepPath = "";
  plotted.forEach((pt, index) => {
    const xx = pt.x.toFixed(1);
    const yy = pt.y.toFixed(1);
    stepPath += index === 0 ? `M${xx},${yy}` : `H${xx}V${yy}`;
  });
  const extendSec = !ended && useTimeX
    ? session.kind === "vi"
      ? Math.min(domainEnd, Math.max(rawOffsets[rawOffsets.length - 1]!, session.elapsedSec))
      : Math.min(domainEnd, Math.max(rawOffsets[rawOffsets.length - 1]!, session.durationSec - session.remainingSec))
    : null;
  const tipX = extendSec !== null ? xOfSec(extendSec) : lastPlotted.x;
  if (extendSec !== null && tipX > lastPlotted.x + 0.5) {
    stepPath += `H${tipX.toFixed(1)}`;
  }

  const axisLeftLabel =
    session.kind === "auction"
      ? formatClockSecondHm(session.startSecond)
      : startUnix !== null
        ? formatKstHm(startUnix)
        : "";
  const axisRightLabel =
    session.kind === "auction"
      ? formatClockSecondHm(session.endSecond)
      : startUnix !== null
        ? formatKstHm(startUnix + domainEnd)
        : "";

  const prevCloseInRange = previousClose !== null && previousClose >= lo && previousClose <= hi;
  const triggerInRange =
    session.kind === "vi"
    && session.triggerPrice !== null
    && session.triggerPrice >= lo
    && session.triggerPrice <= hi;
  const outcomeInRange = ended && outcomePrice !== null && outcomePrice >= lo && outcomePrice <= hi;

  return (
    <svg
      className="xh-chart-svg"
      data-testid={testId}
      data-tone={priceTone}
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label="예상체결 추이"
    >
      {plotted.map((pt, index) => (
        <rect
          key={index}
          className="od-vi-spark-bar xh-bar"
          x={(pt.x - barW / 2).toFixed(1)}
          y={(yBase - pt.barH).toFixed(1)}
          width={barW.toFixed(1)}
          height={pt.barH.toFixed(1)}
        />
      ))}

      {prevCloseInRange && (
        <g className="xh-ref xh-ref-prev">
          <line
            x1={padL}
            x2={padL + innerW}
            y1={yOfPrice(previousClose).toFixed(1)}
            y2={yOfPrice(previousClose).toFixed(1)}
          />
          <text x={w - 2} y={(yOfPrice(previousClose) + 3).toFixed(1)} textAnchor="end">
            전일
          </text>
        </g>
      )}

      {triggerInRange && (
        <g className="xh-ref xh-ref-trigger">
          <line
            x1={padL}
            x2={padL + innerW}
            y1={yOfPrice(session.triggerPrice!).toFixed(1)}
            y2={yOfPrice(session.triggerPrice!).toFixed(1)}
          />
          <text x={w - 2} y={(yOfPrice(session.triggerPrice!) + 3).toFixed(1)} textAnchor="end">
            발동
          </text>
        </g>
      )}

      {session.kind === "vi" && useTimeX && VI_DURATION_SEC <= domainEnd && (
        <g className="xh-vline">
          <line
            x1={xOfSec(VI_DURATION_SEC).toFixed(1)}
            x2={xOfSec(VI_DURATION_SEC).toFixed(1)}
            y1={padT}
            y2={yBase}
          />
          <text x={(xOfSec(VI_DURATION_SEC) + 2).toFixed(1)} y={padT + 8}>
            2:00
          </text>
        </g>
      )}

      {session.kind === "vi" && useTimeX && VI_RANDOM_END_MAX_SEC <= domainEnd && w >= 280 && (
        <g className="xh-vline xh-vline-soft">
          <line
            x1={xOfSec(VI_RANDOM_END_MAX_SEC).toFixed(1)}
            x2={xOfSec(VI_RANDOM_END_MAX_SEC).toFixed(1)}
            y1={padT}
            y2={yBase}
          />
        </g>
      )}

      {plotted.length >= 2 || extendSec !== null ? (
        <path className="xh-line" d={stepPath} fill="none" />
      ) : (
        <line
          className="xh-line xh-line-single"
          x1={padL}
          x2={padL + innerW}
          y1={lastPlotted.y.toFixed(1)}
          y2={lastPlotted.y.toFixed(1)}
        />
      )}

      <circle className="xh-dot" cx={tipX.toFixed(1)} cy={lastPlotted.y.toFixed(1)} r="2.4" />

      <text
        className="xh-latest-label"
        x={w - 2}
        y={Math.min(yBase - 2, Math.max(padT + 9, lastPlotted.y + 3)).toFixed(1)}
        textAnchor="end"
      >
        {formatPrice(lastPoint.price, false)}
      </text>

      {outcomeInRange && (
        <circle
          className="xh-outcome-dot"
          cx={(padL + innerW).toFixed(1)}
          cy={yOfPrice(outcomePrice).toFixed(1)}
          r="3"
          fill="none"
        />
      )}

      {showAxis && axisLeftLabel !== "" && (
        <>
          <text className="xh-axis-label" x={padL} y={h - 2}>
            {axisLeftLabel}
          </text>
          <text className="xh-axis-label" x={padL + innerW} y={h - 2} textAnchor="end">
            {axisRightLabel}
          </text>
        </>
      )}
    </svg>
  );
}
