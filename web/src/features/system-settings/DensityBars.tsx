import { DENSITY_SCALE, densityFromStep, densityLabel, densityStep, MAX_DENSITY_STEP, MIN_DENSITY_STEP, type Density } from "../../persist/density";

interface Props {
  readonly label: string;
  readonly value: Density;
  readonly valueText: string;
  readonly marked: Density;
  readonly onChange: (density: Density) => void;
}

export function DensityBars({ label, value, valueText, marked, onChange }: Props) {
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
          onChange={(event) => onChange(densityFromStep(Number(event.target.value)))}
        />
        <div className="sys-den-bars" data-testid="density-ticks" aria-hidden="true">
          {DENSITY_SCALE.map((item) => (
            <span key={item.value} className="sys-den-bar" data-default={item.value === marked ? "" : undefined} data-passed={item.step < step ? "" : undefined} data-current={item.step === step ? "" : undefined}>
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
