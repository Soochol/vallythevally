import { type MouseEvent, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toneClass } from "./journalEngine";
import type { JournalTrade } from "./journalTypes";
import { buildMatrixModel, buildRibbonModel } from "./journalWhereChartModels";
import { formatWhereWon, type WhereTooltipContent } from "./journalWhereModel";

export interface WhereTooltipState {
  readonly content: WhereTooltipContent;
  readonly clientX: number;
  readonly clientY: number;
}

export interface WhereTooltipHandlers {
  readonly onHover: (content: WhereTooltipContent, e: MouseEvent<SVGElement>) => void;
  readonly onLeave: () => void;
}

export function WhereTooltip({ tip }: { readonly tip: WhereTooltipState | null }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ readonly left: number; readonly top: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (tip === null) return;
    const el = ref.current;
    const w = el?.offsetWidth ?? 220;
    const h = el?.offsetHeight ?? 140;
    let left = tip.clientX + 16;
    let top = tip.clientY + 16;
    if (left + w > window.innerWidth - 8) left = tip.clientX - w - 16;
    if (top + h > window.innerHeight - 8) top = tip.clientY - h - 16;
    setPos({ left: Math.max(8, left), top: Math.max(8, top) });
  }, [tip]);

  if (tip === null) return null;

  return (
    <div
      ref={ref}
      role="tooltip"
      className="jrn-v2-tip"
      data-testid="journal-where-tooltip"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
    >
      <b className="jrn-v2-tip-title">{tip.content.title}</b>
      {tip.content.rows.map((row) => (
        <div key={row.label} className="jrn-v2-tip-row">
          <span>{row.label}</span>
          <span className={row.tone ? `jrn-${row.tone}` : undefined}>{row.value}</span>
        </div>
      ))}
      {tip.content.foot !== undefined && tip.content.foot !== "" && (
        <div className="jrn-v2-tip-foot">{tip.content.foot}</div>
      )}
    </div>
  );
}

interface TimeRibbonProps extends WhereTooltipHandlers {
  readonly trades: readonly JournalTrade[];
  readonly afterCost: boolean;
  readonly width: number;
  readonly activeSlot: number | null;
  readonly onToggleSlot: (slot: number) => void;
}

