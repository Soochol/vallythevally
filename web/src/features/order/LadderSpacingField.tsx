import { useId } from "react";
import { densityLabel, densitySpec } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { Segmented, type SegmentOption } from "../market-window/parts";
import { LADDER_DENSITY_LABEL, LADDER_SPACINGS, resolveLadderDensity, type LadderSpacing } from "./orderSettings";

interface Props {
  readonly value: LadderSpacing;
  readonly title?: string;
  readonly onChange: (value: LadderSpacing) => void;
}

const LADDER_SPACING_OPTIONS: readonly SegmentOption<LadderSpacing>[] = LADDER_SPACINGS.map((option) => {
  if (option.value === "auto") return { value: option.value, label: option.label, ariaLabel: option.label };
  const spec = densitySpec(option.value);
  return {
    value: option.value,
    label: option.label,
    detail: `${spec.ladderRowPx}px · ${spec.rowFontPx}`,
    ariaLabel: option.label,
  };
});

export function LadderSpacingField({ value, title, onChange }: Props) {
  const noteId = useId();
  const density = useDensity();
  const resolved = resolveLadderDensity(value, density);
  const spec = densitySpec(resolved);
  const note = value === "auto"
    ? `목록 밀도(${densityLabel(density)})를 따라 ${spec.ladderRowPx}px 줄 · 글자 ${spec.rowFontPx}px입니다`
    : `목록 밀도와 무관하게 ${spec.ladderRowPx}px 줄 · 글자 ${spec.rowFontPx}px입니다`;

  return (
    <fieldset title={title}>
      <legend>{LADDER_DENSITY_LABEL}</legend>
      <Segmented
        label={LADDER_DENSITY_LABEL}
        options={LADDER_SPACING_OPTIONS}
        value={value}
        className="od-spacing-seg"
        describedBy={noteId}
        onChange={onChange}
      />
      <p id={noteId} className="od-settings-note">{note}</p>
    </fieldset>
  );
}
