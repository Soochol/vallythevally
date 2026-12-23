import { useMemo } from "react";
import { toneClass } from "./journalEngine";
import type { JournalTrade } from "./journalTypes";
import {
  buildMirrorModel,
  buildQuadModel,
  buildScatterModel,
  buildStripModel,
  type StripLaneDef,
} from "./journalWhereChartModels";
import { formatWhereWon, formatWinRate } from "./journalWhereModel";
import type { WhereTooltipHandlers } from "./JournalWhereTimeCharts";

interface StyleQuadProps extends WhereTooltipHandlers {
  readonly trades: readonly JournalTrade[];
  readonly afterCost: boolean;
  readonly width: number;
  readonly activeStyle: number | null;
  readonly onToggleStyle: (styleIdx: number) => void;
}

export function StyleQuadChart({
  trades,
  afterCost,
  width,
  activeStyle,
  onToggleStyle,
  onHover,
  onLeave,
}: StyleQuadProps) {
  const model = useMemo(() => buildQuadModel(trades, afterCost, width), [trades, afterCost, width]);

  return (
    <svg
      className="jrn-v2-svg"
      viewBox={`0 0 ${model.width} ${model.height}`}
      width={model.width}
      height={model.height}
      role="img"
      aria-label="진입 방식 기대값 지도"
      data-testid="journal-chart-quad"
      onMouseLeave={onLeave}
    >
      <path d={model.winAreaPath} className="jrn-v2-zone-up" />
      <path d={model.lossAreaPath} className="jrn-v2-zone-dn" />

      {model.xTicks.map((tk) => (
        <g key={tk.value}>
          <line
            className="jrn-v2-gl"
            x1={tk.x}
            x2={tk.x}
            y1={model.top}
            y2={model.top + model.plotHeight}
          />
          <text className="jrn-v2-ts jrn-v2-num" x={tk.x} y={model.top + model.plotHeight + 17} textAnchor="middle">
            {tk.label}
          </text>
        </g>
      ))}

      {model.yTicks.map((tk) => (
        <g key={tk.value}>
          <line
            className={tk.value === 1 ? "jrn-v2-ax" : "jrn-v2-gl"}
            x1={model.left}
            x2={model.width - model.right}
            y1={tk.y}
            y2={tk.y}
          />
          <text className="jrn-v2-ts jrn-v2-num" x={model.left - 8} y={tk.y + 3.5} textAnchor="end">
            {tk.label}
          </text>
        </g>
      ))}

      <path d={model.curvePath} className="jrn-v2-beven" />
      <text className="jrn-v2-t" x={model.curveLabelX} y={model.curveLabelY}>
        본전선 — 이 선 위라야 남는다
      </text>
      <text className="jrn-v2-tb" x={model.winZoneX} y={model.winZoneY} textAnchor="middle">
        할수록 버는 구역
      </text>
      <text className="jrn-v2-tb" x={model.lossZoneX} y={model.lossZoneY} textAnchor="middle">
        할수록 잃는 구역
      </text>
      <text className="jrn-v2-ts" x={model.left} y={16}>
        손익비 (평균 수익 ÷ 평균 손실) ↑
      </text>
      <text className="jrn-v2-ts" x={model.width - model.right} y={model.top + model.plotHeight + 36} textAnchor="end">
        승률 →
      </text>

      {model.bubbles.map((b) => {
        const isSelected = activeStyle === b.style.idx;
        const styleClass = `jrn-v2-s${b.style.idx}`;
        return (
          <g
            key={b.style.idx}
            className={activeStyle !== null && !isSelected ? "jrn-v2-dim" : undefined}
          >
            {b.pinned ? (
              <circle
                cx={b.cx}
                cy={b.cy}
                r={b.r}
                className={`jrn-v2-bubble-pin ${styleClass}-stroke`}
              />
            ) : (
              <circle
                cx={b.cx}
                cy={b.cy}
                r={b.r}
                className={`jrn-v2-dot jrn-v2-bubble ${styleClass}-fill`}
              />
            )}
            {isSelected && <circle cx={b.cx} cy={b.cy} r={b.r + 3.5} className="jrn-v2-sel-ring" />}
            <text className="jrn-v2-tb jrn-v2-halo" x={b.labelX} y={b.cy - 2} textAnchor={b.labelAnchor}>
              {`${b.style.name} · ${b.agg.n}건`}
            </text>
            <text className="jrn-v2-t jrn-v2-num jrn-v2-halo" x={b.labelX} y={b.cy + 13} textAnchor={b.labelAnchor}>
              {b.detailText}
              <tspan className={`jrn-v2-tn${b.netTone ? ` jrn-v2-fill-${b.netTone}` : ""}`}>{b.netText}</tspan>
            </text>
            <circle
              className="jrn-v2-dothit jrn-v2-clickable"
              cx={b.cx}
              cy={b.cy}
              r={b.r + 7}
              data-testid={`journal-quad-style-${b.style.idx}`}
              data-active={isSelected ? "true" : undefined}
              onMouseEnter={(e) => onHover(b.tooltip, e)}
              onMouseMove={(e) => onHover(b.tooltip, e)}
              onClick={() => onToggleStyle(b.style.idx)}
            />
          </g>
        );
      })}
    </svg>
  );
}

