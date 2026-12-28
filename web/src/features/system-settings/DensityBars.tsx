import { type PointerEvent, useState } from "react";
import { DENSITY_SCALE, densityFromStep, densityLabel, densityStep, MAX_DENSITY_STEP, MIN_DENSITY_STEP, type Density } from "../../persist/density";

interface Props {
  readonly label: string;
  readonly value: Density;
  readonly valueText: string;
  readonly marked: Density;
  readonly onPeek: (density: Density) => void;
  readonly onPeekEnd: () => void;
  readonly onChange: (density: Density) => void;
}

const STEP_COUNT = MAX_DENSITY_STEP - MIN_DENSITY_STEP + 1;

function stepUnderPointer(event: PointerEvent<HTMLInputElement>): number {
  const { left, width } = event.currentTarget.getBoundingClientRect();
  const at = Math.floor(((event.clientX - left) / width) * STEP_COUNT);
  return MIN_DENSITY_STEP + Math.min(STEP_COUNT - 1, Math.max(0, at));
}

export function DensityBars({ label, value, valueText, marked, onPeek, onPeekEnd, onChange }: Props) {
  const [pointed, setPointed] = useState<number | null>(null);
  const step = densityStep(value);
  return (
    <div>
      <div className="sys-den">
        <input
          type="range"
          className="sys-den-input"
          aria-label={label}
          min={MIN_DENSITY_STEP}
          max={MAX_DENSITY_STEP}
          step={1}
          value={step}
          aria-valuetext={valueText}
          onPointerMove={(event) => {
            if (event.pointerType === "touch") return;
            const next = stepUnderPointer(event);
            setPointed(next);
            onPeek(densityFromStep(next));
          }}
          onPointerLeave={() => {
            setPointed(null);
            onPeekEnd();
          }}
          onChange={(event) => onChange(densityFromStep(Number(event.target.value)))}
        />
        <div className="sys-den-bars" data-testid="density-ticks" aria-hidden="true">
          {DENSITY_SCALE.map((item) => (
            <span key={item.value} className="sys-den-bar" data-default={item.value === marked ? "" : undefined} data-passed={item.step < step ? "" : undefined} data-current={item.step === step ? "" : undefined} data-pointed={item.step === pointed ? "" : undefined}>
              <i style={{ height: item.listRowPx }} />
            </span>
          ))}
        </div>
      </div>
      <div className="sys-den-ends" aria-hidden="true">
        <span>{densityLabel(densityFromStep(MIN_DENSITY_STEP))}</span>
        <span>{densityLabel(densityFromStep(MAX_DENSITY_STEP))}</span>
      </div>
    </div>
  );
}
