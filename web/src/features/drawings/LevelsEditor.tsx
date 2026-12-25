import { drawingColor } from "../../chart/drawings/DrawingLayer";
import type { Level } from "../../chart/drawings/toolSpec";
import { CheckIcon, CloseIcon } from "../../ui/icons";
import { NumberField } from "./NumberField";
import { ColorInput } from "./StyleFields";

const GOLDEN_LEVELS: ReadonlySet<number> = new Set([0, 0.382, 0.5, 0.618, 1]);
const PICTURE = { width: 56, height: 160, inset: 8 } as const;

function LevelsPicture({ levels }: { levels: readonly Level[] }) {
  const shown = levels.filter((level) => level.on).sort((a, b) => a.value - b.value);
  const lowest = shown[0]?.value ?? 0;
  const span = (shown.at(-1)?.value ?? 1) - lowest || 1;
  const yOf = (value: number) => PICTURE.height - PICTURE.inset - ((value - lowest) / span) * (PICTURE.height - 2 * PICTURE.inset);
  return (
    <svg className="draw-levels-picture" viewBox={`0 0 ${PICTURE.width} ${PICTURE.height}`} width={PICTURE.width} height={PICTURE.height} aria-hidden="true">
      {shown.map((level, i) => {
        const upper = shown[i + 1];
        return upper && <rect key={i} x="0" width={PICTURE.width} y={yOf(upper.value)} height={yOf(level.value) - yOf(upper.value)} fill={drawingColor(upper.color)} opacity="0.14" />;
      })}
      {shown.map((level, i) => <line key={i} x1="0" x2={PICTURE.width} y1={yOf(level.value)} y2={yOf(level.value)} stroke={drawingColor(level.color)} strokeWidth="1.5" />)}
    </svg>
  );
}

export function LevelsEditor({ levels, max, prices, formatPrice, onChange }: {
  levels: readonly Level[];
  max: number;
  prices?: readonly number[] | null;
  formatPrice?(price: number): string;
  onChange(levels: readonly Level[]): void;
}) {
  const setOn = (on: (level: Level) => boolean) => onChange(levels.map((level) => ({ ...level, on: on(level) })));
  return (
    <div className="draw-levels">
      <div className="draw-links">
        {levels.some((level) => level.value === 0.618) && <button type="button" className="win-text-btn" onClick={() => setOn((level) => GOLDEN_LEVELS.has(level.value))}>황금비만</button>}
        <button type="button" className="win-text-btn" onClick={() => setOn(() => true)}>모두 켜기</button>
        <button type="button" className="win-text-btn" onClick={() => setOn(() => false)}>모두 끄기</button>
      </div>
      <div className="draw-levels-body">
        <LevelsPicture levels={levels} />
        <div className="draw-levels-rows">
          {levels.map((level, i) => {
            const name = `수준 ${i + 1}`;
            const replace = (patch: Partial<Level>) => onChange(levels.map((item, j) => (i === j ? { ...item, ...patch } : item)));
            const price = prices?.[i];
            return (
              <div className="draw-level" role="group" aria-label={name} data-on={level.on || undefined} key={i}>
                <button type="button" role="switch" aria-checked={level.on} aria-label={`${name} 켜기`} className="draw-level-toggle" onClick={() => replace({ on: !level.on })}><CheckIcon size={12} /></button>
                <NumberField label={`${name} 값`} step={0.001} value={level.value} onChange={(value) => replace({ value })} />
                <span className="draw-level-price draw-mono">{price === undefined ? "" : (formatPrice?.(price) ?? price)}</span>
                <ColorInput compact label={`${name} 색`} value={level.color} onChange={(color) => replace({ color })} />
                <button type="button" className="draw-level-remove" aria-label={`${name} 지우기`} onClick={() => onChange(levels.filter((_, j) => j !== i))}><CloseIcon size={12} /></button>
              </div>
            );
          })}
        </div>
      </div>
      <button type="button" className="win-text-btn draw-level-add" disabled={levels.length >= max} onClick={() => onChange([...levels, { value: 1, color: "$draw", on: true }])}>+ 수준</button>
    </div>
  );
}
