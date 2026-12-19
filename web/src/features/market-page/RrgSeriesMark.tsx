import { memo, type CSSProperties } from "react";
import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";
import { signedRate } from "./marketFormat";
import { rrgArrowPolygon, rrgQuadrantLabel, rrgTrailSegments, type Point2D } from "./proFormat";
import type { RrgTrailSlot } from "./rrgPlotModel";

export interface RrgSeriesMarkProps {
  series: MarketOverviewRrgSeries;
  projected: readonly Point2D[];
  slot: RrgTrailSlot;
  isHot: boolean;
  dimmed: boolean;
}

type AgeStyle = CSSProperties & { "--age": number };

const ageStyle = (age: number): AgeStyle => ({ "--age": age });

function shortDate(date: string): string {
  return date.length >= 10 ? date.slice(5).replace("-", ".") : date;
}

export const RrgSeriesMark = memo(function RrgSeriesMark({
  series,
  projected,
  slot,
  isHot,
  dimmed,
}: RrgSeriesMarkProps) {
  const head = projected.at(-1);
  if (head === undefined) return null;

  const segments = rrgTrailSegments(projected);
  const arrow = rrgArrowPolygon(projected, isHot ? 14 : 11, isHot ? 6.5 : 5.5);
  const pastPoints = projected.slice(0, -1);
  const startPoint = projected[0];
  const startRaw = series.points[0];

  return (
    <g
      className="mk-rrg-series"
      data-code={series.code}
      data-quadrant={series.quadrant}
      data-trail-slot={slot}
      data-hot={isHot ? "true" : "false"}
      data-dimmed={dimmed ? "true" : "false"}
      tabIndex={0}
      aria-label={`${series.name} ${rrgQuadrantLabel(series.quadrant)} ${signedRate(series.changeRate)}`}
    >
      {segments.length > 0 && (
        <g className="mk-rrg-trail">
          {segments.map((segment, idx) => (
            <line
              key={idx}
              className="mk-rrg-seg"
              x1={segment.from.x}
              y1={segment.from.y}
              x2={segment.to.x}
              y2={segment.to.y}
              style={ageStyle(segment.age)}
            />
          ))}
        </g>
      )}
      {pastPoints.map((point, idx) => (
        <circle
          key={idx}
          className="mk-rrg-dot"
          data-start={idx === 0 ? "true" : undefined}
          cx={point.x}
          cy={point.y}
          r={idx === 0 ? (isHot ? 4 : 3.5) : (isHot ? 3 : 2.6)}
        />
      ))}
      {arrow !== "" ? (
        <polygon className="mk-rrg-arrow" points={arrow} />
      ) : (
        <circle className="mk-rrg-head" cx={head.x} cy={head.y} r={isHot ? 7 : 5.5} />
      )}
      <circle className="mk-rrg-hit" cx={head.x} cy={head.y} r={11} />
      {projected.length >= 2 && startPoint !== undefined && startRaw !== undefined && (
        <text
          className="mk-rrg-date-tag mk-num"
          x={startPoint.x}
          y={startPoint.y + 14}
          textAnchor="middle"
        >
          {shortDate(startRaw.date)}
        </text>
      )}
    </g>
  );
});
