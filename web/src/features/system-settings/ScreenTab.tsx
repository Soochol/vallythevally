import type { ReactNode } from "react";
import { DensitySection } from "./DensitySection";
import { LadderSpacingSection } from "./LadderSpacingSection";
import { PlacementModeSection } from "./PlacementModeSection";
import { ScreenSpecimen } from "./ScreenSpecimen";
import { ThemeSection } from "./ThemeSection";
import { ZoomHintSection } from "./ZoomHintSection";
import "./screen-tab.css";

interface Props {
  readonly rowsBefore?: ReactNode;
  readonly rowsAfter?: ReactNode;
}

export function ScreenTab({ rowsBefore, rowsAfter }: Props) {
  return (
    <div className="sys-screen">
      <ScreenSpecimen />
      <div className="sys-screen-duo">
        <DensitySection />
        <LadderSpacingSection />
      </div>
      <div className="sys-screen-duo">
        <ThemeSection />
        <div className="sys-screen-rows sys-screen-card">
          {rowsBefore}
          <PlacementModeSection />
          <ZoomHintSection />
          {rowsAfter}
        </div>
      </div>
      <p className="sys-screen-note">밀도와 색상 모드는 이 브라우저에, 호가 간격은 계정에 저장합니다</p>
    </div>
  );
}
