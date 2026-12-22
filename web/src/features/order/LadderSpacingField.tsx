import { densityLabel, densitySpec, type Density } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { Segmented } from "../market-window/parts";
import { PopRow } from "../overlay/PopoverFrame";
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

export function LadderSpacingField({ value, onChange }: Props) {
  const listDensity = useDensity();
  const resolved = resolveLadderDensity(value, listDensity);

  return (
    <>
      <PopRow label={LADDER_DENSITY_LABEL}>
        <Segmented
          label={LADDER_DENSITY_LABEL}
          options={LADDER_SPACING_MODES}
          value={ladderSpacingMode(value)}
          className="od-spacing-seg"
          onChange={(mode) => onChange(mode === "auto" ? "auto" : resolved)}
        />
      </PopRow>
      {value !== "auto" && (
        <div className="pop-row-extra od-spacing-slider">
          <DensitySlider
            label={`${LADDER_DENSITY_LABEL} 단계`}
            value={value}
            valueText={`${densityLabel(value)} · ${ladderMetrics(value)}`}
            onChange={onChange}
          />
        </div>
      )}
    </>
  );
}