export function TimeRibbonChart({
  trades,
  afterCost,
  width,
  activeSlot,
  onToggleSlot,
  onHover,
  onLeave,
}: TimeRibbonProps) {
  const clipBase = useId();
  const clipUp = `${clipBase}-up`;
  const clipDn = `${clipBase}-dn`;
  const model = useMemo(() => buildRibbonModel(trades, afterCost, width), [trades, afterCost, width]);
  const endTone = model.finalCum >= 0 ? "up" : "dn";

  return (
    <svg
      className={`jrn-v2-svg${activeSlot !== null ? " jrn-v2-has-sel" : ""}`}
      viewBox={`0 0 ${model.width} ${model.height}`}
      width={model.width}
      height={model.height}
      role="img"
      aria-label="손익 리본과 체결 스트립"
      data-testid="journal-chart-ribbon"
      onMouseLeave={onLeave}
    >
      <defs>
        <clipPath id={clipUp}>
          <rect
            x={model.left}
            y={model.top - 4}
            width={model.width - model.left - model.right}
            height={Math.max(0, model.y0 - model.top + 4)}
          />
        </clipPath>
        <clipPath id={clipDn}>
          <rect
            x={model.left}
            y={model.y0}
            width={model.width - model.left - model.right}
            height={Math.max(0, model.top + model.plotHeight - model.y0 + 4)}
          />
        </clipPath>
      </defs>

      {model.bands.map((b) => {
        const isSelected = activeSlot === b.session.idx;
        const netTone = toneClass(b.agg.net);
        return (
          <g
            key={b.session.idx}
            className={activeSlot !== null && !isSelected ? "jrn-v2-dim" : undefined}
          >
            {b.agg.n > 0 && (
              <rect
                x={b.x0 + 1}
                y={10}
                width={Math.max(0, b.x1 - b.x0 - 2)}
                height={model.top + model.plotHeight - 10}
                rx={6}
                className={b.agg.net >= 0 ? "jrn-v2-fill-up" : "jrn-v2-fill-dn"}
                opacity={b.tintOpacity.toFixed(3)}
              />
            )}
            {isSelected && (
              <rect
                x={b.x0 + 1.5}
                y={10.5}
                width={Math.max(0, b.x1 - b.x0 - 3)}
                height={model.sellStripY + 18 - 10.5}
                rx={6}
                className="jrn-v2-sel-frame"
              />
            )}
            <text className="jrn-v2-t" x={b.cx} y={28} textAnchor="middle">
              {b.session.short}
            </text>
            {b.agg.n > 0 ? (
              <text
                className={`jrn-v2-tn jrn-v2-num${netTone ? ` jrn-v2-fill-${netTone}` : ""}`}
                x={b.cx}
                y={46}
                textAnchor="middle"
              >
                {formatWhereWon(b.agg.net)}
              </text>
            ) : (
              <text className="jrn-v2-ts" x={b.cx} y={46} textAnchor="middle">
                —
              </text>
            )}
          </g>
        );
      })}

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

      <path d={model.areaPath} clipPath={`url(#${clipUp})`} className="jrn-v2-area-up" />
      <path d={model.areaPath} clipPath={`url(#${clipDn})`} className="jrn-v2-area-dn" />
      <path d={model.linePath} clipPath={`url(#${clipUp})`} className="jrn-v2-line-up" />
      <path d={model.linePath} clipPath={`url(#${clipDn})`} className="jrn-v2-line-dn" />

      <circle
        data-ribbon-dot=""
        className={`jrn-v2-dot jrn-v2-fill-${endTone}`}
        cx={model.endX}
        cy={model.endY}
        r={4.5}
      />
      {model.endLabelSpot !== undefined && (
        <text
          className="jrn-v2-tb jrn-v2-num jrn-v2-halo"
          x={model.endLabelSpot.x}
          y={model.endLabelSpot.y}
          textAnchor={model.endLabelSpot.anchor}
          data-ribbon-label=""
        >
          {model.endLabel}
        </text>
      )}

      <text className="jrn-v2-ts" x={model.left - 8} y={model.buyStripY + 12} textAnchor="end">
        매수
      </text>
      <line
        className="jrn-v2-gl"
        x1={model.left}
        x2={model.width - model.right}
        y1={model.buyStripY + 18}
        y2={model.buyStripY + 18}
      />
      {model.buyTicks.map((x, idx) => (
        <line
          key={`b-${idx}`}
          className="jrn-v2-tick"
          x1={x}
          x2={x}
          y1={model.buyStripY + 2}
          y2={model.buyStripY + 18}
        />
      ))}

      <text className="jrn-v2-ts" x={model.left - 8} y={model.sellStripY + 12} textAnchor="end">
        매도
      </text>
      <line
        className="jrn-v2-gl"
        x1={model.left}
        x2={model.width - model.right}
        y1={model.sellStripY + 18}
        y2={model.sellStripY + 18}
      />
      {model.sellTicks.map((x, idx) => (
        <line
          key={`s-${idx}`}
          className="jrn-v2-tick"
          x1={x}
          x2={x}
          y1={model.sellStripY + 2}
          y2={model.sellStripY + 18}
        />
      ))}

      {model.boundaryLabels.map((lbl, idx) => (
        <text
          key={`${lbl.label}-${idx}`}
          className="jrn-v2-ts jrn-v2-num"
          x={lbl.x}
          y={model.boundaryY}
          textAnchor={lbl.anchor}
        >
          {lbl.label}
        </text>
      ))}

      {model.bands.map((b) => (
        <rect
          key={`hit-${b.session.idx}`}
          className="jrn-v2-hit jrn-v2-clickable"
          x={b.x0 + 1}
          y={10}
          width={Math.max(0, b.x1 - b.x0 - 2)}
          height={model.sellStripY + 18 - 10}
          rx={6}
          data-testid={`journal-ribbon-slot-${b.session.idx}`}
          data-active={activeSlot === b.session.idx ? "true" : undefined}
          onMouseEnter={(e) => onHover(b.tooltip, e)}
          onMouseMove={(e) => onHover(b.tooltip, e)}
          onClick={() => onToggleSlot(b.session.idx)}
        />
      ))}

      {model.showSparseDots &&
        model.points.map((pt) => {
          const tone = pt.pnl >= 0 ? "up" : "dn";
          return (
            <g key={pt.trade.id}>
              <circle data-ribbon-dot="" className={`jrn-v2-dot jrn-v2-fill-${tone}`} cx={pt.x} cy={pt.y} r={5} />
              {pt.labelSpot !== undefined && (
                <text
                  className="jrn-v2-t jrn-v2-halo"
                  x={pt.labelSpot.x}
                  y={pt.labelSpot.y}
                  textAnchor={pt.labelSpot.anchor}
                  data-ribbon-label=""
                >
                  {pt.label}
                </text>
              )}
              <circle
                className="jrn-v2-dothit"
                cx={pt.x}
                cy={pt.y}
                r={12}
                data-testid={`journal-ribbon-dot-${pt.trade.id}`}
                onMouseEnter={(e) => onHover(pt.tooltip, e)}
                onMouseMove={(e) => onHover(pt.tooltip, e)}
              />
            </g>
          );
        })}
    </svg>
  );
}

interface TimeMatrixProps extends WhereTooltipHandlers {
  readonly trades: readonly JournalTrade[];
  readonly afterCost: boolean;
  readonly width: number;
  readonly activeMatrixCell: string | null;
  readonly onToggleMatrixCell: (key: string) => void;
}

