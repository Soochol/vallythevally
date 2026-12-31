import { useRef, useState } from "react";
import type { DayRange } from "../../../journal/realizedSales";
import { PeriodPicker } from "./PeriodPicker";

interface Props {
  readonly text: string;
  readonly picked: DayRange | null;
  readonly shown: DayRange;
  readonly first: string;
  readonly today: string;
  readonly pnlByDay: ReadonlyMap<string, number>;
  readonly hasPrevious: boolean;
  readonly hasNext: boolean;
  readonly testId: string;
  readonly onStep: (dir: -1 | 1) => void;
  readonly onPick: (range: DayRange) => void;
  readonly onYear?: (year: number | null) => void;
}

export function PeriodStep({ text, picked, shown, first, today, pnlByDay, hasPrevious, hasNext, testId, onStep, onPick, onYear }: Props) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const show = (next: boolean) => {
    setOpen(next);
    onYear?.(next ? Number(shown[1].slice(0, 4)) : null);
  };
  return (
    <>
      <div className="jrn-step">
        <button type="button" className="jrn-icon-btn" aria-label="이전 기간" disabled={!hasPrevious} onClick={() => onStep(-1)}>
          ‹
        </button>
        <button ref={anchor} type="button" className="jrn-income-pick" data-testid={testId} aria-haspopup="dialog" aria-expanded={open} onClick={() => show(!open)}>
          {text}
        </button>
        <button type="button" className="jrn-icon-btn" aria-label="다음 기간" disabled={!hasNext} onClick={() => onStep(1)}>
          ›
        </button>
      </div>
      {open && (
        <PeriodPicker
          anchor={anchor}
          picked={picked}
          shown={shown}
          first={first}
          today={today}
          pnlByDay={pnlByDay}
          onYear={(year) => onYear?.(year)}
          onPick={(range) => {
            show(false);
            onPick(range);
          }}
          onClose={() => show(false)}
        />
      )}
    </>
  );
}
