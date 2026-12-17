import type { CSSProperties } from "react";
import { DENSITY_SCALE, densityFromStep, densityLabel, densityStep, MAX_DENSITY_STEP, MIN_DENSITY_STEP, type Density } from "../../persist/density";

type DensitySliderStyle = CSSProperties & {
  readonly "--density-fill": string;
};

interface Props {
  readonly label: string;
  readonly value: Density;
  readonly valueText: string;
  readonly marked?: Density;
  readonly ticksTestId?: string;
  readonly onChange: (density: Density) => void;
}

export function DensitySlider({ label, value, valueText, marked, ticksTestId, onChange }: Props) {
  const step = densityStep(value);
  const fillPercent = ((step - MIN_DENSITY_STEP) / (MAX_DENSITY_STEP - MIN_DENSITY_STEP)) * 100;
  const sliderStyle: DensitySliderStyle = { "--density-fill": `${fillPercent}%` };

  return (
    <div className="ui-density">
      <div className="ui-density-slider" style={sliderStyle}>
        <div className="ui-density-track" aria-hidden="true">
          <div className="ui-density-fill" />
        </div>
        <div className="ui-density-ticks" data-testid={ticksTestId} aria-hidden="true">
          {DENSITY_SCALE.map((item) => (
            <span
              key={item.value}
              className="ui-density-tick"
              data-step={item.step}
              data-default={item.value === marked ? "" : undefined}
              data-passed={item.step <= step ? "" : undefined}
              data-current={item.step === step ? "" : undefined}
            />
          ))}
        </div>
        <input
          type="range"
          className="ui-density-input"
          aria-label={label}
          min={MIN_DENSITY_STEP}
          max={MAX_DENSITY_STEP}
          step={1}
          value={step}
          aria-valuetext={valueText}
          onChange={(event) => onChange(densityFromStep(Number(event.target.value)))}
        />
      </div>
      <div className="ui-density-ends" aria-hidden="true">
        <span>{densityLabel(densityFromStep(MIN_DENSITY_STEP))}</span>
        <span>{densityLabel(densityFromStep(MAX_DENSITY_STEP))}</span>
      </div>
    </div>
  );
}
