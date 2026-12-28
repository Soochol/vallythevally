import { densityLabel } from "../../persist/density";
import { LADDER_DENSITY_LABEL, resolveLadderDensity } from "../../layout/windows/orderSettings";
import { useDensity, useOrderSettings } from "../../stores/ui";
import { ladderMetrics } from "../order/LadderSpacingField";
import { DensitySlider } from "../ui/DensitySlider";
import type { SegmentedOption } from "../ui/Segmented";
import { setLadderSpacing } from "../workspace/canvasCommands";
import { SettingsChoice } from "./SettingsChoice";
import "./screen-tab.css";

type SpacingBasis = "follow" | "fixed";

const SPACING_BASES: readonly SegmentedOption<SpacingBasis>[] = [
  { value: "follow", label: "밀도 따름", title: "목록 밀도를 바꾸면 함께 바뀝니다" },
  { value: "fixed", label: "따로 정하기" },
];

export function LadderSpacingSection() {
  const listDensity = useDensity();
  const spacing = useOrderSettings().ladderDensity;

  return (
    <section aria-label={LADDER_DENSITY_LABEL} className="sys-screen-control" data-testid="density-ladder" title="10호가·호가주문창에 적용">
      <div className="sys-screen-title-row">
        <h4>{LADDER_DENSITY_LABEL}</h4>
        {spacing !== "auto" && <span>{densityLabel(spacing)}</span>}
        <SettingsChoice
          label={`${LADDER_DENSITY_LABEL} 기준`}
          options={SPACING_BASES}
          value={spacing === "auto" ? "follow" : "fixed"}
          onChange={(basis) => setLadderSpacing(basis === "follow" ? "auto" : resolveLadderDensity(spacing, listDensity))}
        />
      </div>
      {spacing !== "auto" && (
        <DensitySlider label={`${LADDER_DENSITY_LABEL} 단계`} value={spacing} valueText={`${densityLabel(spacing)} · ${ladderMetrics(spacing)}`} onChange={setLadderSpacing} />
      )}
    </section>
  );
}
