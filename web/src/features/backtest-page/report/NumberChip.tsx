import { useRef, useState } from "react";
import { formatNumber, type Located } from "../codeText";
import { PopItem, PopoverFrame } from "../../overlay/PopoverFrame";
import { Popover } from "../../../ui/Popover";
import type { FillAt } from "./fillTimes";

export interface Dial {
  name: string;
  value: number;
  low: number;
  high: number;
  step: number;
  line: number;
  whole: boolean;
}

export interface FillOption {
  value: FillAt;
  label: string;
  next: Located | null;
}

function NumberField({ dial, disabled, onCommit }: { dial: Dial; disabled: boolean; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (typedText: string | null) => {
    const typed = Number(typedText);
    if (typedText === null || typedText.trim() === "" || !Number.isFinite(typed)) return;
    const next = Math.min(dial.high, Math.max(dial.low, dial.whole ? Math.round(typed) : typed));
    if (next !== dial.value) onCommit(next);
  };
  return (
    <input
      type="number"
      className="bt-field bt-num"
      aria-label={`${dial.name} 값`}
      min={dial.low}
      max={dial.high}
      step={dial.step}
      value={draft ?? formatNumber(dial.value)}
      disabled={disabled}
      onFocus={() => setDraft(formatNumber(dial.value))}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        commit(draft);
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        commit(draft);
        setDraft(null);
      }}
    />
  );
}

export function NumberChip({ dial, text, initial, current, onSet }: { dial: Dial; text: string; initial: number; current: boolean; onSet: (value: number, merge: boolean) => boolean }) {
  const [open, setOpen] = useState(false);
  const drag = useRef<"idle" | "pressed" | "moving">("idle");
  const release = () => {
    drag.current = "idle";
  };
  const slide = (value: number) => {
    if (onSet(value, drag.current === "moving") && drag.current === "pressed") drag.current = "moving";
  };
  const set = (value: number) => onSet(value, false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchor} type="button" className="bt-rule-number" aria-label={`${dial.name} ${formatNumber(dial.value)} 바꾸기`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
        {text}
      </button>
      {open && (
        <Popover anchor={anchor} role="dialog" aria-label={dial.name} className="bt-param-pop" onClose={() => setOpen(false)}>
          <PopoverFrame head={{ title: dial.name, aside: <span className="bt-muted bt-num">코드 {dial.line}번째 줄</span>, onClose: () => setOpen(false) }}>
            <div className="bt-param-body">
              <input type="range" aria-label={dial.name} min={dial.low} max={dial.high} step={dial.step} value={dial.value} disabled={!current} onPointerDown={() => (drag.current = "pressed")} onPointerUp={release} onPointerCancel={release} onBlur={release} onChange={(event) => slide(Number(event.target.value))} />
              <div className="bt-param-row bt-num">
                <span className="bt-muted">{formatNumber(dial.low)}</span>
                <NumberField dial={dial} disabled={!current} onCommit={set} />
                <span className="bt-muted">{formatNumber(dial.high)}</span>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" disabled={!current || dial.value === initial} onClick={() => set(initial)}>
                처음 값({formatNumber(initial)})으로 되돌리기
              </button>
            </div>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}

export function ChoiceChip({ name, text, value, options, disabled, onChoose }: { name: string; text: string; value: FillAt; options: () => FillOption[]; disabled: boolean; onChoose: (next: Located) => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchor} type="button" className="bt-rule-number" aria-label={`${name} ${text} 바꾸기`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
        {text}
      </button>
      {open && (
        <Popover anchor={anchor} role="dialog" aria-label={name} className="bt-param-pop" onClose={() => setOpen(false)}>
          <PopoverFrame head={{ title: name, onClose: () => setOpen(false) }}>
            <div role="radiogroup" aria-label={name}>
              {options().map((option) => (
                <PopItem
                  key={option.value}
                  role="radio"
                  selected={option.value === value}
                  disabled={disabled || option.next === null}
                  onClick={() => {
                    setOpen(false);
                    if (option.value !== value && option.next) onChoose(option.next);
                  }}
                >
                  {option.label}
                </PopItem>
              ))}
            </div>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
