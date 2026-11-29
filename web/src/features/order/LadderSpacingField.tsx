import { useId } from "react";
import { densityLabel } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { Segmented } from "../market-window/parts";
import { LADDER_DENSITY_LABEL, LADDER_SPACINGS, ladderRowHeightPx, resolveLadderDensity, type LadderSpacing } from "./orderSettings";

interface Props {
  readonly value: LadderSpacing;
  readonly title?: string;
  readonly onChange: (value: LadderSpacing) => void;
}

export function LadderSpacingField({ value, title, onChange }: Props) {
  const noteId = useId();
  const density = useDensity();
  const resolved = resolveLadderDensity(value, density);
  const px = ladderRowHeightPx(resolved);
  const note = value === "auto"
    ? `목록 밀도(${densityLabel(density)})를 따라 ${px}px 줄입니다`
    : `목록 밀도와 무관하게 ${px}px 줄입니다`;

  return (
    <fieldset title={title}>
      <legend>{LADDER_DENSITY_LABEL}</legend>
      <Segmented
        label={LADDER_DENSITY_LABEL}
        options={LADDER_SPACINGS}
        value={value}
        className="od-spacing-seg"
        describedBy={noteId}
        onChange={onChange}
      />
      <p id={noteId} className="od-settings-note">{note}</p>
    </fieldset>
  );
}
