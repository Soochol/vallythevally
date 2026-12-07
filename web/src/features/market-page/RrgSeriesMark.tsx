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

export interface RrgSeriesOverlayProps {
  series: MarketOverviewRrgSeries;
  projected: readonly Point2D[];
  isFocusVisible: boolean;
  placed: PlacedLabel | undefined;
}

type AgeStyle = CSSProperties & { "--age": number };

const ageStyle = (age: number): AgeStyle => ({ "--age": age });

function shortDate(date: string): string {
  return date.length >= 10 ? date.slice(5).replace("-", ".") : date;
}

function SeriesPrimitives({
  series,
  projected,
  isActive,
  placed,
  overlay,
}: {
  series: MarketOverviewRrgSeries;
  projected: readonly Point2D[];
  isActive: boolean;
  placed: PlacedLabel | undefined;
  overlay: boolean;
}) {
  const head = projected.at(-1);
  if (head === undefined) return null;

  const segments = rrgTrailSegments(projected);
  const arrow = rrgArrowPolygon(projected, isActive ? 15 : 12, isActive ? 7 : 5.5);
  const pastPoints = projected.slice(0, -1);
  const pastCount = pastPoints.length;
  const radiusScale = isActive ? 1.35 : 1;
  const p = overlay ? "mk-rrg-ov-" : "mk-rrg-";

  return (
    <>
      {segments.length > 0 && (
        <g className={`${p}trail`} data-quadrant={series.quadrant}>
          {segments.map((segment, idx) => (
            <line
              key={idx}
              className={`${p}seg`}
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
            className={`${p}dot`}
            data-quadrant={series.quadrant}
            cx={point.x}
            cy={point.y}
            r={radius}
            style={ageStyle(age)}
          />
        );
      })}
      {overlay && (
        <circle
          className="mk-rrg-head-ring"
          data-quadrant={series.quadrant}
          cx={head.x}
          cy={head.y}
          r={12}
        />
      )}
      {arrow !== "" ? (
        <polygon className={`${p}arrow`} data-quadrant={series.quadrant} points={arrow} />
      ) : (
        <circle
          className={`${p}head`}
          data-quadrant={series.quadrant}
          cx={head.x}
          cy={head.y}
          r={isActive ? 7 : 5.2}
        />
      )}
      {!overlay && <circle className="mk-rrg-hit" cx={head.x} cy={head.y} r={11} />}
      {isActive &&
        pastPoints.map((point, idx) => {
          const raw = series.points[idx];
          if (raw === undefined) return null;
          return (
            <text
              key={idx}
              className={`${p}date-tag mk-num`}
              x={point.x}
              y={point.y - 8}
              textAnchor="middle"
            >
              {shortDate(raw.date)}
            </text>
          );
        })}
      {placed !== undefined && (
        <text
          className={`${p}node-label`}
          data-active={isActive ? "true" : "false"}
          x={placed.x}
          y={placed.y}
          textAnchor={placed.anchor}
        >
          {series.name}
        </text>
      )}
    </>
  );
}

export const RrgSeriesMark = memo(function RrgSeriesMark({
  series,
  projected,
  isActive,
  placed,
}: RrgSeriesMarkProps) {
  if (projected.length === 0) return null;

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
      <SeriesPrimitives series={series} projected={projected} isActive={isActive} placed={placed} overlay={false} />
    </g>
  );
});

export const RrgSeriesOverlay = memo(function RrgSeriesOverlay({
  series,
  projected,
  isFocusVisible,
  placed,
}: RrgSeriesOverlayProps) {
  if (projected.length === 0) return null;

  return (
    <g
      className="mk-rrg-active-overlay"
      data-code={series.code}
      data-quadrant={series.quadrant}
      data-active="true"
      data-focus-visible={isFocusVisible ? "true" : undefined}
      aria-hidden="true"
    >
      <SeriesPrimitives series={series} projected={projected} isActive={true} placed={placed} overlay={true} />
    </g>
  );
});
