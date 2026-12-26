import { type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { isCustom } from "../../chart/indicators/custom";
import type { IndicatorSpec } from "../../chart/indicators/kinds";
import { specNumber } from "../../chart/indicators/scrubValue";
import type { WindowId } from "../../layout/kinds";
import { Errors } from "../../ui/DialogParts";
import { useIndicatorPreview } from "./preview";
import { dragIndicatorValue, stepIndicatorValue, type IndicatorValueDrag } from "./scrub";

export interface SliderRange {
  readonly min: number;
  readonly max: number;
  readonly step: number | "any";
}

const numberIn = (spec: IndicatorSpec, key: string): number | null => (isCustom(spec) ? spec.params[key] ?? null : specNumber(spec, key));

export function NumberRow({ cellId, indicatorId, fieldKey, label, unit, value, text, errors, disabled = false, focused = false, range, toggle, presets, inputMode = "numeric", onText, onBlur }: {
  cellId: WindowId;
  indicatorId: string;
  fieldKey: string;
  label: string;
  unit?: string;
  value: number | null;
  text: string;
  errors: readonly string[];
  disabled?: boolean;
  focused?: boolean;
  range?: SliderRange;
  toggle?: ReactNode;
  presets?: ReactNode;
  inputMode?: "numeric" | "decimal";
  onText(text: string): void;
  onBlur?(): void;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<IndicatorValueDrag | null>(null);
  const release = useRef<(() => void) | null>(null);
  const [sliding, setSliding] = useState(false);
  const previewed = useIndicatorPreview((s) => {
    const current = s.current;
    return current?.cellId === cellId && current.preview.kind === "edit" && current.preview.id === indicatorId ? numberIn(current.preview.spec, fieldKey) : null;
  });

  useEffect(() => {
    if (!focused) return;
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [focused]);
  useEffect(() => () => {
    release.current?.();
    drag.current?.cancel();
  }, []);

  const startSlide = (event: ReactPointerEvent<HTMLInputElement>) => {
    if (event.button !== 0 || drag.current) return;
    const started = dragIndicatorValue(cellId, indicatorId, fieldKey);
    if (!started) return;
    drag.current = started;
    setSliding(true);
    const finish = (ended: PointerEvent) => {
      release.current?.();
      drag.current = null;
      setSliding(false);
      if (ended.type === "pointercancel") started.cancel();
      else started.commit();
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    release.current = () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      release.current = null;
    };
  };
  const step = (direction: 1 | -1) => stepIndicatorValue(cellId, indicatorId, fieldKey, direction);
  const shown = previewed ?? value;

  return (
    <div className="ind-num" data-sliding={sliding ? "" : undefined}>
      <span className="ind-num-label">
        <label htmlFor={id}>{label}</label>
        {unit && <span className="ind-form-unit">{unit}</span>}
      </span>
      {toggle ? <span className="ind-num-toggle">{toggle}</span> : range && shown !== null && (
        <input
          type="range"
          className="ind-num-range"
          aria-label={`${label} 막대`}
          min={range.min}
          max={Math.max(range.max, value ?? range.max)}
          step={range.step}
          value={shown}
          disabled={disabled}
          onPointerDown={startSlide}
          onChange={(event) => (drag.current ? drag.current.to(Number(event.target.value)) : onText(event.target.value))}
        />
      )}
      <span className="ind-num-step">
        <button type="button" aria-label={`${label} 줄이기`} disabled={disabled} onClick={() => step(-1)}>−</button>
        <input
          ref={input}
          id={id}
          data-field={fieldKey}
          type="text"
          inputMode={inputMode}
          autoComplete="off"
          className="ui-field"
          value={previewed !== null ? String(previewed) : text}
          disabled={disabled}
          aria-invalid={errors.length > 0}
          aria-describedby={errors.length > 0 ? errorId : undefined}
          onChange={(event) => onText(event.target.value)}
          onBlur={onBlur}
        />
        <button type="button" aria-label={`${label} 늘리기`} disabled={disabled} onClick={() => step(1)}>＋</button>
      </span>
      {presets && <div className="ind-num-presets">{presets}</div>}
      <Errors id={errorId} messages={errors} />
    </div>
  );
}
