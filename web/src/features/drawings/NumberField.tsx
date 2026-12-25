import { useEffect, useRef, useState } from "react";
import { attachValueScrub } from "../../chart/indicators/valueScrub";
import { INPUT } from "./fieldClass";

const SCRUB_PX_PER_STEP = 6;
const DECIMALS = 6;

interface NumberFieldProps {
  readonly label: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly emptyValue?: number;
  readonly unit?: string;
  readonly placeholder?: string;
  readonly className?: string;
  readonly onChange: (value: number) => void;
}

export function NumberField({ label, value, min, max, step = 1, emptyValue, unit, placeholder, className = "", onChange }: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const root = useRef<HTMLLabelElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef({ value, min, max, step, onChange });
  latest.current = { value, min, max, step, onChange };
  useEffect(() => {
    const element = root.current;
    const field = input.current;
    if (!element || !field) return;
    let typingBeforePress = false;
    const rememberTyping = () => { typingBeforePress = document.activeElement === field; };
    const keepCaretKeys = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") event.stopPropagation();
    };
    const moved = (from: number, steps: number) => {
      const { min: lowest = -Infinity, max: highest = Infinity, step: unitStep } = latest.current;
      return Math.min(highest, Math.max(lowest, Number((from + steps * unitStep).toFixed(DECIMALS))));
    };
    element.addEventListener("pointerdown", rememberTyping, true);
    field.addEventListener("keydown", keepCaretKeys);
    const detachScrub = attachValueScrub(element, {
      drag: () => {
        if (typingBeforePress) return null;
        field.blur();
        const from = latest.current.value;
        let next = from;
        return {
          move: (dx) => {
            next = moved(from, Math.round(dx / SCRUB_PX_PER_STEP));
            setDraft(String(next));
          },
          commit: () => {
            setDraft(null);
            if (next !== from) latest.current.onChange(next);
          },
          cancel: () => setDraft(null),
        };
      },
      step: () => {},
    });
    return () => {
      detachScrub();
      element.removeEventListener("pointerdown", rememberTyping, true);
      field.removeEventListener("keydown", keepCaretKeys);
    };
  }, []);
  return (
    <label ref={root} className={className ? `draw-number ${className}` : "draw-number"}>
      <input
        ref={input}
        aria-label={label}
        className={`${INPUT} draw-mono`}
        type="number"
        min={min}
        max={max}
        step="any"
        placeholder={placeholder}
        value={draft ?? (placeholder !== undefined && value === 0 ? "" : value)}
        onChange={(e) => {
          const cleared = e.target.value === "" && !e.target.validity.badInput;
          const next = cleared && emptyValue !== undefined ? emptyValue : e.target.valueAsNumber;
          setDraft(e.target.value);
          if (Number.isFinite(next) && (min === undefined || next >= min)) onChange(max === undefined ? next : Math.min(max, next));
        }}
        onBlur={() => setDraft(null)}
      />
      {unit !== undefined && <span className="draw-number-unit">{unit}</span>}
    </label>
  );
}
