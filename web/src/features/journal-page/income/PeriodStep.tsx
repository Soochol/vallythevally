import { useRef, useState } from "react";
import type { DayRange } from "../../../journal/realizedSales";
import { PeriodPicker } from "./PeriodPicker";

interface Props {
  readonly text: string;
  readonly picked: DayRange | null;
  readonly shown: DayRange;
  readonly first: string;
  readonly today: string;
  readonly hasPrevious: boolean;
  readonly hasNext: boolean;
  readonly testId: string;
  readonly onStep: (dir: -1 | 1) => void;
  readonly onPick: (range: DayRange) => void;
}

export function PeriodStep({ text, picked, shown, first, today, hasPrevious, hasNext, testId, onStep, onPick }: Props) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="jrn-step">
        <button type="button" className="jrn-icon-btn" aria-label="이전 기간" disabled={!hasPrevious} onClick={() => onStep(-1)}>
          ‹
        </button>
        <button ref={anchor} type="button" className="jrn-income-pick" data-testid={testId} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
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
          onPick={(range) => {
            setOpen(false);
            onPick(range);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
