import { useId } from "react";
import { HISTORY_EDGE_TITLE } from "../../lib/historyEdge";
import { direction as toneOf, formatPrice } from "../../lib/format";
import { expectedChartGeometry } from "./expectedChartGeometry";
import { type ActiveExpectedSession, latestExpectedOf } from "./model";

const REFERENCE_LABEL_INSET_PX = 10;

export function ExpectedChart({
  session,
  previousClose,
  widthPx,
  heightPx,
  ended = false,
  outcomePrice = null,
  testId,
}: {
  readonly session: ActiveExpectedSession;
  readonly previousClose: number | null;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly ended?: boolean;
  readonly outcomePrice?: number | null;
  readonly testId?: string;
}) {
  const fadeId = `xh-fade-${useId().replace(/[^\w-]/g, "")}`;
  const width = Math.max(80, Math.round(widthPx));
  const height = Math.max(16, Math.round(heightPx));
  const geometry = expectedChartGeometry({ session, previousClose, width, height, ended, outcomePrice });

  if (geometry === null) {
    return (
      <div className="xh-chart-empty" data-testid={testId}>
        {ended ? HISTORY_EDGE_TITLE.missingDay : "대기 · 첫 예상체결을 기다리는 중"}
      </div>
    );
  }

  const { rate } = latestExpectedOf(session, previousClose);
  const { linePath, areaPath, tip, bars, reference, outcome } = geometry;

  return (
    <svg
      className="xh-chart-svg"
      data-testid={testId}
      data-tone={ended ? "ended" : rate === null ? "flat" : toneOf(rate)}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="예상체결 추이"
    >
      <defs>
        <linearGradient id={fadeId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.26" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path className="xh-area" d={areaPath} fill={`url(#${fadeId})`} />
      {reference !== null && (
        <g className="xh-ref" data-testid="expected-reference">
          <line x1="0" x2={width} y1={reference.y.toFixed(1)} y2={reference.y.toFixed(1)} />
          <text x={width - REFERENCE_LABEL_INSET_PX} y={reference.labelY.toFixed(1)} textAnchor="end">
            {reference.label} {formatPrice(reference.price, false)}
          </text>
        </g>
      )}
      {bars.map((bar) => (
        <rect
          key={bar.x}
          className="xh-bar"
          data-now={bar.now ? "" : undefined}
          x={bar.x.toFixed(1)}
          y={bar.y.toFixed(1)}
          width={bar.width.toFixed(1)}
          height={bar.height.toFixed(1)}
          rx="1"
        />
      ))}
      <path className="xh-line" d={linePath} fill="none" />
      <circle className="xh-dot" cx={tip.x.toFixed(1)} cy={tip.y.toFixed(1)} r="3" />
      {outcome !== null && (
        <circle className="xh-outcome-dot" cx={outcome.x.toFixed(1)} cy={outcome.y.toFixed(1)} r="3" fill="none" />
      )}
    </svg>
  );
}
