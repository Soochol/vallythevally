import { memo, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from "react";
import type { MarketOverviewRrgQuadrant } from "../../api/generated/MarketOverviewRrgQuadrant";
import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";
import { signedRate } from "./marketFormat";
import { rrgQuadrantLabel, type Point2D } from "./proFormat";
import {
  RRG_PAD_B,
  RRG_PAD_L,
  RRG_PAD_R,
  RRG_PAD_T,
  RRG_SVG_H,
  RRG_SVG_W,
  type PlacedLabel,
  type RrgTrailSlot,
} from "./rrgPlotModel";
import { RrgSeriesMark } from "./RrgSeriesMark";

export interface RrgRestDot {
  readonly code: string;
  readonly name: string;
  readonly quadrant: MarketOverviewRrgQuadrant;
  readonly changeRate: number;
  readonly cx: number;
  readonly cy: number;
}

export interface RrgTrailEntry {
  readonly series: MarketOverviewRrgSeries;
  readonly projected: readonly Point2D[];
  readonly head: Point2D;
}

export interface HoveredRestLabel {
  readonly code: string;
  readonly name: string;
  readonly placed: PlacedLabel;
}

export interface RrgPlotSvgProps {
  svgRef: RefObject<SVGSVGElement | null>;
  plotCount: number;
  center: Point2D;
  xTicks: readonly number[];
  yTicks: readonly number[];
  projectPoint: (point: { rsRatio: number; rsMomentum: number }) => Point2D;
  restDots: readonly RrgRestDot[];
  trailEntries: readonly RrgTrailEntry[];
  slotByCode: ReadonlyMap<string, RrgTrailSlot>;
  labelPositions: ReadonlyMap<string, PlacedLabel>;
  hoveredCode: string | null;
  hoveredRestLabel: HoveredRestLabel | null;
  onPointerOver: (event: PointerEvent<SVGSVGElement>) => void;
  onPointerOut: (event: PointerEvent<SVGSVGElement>) => void;
  onFocus: (event: FocusEvent<SVGSVGElement>) => void;
  onBlur: (event: FocusEvent<SVGSVGElement>) => void;
  onClick: (event: MouseEvent<SVGSVGElement>) => void;
  onKeyDown: (event: KeyboardEvent<SVGSVGElement>) => void;
}

const RrgRestDots = memo(function RrgRestDots({
  dots,
  hoveredCode,
}: {
  dots: readonly RrgRestDot[];
  hoveredCode: string | null;
}) {
  if (dots.length === 0) return null;
  return (
    <g className="mk-rrg-rest-layer">
      {dots.map((dot) => {
        const isHot = hoveredCode === dot.code;
        return (
          <circle
            key={dot.code}
            className="mk-rrg-rest"
            data-code={dot.code}
            data-quadrant={dot.quadrant}
            data-hot={isHot ? "true" : "false"}
            cx={dot.cx}
            cy={dot.cy}
            r={isHot ? 6 : 4}
            tabIndex={0}
            aria-label={`${dot.name} ${rrgQuadrantLabel(dot.quadrant)} ${signedRate(dot.changeRate)}`}
          />
        );
      })}
    </g>
  );
});

export function RrgPlotSvg({
  svgRef,
  plotCount,
  center,
  xTicks,
  yTicks,
  projectPoint,
  restDots,
  trailEntries,
  slotByCode,
  labelPositions,
  hoveredCode,
  hoveredRestLabel,
  onPointerOver,
  onPointerOut,
  onFocus,
  onBlur,
  onClick,
  onKeyDown,
}: RrgPlotSvgProps) {
  return (
    <div className="mk-rrg-plot-wrap">
      <svg
        ref={svgRef}
        className="mk-rrg-svg"
        viewBox={`0 0 ${RRG_SVG_W} ${RRG_SVG_H}`}
        role="img"
        aria-label={`순환 지도 4분면 그래프 ${plotCount}개 항목`}
        onPointerOver={onPointerOver}
        onPointerOut={onPointerOut}
        onFocus={onFocus}
        onBlur={onBlur}
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        {xTicks.map((tick) => {
          const x = projectPoint({ rsRatio: tick, rsMomentum: 100 }).x;
          const isBase = Math.abs(tick - 100) < 1e-6;
          return (
            <g key={`xt-${tick}`}>
              {!isBase && <line className="mk-rrg-grid" x1={x} y1={RRG_PAD_T} x2={x} y2={RRG_SVG_H - RRG_PAD_B} />}
              <text className="mk-rrg-tick mk-num" data-base={isBase ? "true" : undefined} x={x} y={RRG_SVG_H - RRG_PAD_B + 15} textAnchor="middle">
                {tick}
              </text>
            </g>
          );
        })}
        {yTicks.map((tick) => {
          const y = projectPoint({ rsRatio: 100, rsMomentum: tick }).y;
          const isBase = Math.abs(tick - 100) < 1e-6;
          return (
            <g key={`yt-${tick}`}>
              {!isBase && <line className="mk-rrg-grid" x1={RRG_PAD_L} y1={y} x2={RRG_SVG_W - RRG_PAD_R} y2={y} />}
              <text className="mk-rrg-tick mk-num" data-base={isBase ? "true" : undefined} x={RRG_PAD_L - 8} y={y + 4} textAnchor="end">
                {tick}
              </text>
            </g>
          );
        })}

        <rect className="mk-rrg-frame" x={RRG_PAD_L} y={RRG_PAD_T} width={RRG_SVG_W - RRG_PAD_L - RRG_PAD_R} height={RRG_SVG_H - RRG_PAD_T - RRG_PAD_B} />
        <line className="mk-rrg-axis" x1={center.x} y1={RRG_PAD_T} x2={center.x} y2={RRG_SVG_H - RRG_PAD_B} />
        <line className="mk-rrg-axis" x1={RRG_PAD_L} y1={center.y} x2={RRG_SVG_W - RRG_PAD_R} y2={center.y} />

        <text className="mk-rrg-quad-text" data-quadrant="improving" x={RRG_PAD_L + 10} y={RRG_PAD_T + 18} textAnchor="start">
          {rrgQuadrantLabel("improving")}
        </text>
        <text className="mk-rrg-quad-text" data-quadrant="leading" x={RRG_SVG_W - RRG_PAD_R - 10} y={RRG_PAD_T + 18} textAnchor="end">
          {rrgQuadrantLabel("leading")}
        </text>
        <text className="mk-rrg-quad-text" data-quadrant="lagging" x={RRG_PAD_L + 10} y={RRG_SVG_H - RRG_PAD_B - 10} textAnchor="start">
          {rrgQuadrantLabel("lagging")}
        </text>
        <text className="mk-rrg-quad-text" data-quadrant="weakening" x={RRG_SVG_W - RRG_PAD_R - 10} y={RRG_SVG_H - RRG_PAD_B - 10} textAnchor="end">
          {rrgQuadrantLabel("weakening")}
        </text>

        <text className="mk-rrg-axis-caption" x={(RRG_PAD_L + RRG_SVG_W - RRG_PAD_R) / 2} y={RRG_SVG_H - 8} textAnchor="middle">
          RS-Ratio (상대강도 · 100 기준)
        </text>
        <text
          className="mk-rrg-axis-caption"
          x={14}
          y={(RRG_PAD_T + RRG_SVG_H - RRG_PAD_B) / 2}
          textAnchor="middle"
          transform={`rotate(-90 14 ${(RRG_PAD_T + RRG_SVG_H - RRG_PAD_B) / 2})`}
        >
          RS-Momentum
        </text>

        <RrgRestDots dots={restDots} hoveredCode={hoveredCode} />

        {trailEntries.map(({ series, projected }) => {
          const slot = slotByCode.get(series.code)!;
          const isHot = hoveredCode === series.code;
          const dimmed = hoveredCode !== null && !isHot;
          return (
            <RrgSeriesMark
              key={series.code}
              series={series}
              projected={projected}
              slot={slot}
              isHot={isHot}
              dimmed={dimmed}
            />
          );
        })}

        <g className="mk-rrg-labels" aria-hidden="true">
          {trailEntries.map(({ series }) => {
            const placed = labelPositions.get(series.code);
            if (placed === undefined) return null;
            const slot = slotByCode.get(series.code)!;
            const isHot = hoveredCode === series.code;
            const dimmed = hoveredCode !== null && !isHot;
            return (
              <text
                key={series.code}
                className="mk-rrg-node-label"
                data-code={series.code}
                data-trail-slot={slot}
                data-hot={isHot ? "true" : "false"}
                data-dimmed={dimmed ? "true" : "false"}
                x={placed.x}
                y={placed.y}
                textAnchor={placed.anchor}
              >
                {series.name}
              </text>
            );
          })}
          {hoveredRestLabel !== null && (
            <text
              className="mk-rrg-node-label"
              data-code={hoveredRestLabel.code}
              data-hot="true"
              x={hoveredRestLabel.placed.x}
              y={hoveredRestLabel.placed.y}
              textAnchor={hoveredRestLabel.placed.anchor}
            >
              {hoveredRestLabel.name}
            </text>
          )}
        </g>
      </svg>
    </div>
  );
}
