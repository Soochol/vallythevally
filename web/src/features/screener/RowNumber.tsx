import { type KeyboardEvent, useRef, useState } from "react";
import { formatNumberDisplay } from "./NumberToken";

const NUMBER = /^[+\-−]?\d+(?:\.\d+)?$/;
const typed = (text: string) => text.replaceAll(",", "").trim();

interface Props {
  readonly field: string;
  readonly label: string;
  readonly value: string;
  readonly unit: string;
  readonly presets: readonly string[];
  readonly error?: string;
  readonly disabled: boolean;
  onChange(value: string): void;
}

function steppedPreset(presets: readonly string[], value: string, by: -1 | 1): string | null {
  const now = Number(value);
  const sorted = [...presets].sort((a, b) => Number(a) - Number(b));
  const next = by === 1 ? sorted.find((preset) => Number(preset) > now) : sorted.findLast((preset) => Number(preset) < now);
  return next ?? null;
}

function moveToNumber(input: HTMLInputElement, by: -1 | 1): boolean {
  const inputs = [...(input.closest("[data-cond-rows]")?.querySelectorAll<HTMLInputElement>("input[data-row-number]:not(:disabled)") ?? [])];
  const next = inputs[inputs.indexOf(input) + by];
  next?.focus();
  return next !== undefined;
}

export function RowNumber({ field, label, value, unit, presets, error, disabled, onChange }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const before = useRef(value);
  const shown = draft ?? formatNumberDisplay(value);
  const put = (text: string) => {
    setDraft(text);
    const next = typed(text);
    if (NUMBER.test(next) && next !== value) onChange(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (before.current !== value) onChange(before.current);
      event.currentTarget.blur();
    } else if (event.key === "Tab") {
      if (moveToNumber(event.currentTarget, event.shiftKey ? -1 : 1)) event.preventDefault();
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const next = steppedPreset(presets, value, event.key === "ArrowUp" ? 1 : -1);
      if (next === null) return;
      put(next);
      const input = event.currentTarget;
      requestAnimationFrame(() => input.select());
    }
  };
  return (
    <label className="cond-number" data-invalid={error === undefined ? undefined : ""}>
      <input
        data-row-number={field}
        aria-label={label}
        aria-invalid={error !== undefined}
        title={error}
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        value={shown}
        style={{ width: `${Math.max(1, shown.length)}ch` }}
        onFocus={(event) => {
          before.current = value;
          setDraft(value);
          const input = event.currentTarget;
          requestAnimationFrame(() => input.select());
        }}
        onChange={(event) => put(event.target.value)}
        onBlur={() => setDraft(null)}
        onKeyDown={onKeyDown}
      />
      {unit !== "" && <span>{unit}</span>}
    </label>
  );
}
