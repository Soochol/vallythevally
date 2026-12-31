import { type MouseEvent, useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TipDrop } from "../../overlay/TipDrop";
import { circleRect } from "../../overlay/tipPlace";
import { formatCompactWon, formatWon, toneClass } from "../journalEngine";
import { incomeGraph, STRIP_GAP, STRIP_HEIGHT } from "./incomeGraph";
import type { IncomeUnit, UnitLabel } from "./incomeModel";

interface Props {
  readonly units: readonly IncomeUnit[];
  readonly labels: readonly UnitLabel[];
  readonly drawKey: string;
  readonly hovered: number | null;
  readonly onHover: (index: number | null) => void;
  readonly canOpen: (unit: IncomeUnit) => boolean;
  readonly onOpen: (unit: IncomeUnit) => void;
}

const colorOf = (value: number): string => (value < 0 ? "var(--down)" : "var(--up)");
const toneOf = (value: number): string | undefined => {
  const tone = toneClass(value);
  return tone === "" ? undefined : `jrn-${tone}`;
};

export function IncomeChart({ units, labels, drawKey, hovered, onHover, canOpen, onOpen }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const id = useId().replace(/[^\w-]/g, "");
  useLayoutEffect(() => {
    const node = box.current;
    if (node === null) return;
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const graph = useMemo(() => incomeGraph(units, size.width, size.height), [units, size]);
  const unit = hovered === null ? undefined : units[hovered];
  const slot = hovered === null ? undefined : graph.slots[hovered];

  const tipAnchor = useCallback(() => {
    const rect = box.current?.getBoundingClientRect();
    return rect && slot && circleRect(rect.left + slot.x + slot.width, rect.top + slot.totalY, 6);
  }, [slot]);

  const indexAt = (event: MouseEvent<HTMLDivElement>): number | null => {
    const index = Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left) / (graph.plotWidth / units.length));
    return index >= 0 && index < units.length ? index : null;
  };
  const zeroShare = `${(((graph.zeroY - graph.top + 2) / (graph.bottom - graph.top + 4)) * 100).toFixed(2)}%`;
  const gradient = { gradientUnits: "userSpaceOnUse" as const, x1: 0, x2: 0, y1: graph.top - 2, y2: graph.bottom + 2 };
  const stripGap = Math.min(3, (graph.slots[0]?.width ?? 0) * 0.25);

  return (
    <div
      ref={box}
      className="jrn-income-chart"
      data-testid="income-chart"
      data-opens={unit !== undefined && canOpen(unit) ? "" : undefined}
      onPointerMove={(event) => onHover(indexAt(event))}
      onPointerLeave={() => onHover(null)}
      onClick={(event) => {
        const pressed = units[indexAt(event) ?? -1];
        if (pressed !== undefined && canOpen(pressed)) onOpen(pressed);
      }}
    >
      {size.width > 0 && units.length > 0 && (
        <svg role="img" aria-label="쌓인 수익과 기간마다의 수익 금액. 자세한 값은 아래 표에 있습니다">
          <defs>
            <linearGradient id={`${id}-line`} {...gradient}>
              <stop offset={zeroShare} stopColor="var(--up)" />
              <stop offset={zeroShare} stopColor="var(--down)" />
            </linearGradient>
            <linearGradient id={`${id}-area`} {...gradient}>
              <stop offset="0" stopColor="var(--up)" stopOpacity={0.26} />
              <stop offset={zeroShare} stopColor="var(--up)" stopOpacity={0} />
              <stop offset={zeroShare} stopColor="var(--down)" stopOpacity={0} />
              <stop offset="1" stopColor="var(--down)" stopOpacity={0.26} />
            </linearGradient>
            <clipPath id={`${id}-clip`}>
              <rect key={drawKey} className="jrn-income-reveal" x={-4} y={-20} width={size.width + 24} height={size.height + 40} />
            </clipPath>
          </defs>
          <line className="jrn-income-zero" x1={0} x2={graph.plotWidth} y1={graph.zeroY} y2={graph.zeroY} />
          <g clipPath={`url(#${id}-clip)`}>
            <path d={graph.area} fill={`url(#${id}-area)`} />
            <path className="jrn-income-line" d={graph.line} stroke={`url(#${id}-line)`} />
            {graph.heldLine !== "" && <path className="jrn-income-line" data-held="" d={graph.heldLine} stroke={colorOf(graph.end.value)} />}
          </g>
          {graph.slots.map(({ x, width, strength, named }, index) => {
            const { key, pnl } = units[index]!;
            const barWidth = Math.max(0.6, width - stripGap);
            return (
              <g key={key}>
                <rect x={x + stripGap / 2} y={graph.bottom + STRIP_GAP} width={barWidth} height={STRIP_HEIGHT} rx={Math.min(3, barWidth / 2)} fill={colorOf(pnl)} opacity={strength} />
                {named && <text textAnchor="middle" x={x + width / 2} y={size.height - (graph.amounts ? 21 : 3)}>{labels[index]!.axis}</text>}
                {graph.amounts && <text className="jrn-income-amount" textAnchor="middle" x={x + width / 2} y={size.height - 3} fill={colorOf(pnl)}>{formatCompactWon(pnl)}</text>}
              </g>
            );
          })}
          <g key={drawKey} className="jrn-income-late">
            {graph.peaks.map(({ x, y, value, above }) => (
              <g key={String(above)}>
                <circle cx={x} cy={y} r={3} fill="var(--page-bg)" stroke={colorOf(value)} strokeWidth={2} />
                <text textAnchor={x < 40 ? "start" : "middle"} x={x < 40 ? x - 3 : x} y={y + (above ? -9 : 19)}>{formatCompactWon(value)}</text>
              </g>
            ))}
            <circle cx={graph.end.x} cy={graph.end.y} r={9} fill={colorOf(graph.end.value)} opacity={0.18} />
            <circle cx={graph.end.x} cy={graph.end.y} r={4.5} fill={colorOf(graph.end.value)} stroke="var(--page-bg)" strokeWidth={2} />
            <text className="jrn-income-end" x={graph.end.x + 14} y={graph.end.y + 4.5}>{formatCompactWon(graph.end.value)}</text>
          </g>
          {slot !== undefined && (
            <g className="jrn-income-focus">
              <rect x={-12} y={0} width={slot.x + 12} height={size.height} />
              <rect x={slot.x + slot.width} y={0} width={Math.max(0, size.width - slot.x - slot.width + 12)} height={size.height} />
              <line x1={slot.x + slot.width} x2={slot.x + slot.width} y1={graph.top} y2={graph.bottom + STRIP_GAP - 4} />
              <circle cx={slot.x + slot.width} cy={slot.totalY} r={5} fill={colorOf(slot.total)} stroke="var(--page-bg)" strokeWidth={2} />
            </g>
          )}
        </svg>
      )}
      {unit !== undefined && slot !== undefined && (
        <TipDrop anchor={tipAnchor} placement="right-center" contentKey={unit.key} follows testId="income-tip">
          <div className="jrn-income-point">
            {labels[hovered!]!.full}
            <b className={toneOf(unit.pnl)}>{`${formatWon(unit.pnl)}원`}</b>
            <span>{`쌓인 수익 ${formatWon(slot.total)}원`}</span>
          </div>
        </TipDrop>
      )}
    </div>
  );
}
