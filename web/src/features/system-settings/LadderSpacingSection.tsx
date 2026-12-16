import { densityLabel } from "../../persist/density";
import { LADDER_DENSITY_LABEL, resolveLadderDensity, type LadderSpacing } from "../../layout/windows/orderSettings";
import { useDensity, useOrderSettings, useUiStore } from "../../stores/ui";
import { ladderMetrics } from "../order/LadderSpacingField";
import { DensitySlider } from "../ui/DensitySlider";
import "./screen-tab.css";

export function LadderSpacingSection() {
  const listDensity = useDensity();
  const orderSettings = useOrderSettings();
  const setOrderSettings = useUiStore((s) => s.setOrderSettings);
  const spacing = orderSettings.ladderDensity;
  const choose = (ladderDensity: LadderSpacing) => setOrderSettings({ ...orderSettings, ladderDensity });

  return (
    <section aria-label={LADDER_DENSITY_LABEL} className="sys-screen-control" data-testid="density-ladder" title="10호가·호가주문창에 적용">
      <div className="sys-screen-title-row">
        <h3>{LADDER_DENSITY_LABEL}</h3>
        <span>{spacing === "auto" ? "밀도 따름" : densityLabel(spacing)}</span>
        <button type="button" className="btn-ghost btn-sm" onClick={() => choose(spacing === "auto" ? resolveLadderDensity(spacing, listDensity) : "auto")}>
          {spacing === "auto" ? "따로 정하기" : "밀도 따르기"}
        </button>
      </div>
      {spacing === "auto" ? (
        <p className="sys-screen-note">목록 밀도를 바꾸면 함께 바뀝니다</p>
      ) : (
        <DensitySlider label={`${LADDER_DENSITY_LABEL} 단계`} value={spacing} valueText={`${densityLabel(spacing)} · ${ladderMetrics(spacing)}`} onChange={choose} />
      )}
    </section>
  );
}
