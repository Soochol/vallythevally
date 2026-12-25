import { useState } from "react";
import { steppedNumber, type ScrubField, type StepDirection } from "../../chart/indicators/scrubValue";

export interface NumberStepperProps {
  readonly name: string;
  readonly field: ScrubField;
  readonly value: number;
  readonly disabled: boolean;
  onChange(value: number): void;
}

export function NumberStepper({ name, field, value, disabled, onChange }: NumberStepperProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const step = (direction: StepDirection) => {
    setDraft(null);
    onChange(steppedNumber(field, value, direction));
  };
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const typed = Number(draft);
    const valid = draft.trim() !== "" && Number.isFinite(typed) && typed > 0 && (field.type === "float" || Number.isInteger(typed));
    if (valid && typed !== value) onChange(typed);
  };
  return (
    <span className="ci-step">
      <button type="button" aria-label={`${name} 줄이기`} disabled={disabled} onClick={() => step(-1)}>−</button>
      <input
        aria-label={name}
        inputMode="decimal"
        value={draft ?? String(value)}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          else if (event.key === "Escape") setDraft(null);
          else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            step(event.key === "ArrowUp" ? 1 : -1);
          }
        }}
      />
      <button type="button" aria-label={`${name} 늘리기`} disabled={disabled} onClick={() => step(1)}>+</button>
    </span>
  );
}
