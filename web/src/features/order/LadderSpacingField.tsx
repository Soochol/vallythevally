import { useId } from "react";
import { densityLabel, densitySpec, type Density } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { Segmented } from "../market-window/parts";
import { PopRow } from "../overlay/PopoverFrame";
import { DensitySlider } from "../ui/DensitySlider";
import { LADDER_DENSITY_LABEL, LADDER_SPACING_MODES, ladderSpacingMode, resolveLadderDensity, type LadderSpacing } from "../../layout/windows/orderSettings";

interface Props {
  readonly value: LadderSpacing;
  readonly title?: string;
  readonly onChange: (value: LadderSpacing) => void;
}

export const ladderMetrics = (density: Density): string => {
  const spec = densitySpec(density);
  return `${spec.ladderRowPx}px 줄 · 글자 ${spec.rowFontPx}px`;
};

const ladderSpacingNote = (value: LadderSpacing, listDensity: Density): string =>
  value === "auto"
    ? `목록 밀도(${densityLabel(listDensity)})를 따라 ${ladderMetrics(listDensity)}입니다`
    : `${densityLabel(value)} 고정 · 목록 밀도와 무관하게 ${ladderMetrics(value)}입니다`;

export function LadderSpacingField({ value, title, onChange }: Props) {
  const noteId = useId();
  const listDensity = useDensity();
  const resolved = resolveLadderDensity(value, listDensity);
  const note = ladderSpacingNote(value, listDensity);

  return (
    <>
      <PopRow label={LADDER_DENSITY_LABEL} title={title}>
        <Segmented
          label={LADDER_DENSITY_LABEL}
          options={LADDER_SPACING_MODES}
          value={ladderSpacingMode(value)}
          className="od-spacing-seg"
          describedBy={noteId}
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
      <p id={noteId} className="od-settings-note">{note}</p>
    </>
  );
}
