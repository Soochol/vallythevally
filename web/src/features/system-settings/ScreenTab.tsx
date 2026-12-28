import type { ReactNode } from "react";
import { DensitySection } from "./DensitySection";
import { HelpTipsSection } from "./HelpTipsSection";
import { LadderSpacingSection } from "./LadderSpacingSection";
import { PlacementModeSection } from "./PlacementModeSection";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { SettingsGroup, SettingsGroupTail } from "./SettingsGroup";
import { ThemeSection } from "./ThemeSection";
import { ZoomHintSection } from "./ZoomHintSection";
import "./screen-tab.css";

interface Props {
  readonly rowsBefore?: ReactNode;
}

export function ScreenTab({ rowsBefore }: Props) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const lookTitle = desktop ? (rowsBefore ? "색, 창, 주문" : "색과 창") : rowsBefore ? "색과 주문" : "색";
  return (
    <div className="sys-groups sys-screen">
      <SettingsGroup title="목록">
        <DensitySection />
        <LadderSpacingSection />
      </SettingsGroup>
      <SettingsGroup title={lookTitle}>
        <ThemeSection />
        {rowsBefore}
        <PlacementModeSection />
        <ZoomHintSection />
      </SettingsGroup>
      <HelpTipsSection />
      <SettingsGroupTail>
        <p className="sys-screen-note">밀도와 색상 모드는 이 브라우저에, 호가 간격은 계정에 저장합니다</p>
      </SettingsGroupTail>
    </div>
  );
}
