import { memo, type CSSProperties } from "react";
import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";
import { signedRate } from "./marketFormat";
import { rrgArrowPolygon, rrgQuadrantLabel, rrgTrailSegments, type Point2D } from "./proFormat";

export interface PlacedLabel {
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
}

export interface RrgSeriesMarkProps {
  series: MarketOverviewRrgSeries;
  projected: readonly Point2D[];
  isActive: boolean;
  placed: PlacedLabel | undefined;
}

type AgeStyle = CSSProperties & { "--age": number };

const RRG_LABEL_MAX_X = 760 - 26 - 4;

const ageStyle = (age: number): AgeStyle => ({ "--age": age });

function shortDate(date: string): string {
  return date.length >= 10 ? date.slice(5).replace("-", ".") : date;
}

function fallbackLabel(name: string, head: Point2D): PlacedLabel {
  const width = Math.max(44, name.length * 11 + 14);
  if (head.x + 10 + width <= RRG_LABEL_MAX_X) {
    return { x: head.x + 12, y: head.y + 4, anchor: "start" };
  }
  return { x: head.x - 12, y: head.y + 4, anchor: "end" };
}

export const RrgSeriesMark = memo(function RrgSeriesMark({
  series,
  projected,
  isActive,
  placed,
}: RrgSeriesMarkProps) {
  const head = projected.at(-1);
  if (head === undefined) return null;

  const segments = rrgTrailSegments(projected);
  const arrow = rrgArrowPolygon(projected, isActive ? 15 : 12, isActive ? 7 : 5.5);
  const pastPoints = projected.slice(0, -1);
  const pastCount = pastPoints.length;
  const radiusScale = isActive ? 1.35 : 1;
  const label = placed ?? (isActive ? fallbackLabel(series.name, head) : undefined);

  return (
    <g
      className="mk-rrg-series"
      data-code={series.code}
      data-quadrant={series.quadrant}
      data-active={isActive ? "true" : "false"}
      tabIndex={0}
      role="button"
      aria-label={`${series.name} ${rrgQuadrantLabel(series.quadrant)} ${signedRate(series.changeRate)}`}
    >
      {segments.length > 0 && (
        <g className="mk-rrg-trail" data-quadrant={series.quadrant}>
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
      {pastPoints.map((point, idx) => {
        const age = (idx + 1) / pastCount;
        const radius = (1.6 + 1.6 * age) * radiusScale;
        return (
          <circle
            key={idx}
            className="mk-rrg-dot"
            data-quadrant={series.quadrant}
            cx={point.x}
            cy={point.y}
            r={radius}
            style={ageStyle(age)}
          />
        );
      })}
      {isActive && (
        <circle
          className="mk-rrg-head-ring"
          data-quadrant={series.quadrant}
          cx={head.x}
          cy={head.y}
          r={12}
        />
      )}
      {arrow !== "" ? (
        <polygon className="mk-rrg-arrow" data-quadrant={series.quadrant} points={arrow} />
      ) : (
        <circle
          className="mk-rrg-head"
          data-quadrant={series.quadrant}
          cx={head.x}
          cy={head.y}
          r={isActive ? 7 : 5.2}
        />
      )}
      <circle className="mk-rrg-hit" cx={head.x} cy={head.y} r={11} />
      {isActive &&
        pastPoints.map((point, idx) => {
          const raw = series.points[idx];
          if (raw === undefined) return null;
          return (
            <text
              key={idx}
              className="mk-rrg-date-tag mk-num"
              x={point.x}
              y={point.y - 8}
              textAnchor="middle"
            >
              {shortDate(raw.date)}
            </text>
          );
        })}
      {label !== undefined && (
        <text
          className="mk-rrg-node-label"
          data-active={isActive ? "true" : "false"}
          x={label.x}
          y={label.y}
          textAnchor={label.anchor}
        >
          {series.name}
        </text>
      )}
    </g>
  );
});
