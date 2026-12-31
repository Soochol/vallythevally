import { type MouseEvent, useCallback, useId, useMemo, useRef } from "react";
import { TipDrop } from "../../overlay/TipDrop";
import { circleRect } from "../../overlay/tipPlace";
import { STRIP_HEIGHT } from "../income/incomeGraph";
import { PnlGradients } from "../income/PnlGradients";
import { dayShortLabel, formatCompactWon, formatWon, tradePnl } from "../journalEngine";
import type { JournalTrade } from "../journalTypes";
import { pnlColor, pnlTone } from "../pnlTone";
import { useBoxSize } from "../useBoxSize";
import type { SimulatedTrade } from "./ruleEngine";
import { ruleGraph } from "./ruleGraph";
import { outcomeText } from "./ruleText";

interface Props {
  readonly results: readonly SimulatedTrade[];
  readonly afterCost: boolean;
  readonly withRules: boolean;
  readonly drawKey: string;
  readonly hoveredId: string | null;
  readonly onHover: (tradeId: string | null) => void;
  readonly onOpen: (trade: JournalTrade) => void;
}

function Tip({ result, actual, total, withRules }: { result: SimulatedTrade; actual: number; total: number; withRules: boolean }) {
  const value = withRules ? result.pnl - actual : actual;
  const outcome = outcomeText(result);
  return (
    <div className="jrn-income-point">
      {`${dayShortLabel(result.trade.exitDay)} ${result.trade.name}`}
      <b className={pnlTone(value)}>{`${formatWon(value)}원`}</b>
      {!withRules && <span>{`쌓인 손익 ${formatWon(total)}원`}</span>}
      {withRules && <span>{result.changed ? `실제 ${formatWon(actual)} → 규칙 ${formatWon(result.pnl)}` : "규칙과 상관없는 매매"}</span>}
      {withRules && outcome !== "" && <span>{outcome}</span>}
    </div>
  );
}

export function RuleChart({ results, afterCost, withRules, drawKey, hoveredId, onHover, onOpen }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const { width, height } = useBoxSize(box);
  const id = useId().replace(/[^\w-]/g, "");
  const graph = useMemo(() => {
    const steps = results.map(({ trade, pnl }) => ({ day: trade.exitDay, actual: tradePnl(trade, afterCost), simulated: pnl }));
    return ruleGraph(steps, withRules, width, height);
  }, [results, afterCost, withRules, width, height]);
  const hovered = hoveredId === null ? -1 : results.findIndex(({ trade }) => trade.id === hoveredId);
  const slot = graph.slots[hovered];
  const last = graph.slots.at(-1);

  const tipAnchor = useCallback(() => {
    const rect = box.current?.getBoundingClientRect();
    return rect && slot && circleRect(rect.left + slot.x + graph.step, rect.top + slot.y, 6);
  }, [slot, graph.step]);

  const resultAt = (event: MouseEvent<HTMLDivElement>): SimulatedTrade | undefined =>
    results[Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left) / graph.step)];
  const gap = Math.min(3, graph.step * 0.25);
  const barWidth = Math.max(0.6, graph.step - gap);

  return (
    <div
      ref={box}
      className="jrn-income-chart jrn-rule-chart"
      data-testid="journal-rule-chart"
      data-opens={slot === undefined ? undefined : ""}
      onPointerMove={(event) => onHover(resultAt(event)?.trade.id ?? null)}
      onPointerLeave={() => onHover(null)}
      onClick={(event) => {
        const pressed = resultAt(event);
        if (pressed !== undefined) onOpen(pressed.trade);
      }}
    >
      {results.length === 0 && <p className="jrn-income-none">이 기간에 판 종목이 없습니다</p>}
      {width > 0 && last !== undefined && (
        <svg role="img" aria-label={withRules ? "실제 손익과 규칙대로 했을 때의 쌓인 손익" : "쌓인 손익"}>
          <defs>
            <PnlGradients id={id} top={graph.top} bottom={graph.bottom} zeroY={graph.zeroY} />
            <clipPath id={`${id}-clip`}>
              <rect key={drawKey} className="jrn-income-reveal" x={-4} y={-20} width={width + 24} height={height + 40} />
            </clipPath>
          </defs>
          <line className="jrn-income-zero" x1={0} x2={graph.plotWidth} y1={graph.zeroY} y2={graph.zeroY} />
          <g clipPath={`url(#${id}-clip)`}>
            <path d={graph.area} fill={`url(#${id}-area)`} />
            <path className="jrn-rule-actual" d={graph.actualLine} />
            <path className="jrn-income-line" d={graph.line} stroke={`url(#${id}-line)`} />
          </g>
          {graph.slots.map(({ x, difference, strength, dayLabel }, index) => (
            <g key={results[index]!.trade.id}>
              <rect
                x={x + gap / 2}
                y={graph.stripY}
                width={barWidth}
                height={STRIP_HEIGHT}
                rx={Math.min(3, barWidth / 2)}
                fill={difference === 0 ? "var(--raised)" : pnlColor(difference)}
                opacity={difference === 0 ? 1 : strength}
              />
              {dayLabel !== null && <text x={x} y={height - 6}>{dayLabel}</text>}
            </g>
          ))}
          <text x={graph.plotWidth + 14} y={graph.stripY + 7}>{withRules ? "차이" : "손익"}</text>
          <g key={drawKey} className="jrn-income-late">
            {withRules && (
              <>
                <circle cx={graph.plotWidth} cy={last.actualY} r={3.5} fill="var(--text-3)" stroke="var(--page-bg)" strokeWidth={1.5} />
                <text x={graph.plotWidth + 14} y={graph.actualLabelY + 4}>{`실제 ${formatCompactWon(last.actualTotal)}`}</text>
              </>
            )}
            <circle cx={graph.plotWidth} cy={last.y} r={9} fill={pnlColor(last.total)} opacity={0.18} />
            <circle cx={graph.plotWidth} cy={last.y} r={4.5} fill={pnlColor(last.total)} stroke="var(--page-bg)" strokeWidth={2} />
            <text className="jrn-income-end" x={graph.plotWidth + 14} y={graph.endLabelY + 4.5}>{`${withRules ? "규칙 " : ""}${formatCompactWon(last.total)}`}</text>
          </g>
          {slot !== undefined && (
            <g className="jrn-income-focus">
              <rect x={-12} y={0} width={slot.x + 12} height={height} />
              <rect x={slot.x + graph.step} y={0} width={Math.max(0, width - slot.x - graph.step + 12)} height={height} />
              <line x1={slot.x + graph.step} x2={slot.x + graph.step} y1={graph.top} y2={graph.stripY - 4} />
              {withRules && <circle cx={slot.x + graph.step} cy={slot.actualY} r={3.5} fill="var(--text-3)" stroke="var(--page-bg)" strokeWidth={1.5} />}
              <circle cx={slot.x + graph.step} cy={slot.y} r={5} fill={pnlColor(slot.total)} stroke="var(--page-bg)" strokeWidth={2} />
            </g>
          )}
        </svg>
      )}
      {slot !== undefined && (
        <TipDrop anchor={tipAnchor} placement="right-center" contentKey={hoveredId!} follows testId="journal-rule-tip">
          <Tip result={results[hovered]!} actual={tradePnl(results[hovered]!.trade, afterCost)} total={slot.actualTotal} withRules={withRules} />
        </TipDrop>
      )}
    </div>
  );
}
