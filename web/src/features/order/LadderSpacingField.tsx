import { densityLabel, densitySpec, type Density } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { Segmented } from "../market-window/parts";
import { DensitySlider } from "../ui/DensitySlider";
import { LADDER_DENSITY_LABEL, LADDER_SPACING_MODES, ladderSpacingMode, resolveLadderDensity, type LadderSpacing } from "../../layout/windows/orderSettings";

interface Props {
  readonly value: LadderSpacing;
  readonly onChange: (value: LadderSpacing) => void;
}

export const ladderMetrics = (density: Density): string => {
  const spec = densitySpec(density);
  return `${spec.ladderRowPx}px 줄 · 글자 ${spec.rowFontPx}px`;
};

export function LadderSpacingModes({ value, onChange }: Props) {
  const listDensity = useDensity();
  return (
    <Segmented
      label={LADDER_DENSITY_LABEL}
      options={LADDER_SPACING_MODES}
      value={ladderSpacingMode(value)}
      className="od-spacing-seg"
      onChange={(mode) => onChange(mode === "auto" ? "auto" : resolveLadderDensity(value, listDensity))}
    />
  );
}

export function LadderSpacingSteps({ value, onChange }: Props) {
  if (value === "auto") return null;
  return (
    <div className="pop-row-extra od-spacing-slider">
      <DensitySlider
        label={`${LADDER_DENSITY_LABEL} 단계`}
        value={value}
        valueText={`${densityLabel(value)} · ${ladderMetrics(value)}`}
        onChange={onChange}
      />
    </div>
  );
}
