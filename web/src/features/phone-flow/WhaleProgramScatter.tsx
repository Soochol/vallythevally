import { memo, useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { EmptyState } from "../phone-ui";
import { buildScatterPlot, type ScatterPointInput } from "./flowModel";

const PLOT_WIDTH = 358;
const PLOT_HEIGHT = 180;

export interface WhaleProgramScatterProps {
  readonly points: readonly ScatterPointInput[];
  readonly hasWatchlist: boolean;
  readonly onSelectSymbol: (symbol: SymbolCode) => void;
}

export const WhaleProgramScatter = memo(function WhaleProgramScatter({
  points,
  hasWatchlist,
  onSelectSymbol,
}: WhaleProgramScatterProps) {
  const layout = useMemo(() => buildScatterPlot(points, PLOT_WIDTH, PLOT_HEIGHT), [points]);

  return (
    <section className="phone-flow-scatter-card" aria-label="고래 프로그램 교차" data-testid="flow-whale-scatter">
      <div className="phone-flow-head">
        <h2 className="phone-flow-heading">
          <span>고래 × 프로그램</span>
          <span className="phone-flow-sub">관심종목 · 원 크기 = 거래대금</span>
        </h2>
      </div>

      {layout.points.length === 0 ? (
        <EmptyState
          kind="none"
          title={hasWatchlist ? "교차할 수급 자료가 아직 없습니다" : "관심종목이 비어 있습니다"}
        >
          <p>
            {hasWatchlist
              ? "관심종목의 고래 · 프로그램 순매수가 들어오면 사분면으로 표시됩니다."
              : "관심종목에 종목을 담으면 고래 · 프로그램 교차가 보입니다."}
          </p>
        </EmptyState>
      ) : (
        <>
          <svg
            className="phone-flow-scatter-svg"
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            role="img"
            aria-label={`고래 프로그램 교차 산점도, 둘 다 매수 ${layout.counts.bothBuy}종목, 둘 다 매도 ${layout.counts.bothSell}종목, 엇갈림 ${layout.counts.diverged}종목`}
            data-testid="flow-scatter-svg"
          >
            <rect
              x={layout.centerX}
              y={0}
              width={layout.centerX}
              height={layout.centerY}
              className="phone-flow-quad-buy"
            />
            <rect
              x={0}
              y={layout.centerY}
              width={layout.centerX}
              height={layout.centerY}
              className="phone-flow-quad-sell"
            />
            <line
              x1={layout.centerX}
              x2={layout.centerX}
              y1={0}
              y2={layout.height}
              className="phone-flow-axis-line"
            />
            <line
              x1={0}
              x2={layout.width}
              y1={layout.centerY}
              y2={layout.centerY}
              className="phone-flow-axis-line"
            />
            <text x={layout.width - 6} y={14} textAnchor="end" className="phone-flow-quad-label" data-tone="up">
              ▲ 둘 다 매수
            </text>
            <text x={6} y={layout.height - 6} className="phone-flow-quad-label" data-tone="down">
              ▼ 둘 다 매도
            </text>
            <text x={6} y={14} className="phone-flow-quad-label">
              엇갈림
            </text>
            <text x={layout.width - 6} y={layout.height - 6} textAnchor="end" className="phone-flow-quad-label">
              엇갈림
            </text>
            <text x={layout.width - 6} y={layout.centerY - 4} textAnchor="end" className="phone-flow-axis-caption">
              고래 순매수 →
            </text>
            <text x={layout.centerX + 4} y={14} className="phone-flow-axis-caption">
              ↑ 프로그램
            </text>

            {layout.points.map((point) => (
              <g
                key={point.symbol}
                className="phone-flow-dot-group"
                data-scatter-point={point.symbol}
                data-quadrant={point.quadrant}
                data-tone={point.tone}
                onClick={() => onSelectSymbol(point.symbol)}
              >
                <circle
                  cx={point.cx}
                  cy={point.cy}
                  r={point.radius}
                  data-tone={point.tone}
                  data-quadrant={point.quadrant}
                  className="phone-flow-dot"
                />
                <text
                  x={point.labelX}
                  y={point.cy + 4}
                  textAnchor={point.labelAnchor}
                  className="phone-flow-dot-label"
                >
                  {point.name.length > 6 ? point.name.slice(0, 6) : point.name}
                </text>
              </g>
            ))}
          </svg>

          <div className="phone-flow-scatter-meta" data-testid="flow-scatter-summary">
            <span className="phone-flow-scatter-counts num">
              <span className="phone-flow-tone-up">▲ 매수 {layout.counts.bothBuy}</span>
              <span className="phone-flow-tone-down">▼ 매도 {layout.counts.bothSell}</span>
              <span className="phone-flow-tone-flat">엇갈림 {layout.counts.diverged}</span>
            </span>
            <span className="phone-flow-sub">체결대금 교차 · 속이기 비용 높음</span>
          </div>
        </>
      )}
    </section>
  );
});