interface LaneStripProps extends WhereTooltipHandlers {
  readonly trades: readonly JournalTrade[];
  readonly emptyLabel: string;
  readonly afterCost: boolean;
  readonly width: number;
  readonly lanes: readonly StripLaneDef[];
  readonly rowHeight: number;
  readonly label: string;
  readonly testId: string;
  readonly laneTestId: (key: string) => string;
  readonly activeKey: string | null;
  readonly onToggle: (key: string) => void;
}

export function LaneStripChart({
  trades,
  emptyLabel,
  afterCost,
  width,
  lanes,
  rowHeight,
  label,
  testId,
  laneTestId,
  activeKey,
  onToggle,
  onHover,
  onLeave,
}: LaneStripProps) {
  const model = useMemo(() => buildStripModel(trades, afterCost, width, lanes, rowHeight), [trades, afterCost, width, lanes, rowHeight]);
  const plotBottom = model.top + model.lanes.length * model.rowHeight;

  return (
    <svg
      className="jrn-v2-svg"
      viewBox={`0 0 ${model.width} ${model.height}`}
      width={model.width}
      height={model.height}
      role="img"
      aria-label={label}
      data-testid={testId}
      onMouseLeave={onLeave}
    >
      {model.xTicks.map((tk) => (
        <g key={tk.value}>
          <line
            className={tk.value === 0 ? "jrn-v2-ax" : "jrn-v2-gl"}
            x1={tk.x}
            x2={tk.x}
            y1={model.top}
            y2={plotBottom}
          />
          <text className="jrn-v2-ts jrn-v2-num" x={tk.x} y={plotBottom + 17} textAnchor="middle">
            {tk.label}
          </text>
        </g>
      ))}

      <text className="jrn-v2-ts" x={model.minX} y={18}>
        ← 손실 거래
      </text>
      <text className="jrn-v2-ts" x={model.maxX} y={18} textAnchor="end">
        수익 거래 →
      </text>

      {model.lanes.map((lane, idx) => {
        const isSelected = activeKey === lane.lane.key;
        return (
          <g
            key={lane.lane.key}
            className={activeKey !== null && !isSelected ? "jrn-v2-dim" : undefined}
          >
            {idx > 0 && (
              <line
                className="jrn-v2-gl"
                x1={14}
                x2={model.width - model.right}
                y1={lane.topY}
                y2={lane.topY}
              />
            )}
            {lane.lane.toneClass !== null && <circle cx={20} cy={lane.centerY - 9} r={5} className={lane.lane.toneClass} />}
            <text className="jrn-v2-tb" x={lane.lane.toneClass === null ? 14 : 32} y={lane.centerY - 5}>
              {lane.lane.label}
            </text>
            <text className="jrn-v2-t jrn-v2-num" x={14} y={lane.centerY + 13}>
              {lane.agg.n > 0 ? `${lane.agg.n}건 · 승률 ${formatWinRate(lane.agg.wr)}` : emptyLabel}
            </text>
            <rect
              className="jrn-v2-hit jrn-v2-clickable"
              x={8}
              y={lane.topY + 4}
              width={model.left - 14}
              height={model.rowHeight - 8}
              rx={6}
              data-testid={laneTestId(lane.lane.key)}
              data-active={isSelected ? "true" : undefined}
              onClick={() => onToggle(lane.lane.key)}
            />

            {lane.markers.map((m) => (
              <g key={m.kind}>
                <line
                  className="jrn-v2-mean-line"
                  x1={m.x}
                  x2={m.x}
                  y1={lane.centerY - Math.min(26, rowHeight / 2 - 4)}
                  y2={lane.centerY + Math.min(26, rowHeight / 2 - 4)}
                />
                <text
                  className="jrn-v2-ts jrn-v2-num jrn-v2-fill-ink jrn-v2-halo"
                  x={m.x}
                  y={lane.centerY + m.labelOffsetY}
                  textAnchor="middle"
                >
                  {m.label}
                </text>
              </g>
            ))}

            {lane.points.map((pt) => {
              const fillClass =
                pt.pnl > 0 ? "jrn-v2-fill-up" : pt.pnl < 0 ? "jrn-v2-fill-dn" : "jrn-v2-fill-mute";
              return (
                <g key={pt.trade.id}>
                  <circle className={`jrn-v2-dot ${fillClass}`} cx={pt.x} cy={pt.y} r={4.5} />
                  <circle
                    className="jrn-v2-dothit"
                    cx={pt.x}
                    cy={pt.y}
                    r={9}
                    data-testid={`journal-strip-dot-${pt.trade.id}`}
                    onMouseEnter={(e) => onHover(pt.tooltip, e)}
                    onMouseMove={(e) => onHover(pt.tooltip, e)}
                  />
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

interface HoldMirrorProps extends WhereTooltipHandlers {
  readonly trades: readonly JournalTrade[];
  readonly emptyLabel: string;
  readonly afterCost: boolean;
  readonly width: number;
  readonly activeHold: number | null;
  readonly onToggleHold: (holdIdx: number) => void;
}

export function HoldMirrorChart({
  trades,
  emptyLabel,
  afterCost,
  width,
  activeHold,
  onToggleHold,
  onHover,
  onLeave,
}: HoldMirrorProps) {
  const model = useMemo(() => buildMirrorModel(trades, afterCost, width), [trades, afterCost, width]);

  return (
    <svg
      className="jrn-v2-svg"
      viewBox={`0 0 ${model.width} ${model.height}`}
      width={model.width}
      height={model.height}
      role="img"
      aria-label="보유기간 수익 손실 미러 분포와 보유시간 중앙값 비교"
      data-testid="journal-chart-mirror"
      onMouseLeave={onLeave}
    >
      <text className="jrn-v2-ts" x={model.left - 10} y={model.y0 - model.halfHeight / 2} textAnchor="end">
        번 돈
      </text>
      <text className="jrn-v2-ts" x={model.left - 10} y={model.y0 + model.halfHeight / 2 + 6} textAnchor="end">
        잃은 돈
      </text>

      {model.buckets.map((b, idx) =>
        idx > 0 ? (
          <line
            key={`div-${b.hold.idx}`}
            className="jrn-v2-gl"
            x1={b.x0}
            x2={b.x0}
            y1={model.top}
            y2={model.rugY + 34}
          />
        ) : null,
      )}

      <line
        className="jrn-v2-ax"
        x1={model.left}
        x2={model.width - model.right}
        y1={model.y0}
        y2={model.y0}
      />

      {model.buckets.map((b) => {
        const isSelected = activeHold === b.hold.idx;
        const netTone = toneClass(b.agg.net);
        return (
          <g
            key={b.hold.idx}
            className={activeHold !== null && !isSelected ? "jrn-v2-dim" : undefined}
          >
            {isSelected && (
              <rect
                x={b.x0 + 1.5}
                y={model.top + 0.5}
                width={Math.max(0, b.x1 - b.x0 - 3)}
                height={model.labelY + 24 - model.top}
                rx={6}
                className="jrn-v2-sel-frame"
              />
            )}
            {b.winBarPath !== null && (
              <>
                <path d={b.winBarPath} className="jrn-v2-fill-up" />
                <text
                  className="jrn-v2-tn jrn-v2-num jrn-v2-fill-ink"
                  x={b.cx}
                  y={b.winBarTopY - 18}
                  textAnchor="middle"
                >
                  {formatWhereWon(b.agg.gw)}
                </text>
                <text className="jrn-v2-ts" x={b.cx} y={b.winBarTopY - 5} textAnchor="middle">
                  {`${b.agg.w}승`}
                </text>
              </>
            )}
            {b.lossBarPath !== null && (
              <>
                <path d={b.lossBarPath} className="jrn-v2-fill-dn" />
                <text
                  className="jrn-v2-tn jrn-v2-num jrn-v2-fill-ink"
                  x={b.cx}
                  y={b.lossBarBottomY + 15}
                  textAnchor="middle"
                >
                  {formatWhereWon(b.agg.gl)}
                </text>
                <text className="jrn-v2-ts" x={b.cx} y={b.lossBarBottomY + 28} textAnchor="middle">
                  {`${b.agg.l}패`}
                </text>
              </>
            )}
            <text className="jrn-v2-tb" x={b.cx} y={model.labelY} textAnchor="middle">
              {b.hold.name}
            </text>
            <text
              className={`jrn-v2-t jrn-v2-num${b.agg.n > 0 && netTone ? ` jrn-v2-fill-${netTone}` : ""}`}
              x={b.cx}
              y={model.labelY + 16}
              textAnchor="middle"
            >
              {b.agg.n > 0 ? `순 ${formatWhereWon(b.agg.net)}` : emptyLabel}
            </text>
            <rect
              className="jrn-v2-hit jrn-v2-clickable"
              x={b.x0 + 1}
              y={model.top}
              width={Math.max(0, b.x1 - b.x0 - 2)}
              height={model.labelY + 24 - model.top}
              rx={6}
              data-testid={`journal-mirror-hold-${b.hold.idx}`}
              data-active={isSelected ? "true" : undefined}
              onMouseEnter={(e) => onHover(b.tooltip, e)}
              onMouseMove={(e) => onHover(b.tooltip, e)}
              onClick={() => onToggleHold(b.hold.idx)}
            />
          </g>
        );
      })}

      <line
        className="jrn-v2-ax"
        x1={model.left}
        x2={model.width - model.right}
        y1={model.rugY}
        y2={model.rugY}
      />
      <text className="jrn-v2-ts" x={model.left - 10} y={model.rugY - 8} textAnchor="end">
        수익 거래
      </text>
      <text className="jrn-v2-ts" x={model.left - 10} y={model.rugY + 17} textAnchor="end">
        손실 거래
      </text>

      {model.rugTicks.map((tick) => (
        <line
          key={tick.trade.id}
          className={tick.win ? "jrn-v2-rug-up" : "jrn-v2-rug-dn"}
          x1={tick.x}
          x2={tick.x}
          y1={tick.win ? model.rugY - 4 : model.rugY + 4}
          y2={tick.win ? model.rugY - 18 : model.rugY + 18}
          onMouseEnter={(e) => onHover(tick.tooltip, e)}
          onMouseMove={(e) => onHover(tick.tooltip, e)}
        />
      ))}

      {model.medianMarkers.map((m) => (
        <g key={m.kind}>
          <line className="jrn-v2-median-stem" x1={m.x} x2={m.x} y1={model.rugY} y2={m.y} />
          <circle
            className={`jrn-v2-dot ${m.kind === "win" ? "jrn-v2-fill-up" : "jrn-v2-fill-dn"}`}
            cx={m.x}
            cy={m.y}
            r={5.5}
          />
          <text className="jrn-v2-tb jrn-v2-num jrn-v2-halo" x={m.textX} y={m.y + 4} textAnchor={m.anchor}>
            {m.text}
          </text>
        </g>
      ))}
    </svg>
  );
}

interface HoldScatterProps extends WhereTooltipHandlers {
  readonly trades: readonly JournalTrade[];
  readonly afterCost: boolean;
  readonly width: number;
  readonly activeHold: number | null;
  readonly onToggleHold: (holdIdx: number) => void;
}

export function HoldScatterChart({
  trades,
  afterCost,
  width,
  activeHold,
  onToggleHold,
  onHover,
  onLeave,
}: HoldScatterProps) {
  const model = useMemo(() => buildScatterModel(trades, afterCost, width), [trades, afterCost, width]);
  const plotBottom = model.top + model.plotHeight;

  return (
    <svg
      className="jrn-v2-svg"
      viewBox={`0 0 ${model.width} ${model.height}`}
      width={model.width}
      height={model.height}
      role="img"
      aria-label="보유시간 대비 수익률 산점도"
      data-testid="journal-chart-scatter"
      onMouseLeave={onLeave}
    >
      {model.yTicks.map((tk) => (
        <g key={tk.value}>
          <line
            className={tk.value === 0 ? "jrn-v2-ax" : "jrn-v2-gl"}
            x1={model.left}
            x2={model.width - model.right}
            y1={tk.y}
            y2={tk.y}
          />
          <text className="jrn-v2-ts jrn-v2-num" x={model.left - 8} y={tk.y + 3.5} textAnchor="end">
            {tk.label}
          </text>
        </g>
      ))}

      {model.buckets.map((b, idx) => {
        const isSelected = activeHold === b.hold.idx;
        return (
          <g
            key={b.hold.idx}
            className={activeHold !== null && !isSelected ? "jrn-v2-dim" : undefined}
          >
            {idx > 0 && (
              <line className="jrn-v2-gl" x1={b.x0} x2={b.x0} y1={model.top} y2={plotBottom} />
            )}
            {b.iqrBox !== null && (
              <rect
                className="jrn-v2-iqr"
                x={b.x0 + 8}
                y={b.iqrBox.y}
                width={Math.max(0, b.x1 - b.x0 - 16)}
                height={b.iqrBox.height}
                rx={5}
              />
            )}
            {b.medianLine !== null && (
              <>
                <line
                  className="jrn-v2-mean-line"
                  x1={b.x0 + 8}
                  x2={b.x1 - 8}
                  y1={b.medianLine.y}
                  y2={b.medianLine.y}
                />
                <text
                  className="jrn-v2-ts jrn-v2-num jrn-v2-fill-ink jrn-v2-halo"
                  x={b.x1 - 10}
                  y={b.medianLine.y - 6}
                  textAnchor="end"
                >
                  {b.medianLine.label}
                </text>
              </>
            )}
            <text className="jrn-v2-tb" x={b.cx} y={plotBottom + 20} textAnchor="middle">
              {b.hold.name}
            </text>
            <text className="jrn-v2-ts jrn-v2-num" x={b.cx} y={plotBottom + 35} textAnchor="middle">
              {b.count > 0 ? `${b.count}건` : "—"}
            </text>
            <rect
              className="jrn-v2-hit jrn-v2-clickable"
              x={b.x0 + 1}
              y={plotBottom + 4}
              width={Math.max(0, b.x1 - b.x0 - 2)}
              height={38}
              rx={5}
              data-testid={`journal-scatter-hold-${b.hold.idx}`}
              data-active={isSelected ? "true" : undefined}
              onClick={() => onToggleHold(b.hold.idx)}
            />
          </g>
        );
      })}

      <text className="jrn-v2-ts" x={model.left} y={model.height - 6}>
        보유시간 (구간 안에서는 로그 눈금) →
      </text>

      {model.points.map((pt) => {
        const fillClass =
          pt.pnl > 0 ? "jrn-v2-fill-up" : pt.pnl < 0 ? "jrn-v2-fill-dn" : "jrn-v2-fill-mute";
        return (
          <g key={pt.trade.id}>
            <circle className={`jrn-v2-dot ${fillClass}`} cx={pt.x} cy={pt.y} r={4.5} />
            {pt.directLabel !== null && (
              <text
                className="jrn-v2-t jrn-v2-halo"
                x={pt.directLabelX}
                y={pt.y + 4}
                textAnchor={pt.directLabelAnchor}
              >
                {pt.directLabel}
              </text>
            )}
            <circle
              className="jrn-v2-dothit"
              cx={pt.x}
              cy={pt.y}
              r={10}
              data-testid={`journal-scatter-dot-${pt.trade.id}`}
              onMouseEnter={(e) => onHover(pt.tooltip, e)}
              onMouseMove={(e) => onHover(pt.tooltip, e)}
            />
          </g>
        );
      })}
    </svg>
  );
}
