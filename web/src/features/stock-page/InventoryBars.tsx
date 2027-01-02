import type { PointerEvent } from "react";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { formatSignedWon } from "../symbol-card/symbolCardModel";
import { barsThatFit, FIGURE_HEIGHT } from "./FigurePlot";
import { periodLabel, periodName } from "./figuresModel";
import { INVENTORY_PARTS, type InventoryQuarter, inventoryTotal, shownParts } from "./inventoryModel";

const TOP_ROOM = 28;
const FLOOR = FIGURE_HEIGHT - 28;
const PART_GAP = 2;
const WIDEST_BAR = 56;
const BAR_SHARE = 0.66;
const LABEL_HEIGHT = 18;
const LABEL_WIDTH = 50;

const heldIn = ({ parts }: InventoryQuarter): number => INVENTORY_PARTS.reduce((sum, { key }) => sum + Math.max(0, parts[key]), 0);

const spoken = (at: InventoryQuarter): string =>
  `${periodName(at)} ${formatSignedWon(inventoryTotal(at.parts))}(${shownParts([at]).map(({ key, name }) => `${name} ${formatSignedWon(at.parts[key])}`).join(", ")})`;

export function InventoryBars({ quarters, label, width }: { readonly quarters: readonly InventoryQuarter[]; readonly label: string; readonly width: number }) {
  const { tip, showTip, hideTip } = usePointerTip();
  const shown = quarters.slice(-barsThatFit(width));
  const scale = (FLOOR - TOP_ROOM) / Math.max(1, ...shown.map(heldIn));
  const room = width / Math.max(1, shown.length);
  const barWidth = Math.min(WIDEST_BAR, room * BAR_SHARE);

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const at = shown[Math.max(0, Math.min(shown.length - 1, Math.floor(x / room)))];
    if (at === undefined) return;
    showTip(event, periodName(at), () => (
      <>
        <TipTitle>{periodName(at)}</TipTitle>
        <TipRow name="재고">{formatSignedWon(inventoryTotal(at.parts))}</TipRow>
        {shownParts([at]).map(({ key, name }) => <TipRow key={key} name={name}>{formatSignedWon(at.parts[key])}</TipRow>)}
      </>
    ));
  };

  return (
    <>
      <svg className="stock-figure-plot stock-inventory-plot" role="img" aria-label={`${label} 재고, ${shown.map(spoken).join(", ")}`} width={width} height={FIGURE_HEIGHT} onPointerMove={point} onPointerDown={point} onPointerLeave={hideTip}>
        {shown.map((at, index) => {
          const middle = room * (index + 0.5);
          let top = FLOOR;
          const stack = INVENTORY_PARTS.filter(({ key }) => at.parts[key] > 0).map(({ key }) => {
            const height = at.parts[key] * scale;
            top -= height;
            return { key, top, height: Math.max(1, height - PART_GAP) };
          });
          return (
            <g key={periodName(at)}>
              {stack.map((part) => (
                <g key={part.key} data-part={part.key}>
                  <rect x={middle - barWidth / 2} y={part.top} width={barWidth} height={part.height} rx={3} />
                  {part.height >= LABEL_HEIGHT && barWidth >= LABEL_WIDTH && <text x={middle} y={part.top + part.height / 2 + 4} textAnchor="middle">{formatSignedWon(at.parts[part.key])}</text>}
                </g>
              ))}
              <text data-strong="" x={middle} y={top - 8} textAnchor="middle">{formatSignedWon(inventoryTotal(at.parts))}</text>
              <text x={middle} y={FIGURE_HEIGHT - 6} textAnchor="middle">{periodLabel(at)}</text>
            </g>
          );
        })}
        <line x1={0} x2={width} y1={FLOOR} y2={FLOOR} />
      </svg>
      {tip}
    </>
  );
}