export function TimeMatrixChart({
  trades,
  afterCost,
  width,
  activeMatrixCell,
  onToggleMatrixCell,
  onHover,
  onLeave,
}: TimeMatrixProps) {
  const model = useMemo(() => buildMatrixModel(trades, afterCost, width), [trades, afterCost, width]);

  return (
    <svg
      className="jrn-v2-svg"
      viewBox={`0 0 ${model.width} ${model.height}`}
      width={model.width}
      height={model.height}
      role="img"
      aria-label="진입에서 청산 시간대 매트릭스"
      data-testid="journal-chart-matrix"
      onMouseLeave={onLeave}
    >
      <text className="jrn-v2-ts" x={model.left} y={20}>
        청산 시간대 →
      </text>
      <text className="jrn-v2-ts" x={14} y={model.top - 12}>
        진입 ↓
      </text>
      <text className="jrn-v2-ts" x={model.width - 8} y={model.top - 12} textAnchor="end">
        진입 합계
      </text>

      {model.colLabels.map((label, j) => (
        <text
          key={label}
          className="jrn-v2-ts"
          x={model.left + j * model.cellWidth + model.cellWidth / 2}
          y={model.top - 12}
          textAnchor="middle"
        >
          {label}
        </text>
      ))}

      {model.rowTotals.map((row) => {
        const netTone = toneClass(row.agg.net);
        return (
          <g key={row.session.idx}>
            <text className="jrn-v2-tb" x={14} y={row.y}>
              {row.session.short}
            </text>
            <text
              className={`jrn-v2-tn jrn-v2-num${netTone ? ` jrn-v2-fill-${netTone}` : " jrn-v2-fill-mute"}`}
              x={model.width - 8}
              y={row.y}
              textAnchor="end"
            >
              {row.agg.n > 0 ? formatWhereWon(row.agg.net) : "—"}
            </text>
          </g>
        );
      })}

      {model.cells.map((cell) => {
        if (cell.impossible) {
          return (
            <rect
              key={cell.key}
              x={cell.x + 1}
              y={cell.y + 1}
              width={Math.max(0, cell.width - 2)}
              height={cell.height - 2}
              rx={5}
              className="jrn-v2-mx-imp"
            />
          );
        }
        if (cell.agg.n === 0) {
          return (
            <rect
              key={cell.key}
              x={cell.x + 1}
              y={cell.y + 1}
              width={Math.max(0, cell.width - 2)}
              height={cell.height - 2}
              rx={5}
              className="jrn-v2-mx-empty"
            />
          );
        }
        const isSelected = activeMatrixCell === cell.key;
        return (
          <g
            key={cell.key}
            className={activeMatrixCell !== null && !isSelected ? "jrn-v2-dim" : undefined}
          >
            <rect
              x={cell.x + 1}
              y={cell.y + 1}
              width={Math.max(0, cell.width - 2)}
              height={cell.height - 2}
              rx={5}
              className={cell.agg.net >= 0 ? "jrn-v2-fill-up" : "jrn-v2-fill-dn"}
              opacity={cell.opacity.toFixed(2)}
            />
            {isSelected && (
              <rect
                x={cell.x + 1.5}
                y={cell.y + 1.5}
                width={Math.max(0, cell.width - 3)}
                height={cell.height - 3}
                rx={5}
                className="jrn-v2-sel-frame"
              />
            )}
            <text
              className={`jrn-v2-tn jrn-v2-num ${cell.strongInk ? "jrn-v2-fill-ondata" : "jrn-v2-fill-ink"}`}
              x={cell.x + cell.width / 2}
              y={cell.y + cell.height / 2 + 4}
              textAnchor="middle"
            >
              {cell.agg.n}
            </text>
            <rect
              className="jrn-v2-hit jrn-v2-clickable"
              x={cell.x + 1}
              y={cell.y + 1}
              width={Math.max(0, cell.width - 2)}
              height={cell.height - 2}
              rx={5}
              data-testid={`journal-matrix-cell-${cell.key}`}
              data-active={isSelected ? "true" : undefined}
              onMouseEnter={(e) => {
                if (cell.tooltip !== null) onHover(cell.tooltip, e);
              }}
              onMouseMove={(e) => {
                if (cell.tooltip !== null) onHover(cell.tooltip, e);
              }}
              onClick={() => onToggleMatrixCell(cell.key)}
            />
          </g>
        );
      })}

      <text className="jrn-v2-ts" x={14} y={model.colTotalY}>
        청산 합계
      </text>
      {model.colTotals.map((col) => {
        const netTone = toneClass(col.agg.net);
        return (
          <text
            key={col.col}
            className={`jrn-v2-ts jrn-v2-num${netTone ? ` jrn-v2-fill-${netTone}` : ""}`}
            x={col.cx}
            y={model.colTotalY}
            textAnchor="middle"
          >
            {col.agg.n > 0 ? formatWhereWon(col.agg.net) : "—"}
          </text>
        );
      })}
    </svg>
  );
}
