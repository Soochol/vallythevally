import { type ReactNode, useRef, useState } from "react";
import { toolOf } from "../../chart/drawings/tools";
import type { DrawingBody, TextStyle } from "../../chart/drawings/types";
import { DRAWING_ICONS, Icon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { PopoverFrame, PopRow, PopToggle, PopToggles } from "../overlay/PopoverFrame";
import { LevelsEditor } from "./LevelsEditor";
import { NumberField } from "./NumberField";
import { besideStyleBar } from "./styleBarSpot";

type ChangeDrawings = (update: (d: DrawingBody) => DrawingBody) => void;

const TEXT_SIZES = [14, 17, 20] as const;
const LOSS_CHOICES = [100_000, 300_000, 500_000, 1_000_000] as const;
const LOSS_STEP = 10_000;
const won = (value: number) => `${Math.round(value).toLocaleString("ko-KR")}원`;

export function TextSizeButtons({ value, onChange }: { value: TextStyle; onChange(value: TextStyle): void }) {
  return (
    <>
      <div className="draw-bar-sizes" role="group" aria-label="글자 크기">
        {TEXT_SIZES.map((size) => <button key={size} type="button" className="icon-btn" aria-pressed={value.size === size} onClick={() => onChange({ ...value, size })}>{size}</button>)}
      </div>
      <button type="button" className="icon-btn draw-bar-bold" aria-label="굵게" title="굵게" aria-pressed={value.bold} onClick={() => onChange({ ...value, bold: !value.bold })}>가</button>
    </>
  );
}

function BarPopover({ label, title, className = "", trigger, children }: { label: string; title: string; className?: string; trigger: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchor} type="button" className={`icon-btn ${className}`} aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>{trigger}</button>
      {open && (
        <Popover data-chart-control anchor={anchor} solid settings {...besideStyleBar(anchor)} minTop={belowTopbar} role="dialog" aria-label={title} className="draw-quick-pop" onClose={() => setOpen(false)}>
          <PopoverFrame head={{ title }}>{children}</PopoverFrame>
        </Popover>
      )}
    </>
  );
}

export function LevelsButton({ drawing, formatPrice, change }: { drawing: DrawingBody; formatPrice(price: number): string; change: ChangeDrawings }) {
  const tool = toolOf(drawing.tool);
  if (!tool?.bar.levels) return null;
  const { levels, fibLabels, fibReverse } = tool.bar;
  const labels = fibLabels?.get(drawing.style);
  return (
    <BarPopover label="피보나치 수준 빠른 설정" title="피보나치 수준" className="draw-bar-word" trigger="수준">
      <LevelsEditor levels={levels.get(drawing.style)} max={24} prices={tool.levelPrices?.(drawing)} formatPrice={formatPrice} onChange={(next) => change((d) => ({ ...d, style: levels.set(d.style, next) }))} />
      {labels && fibLabels && (
        <PopToggles>
          <PopToggle label="가격 표시" checked={labels.price} onChange={(price) => change((d) => ({ ...d, style: fibLabels.set(d.style, { ...fibLabels.get(d.style), price }) }))} />
          <PopToggle label="비율 표시" checked={labels.ratio} onChange={(ratio) => change((d) => ({ ...d, style: fibLabels.set(d.style, { ...fibLabels.get(d.style), ratio }) }))} />
          {fibReverse && <PopToggle label="뒤집기" checked={fibReverse.get(drawing.style)} onChange={(reverse) => change((d) => ({ ...d, style: fibReverse.set(d.style, reverse) }))} />}
        </PopToggles>
      )}
    </BarPopover>
  );
}

export function RiskButton({ drawing, change }: { drawing: DrawingBody; change: ChangeDrawings }) {
  const lens = toolOf(drawing.tool)?.bar.riskBudget;
  if (!lens) return null;
  const budget = lens.get(drawing.style);
  const [entry, target, stop] = drawing.points;
  const lossPerShare = entry && stop ? Math.abs(entry.price - stop.price) : 0;
  const gainPerShare = entry && target ? Math.abs(target.price - entry.price) : 0;
  const quantity = budget > 0 && lossPerShare > 0 ? Math.floor(budget / lossPerShare) : 0;
  const setBudget = (next: number) => change((d) => ({ ...d, style: lens.set(d.style, next) }));
  return (
    <BarPopover label="수량 계산" title="수량 계산" trigger={<Icon path={DRAWING_ICONS.calculator} />}>
      <PopRow label="잃어도 되는 금액"><NumberField label="잃어도 되는 금액" className="draw-risk-input" unit="원" min={0} emptyValue={0} step={LOSS_STEP} placeholder="500000" value={budget} onChange={setBudget} /></PopRow>
      <div className="draw-links">
        {LOSS_CHOICES.map((amount) => <button key={amount} type="button" className="win-text-btn" aria-pressed={budget === amount} onClick={() => setBudget(amount)}>{amount / 10_000}만</button>)}
      </div>
      <PopRow label="수량"><strong className="draw-risk-quantity">{quantity.toLocaleString("ko-KR")}주</strong></PopRow>
      <PopRow label="들어가는 돈"><span className="draw-mono">{won(quantity * (entry?.price ?? 0))}</span></PopRow>
      <PopRow label="목표에 닿으면"><span className="draw-mono text-up">+{won(quantity * gainPerShare)}</span></PopRow>
      <PopRow label="손절하면"><span className="draw-mono text-down">−{won(quantity * lossPerShare)}</span></PopRow>
    </BarPopover>
  );
}
