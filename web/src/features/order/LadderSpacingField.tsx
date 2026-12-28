import { DENSITY_SCALE, densitySpec, type Density } from "../../persist/density";
import { LADDER_DENSITY_LABEL, type LadderSpacing } from "../../layout/windows/orderSettings";
import { DropChoice, DropRow } from "../overlay/SettingsDrop";
import type { SegmentedOption } from "../ui/Segmented";

interface Props {
  readonly value: LadderSpacing;
  readonly onPeek?: (value: LadderSpacing | null) => void;
  readonly onChange: (value: LadderSpacing) => void;
}

export const ladderMetrics = (density: Density): string => {
  const spec = densitySpec(density);
  return `${spec.ladderRowPx}px 줄 · 글자 ${spec.rowFontPx}px`;
};

const SPACING_OPTIONS: readonly SegmentedOption<LadderSpacing>[] = [
  { value: "auto", label: "자동", title: "목록 밀도 따름" },
  ...DENSITY_SCALE.map(({ value, step, label }) => ({
    value,
    label: String(step),
    ariaLabel: `${step} ${label}`,
    title: `${label} · ${ladderMetrics(value)}`,
  })),
];

export function LadderSpacingField({ value, onPeek, onChange }: Props) {
  return (
    <DropRow label="간격">
      <DropChoice<LadderSpacing> label={LADDER_DENSITY_LABEL} options={SPACING_OPTIONS} value={value} onPeek={onPeek} onChange={onChange} />
    </DropRow>
  );
}
