import type { ReactNode } from "react";
import { ContextMenuSection } from "./ContextMenuSection";
import { DensitySection } from "./DensitySection";
import { LadderSpacingSection } from "./LadderSpacingSection";
import { PlacementModeSection } from "./PlacementModeSection";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { ScreenSpecimen } from "./ScreenSpecimen";
import { SettingsGroup, SettingsGroupTail } from "./SettingsGroup";
import { ThemeSection } from "./ThemeSection";
import { ZoomHintSection } from "./ZoomHintSection";
import "./screen-tab.css";

interface Props {
  readonly rowsBefore?: ReactNode;
  readonly rowsAfter?: ReactNode;
}

export function ScreenTab({ rowsBefore, rowsAfter }: Props) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const windowTitle = rowsBefore ? (desktop ? "창과 주문" : "주문") : "창";
  return (
    <div className="sys-groups sys-screen">
      <ScreenSpecimen />
      <SettingsGroup title="목록">
        <DensitySection />
        <LadderSpacingSection />
      </SettingsGroup>
      <SettingsGroup title="색상 모드">
        <ThemeSection />
      </SettingsGroup>
      {(desktop || rowsBefore || rowsAfter) && (
        <SettingsGroup title={windowTitle}>
          {rowsBefore}
          <PlacementModeSection />
          <ContextMenuSection />
          <ZoomHintSection />
          {rowsAfter}
        </SettingsGroup>
      )}
      <SettingsGroupTail>
        <p className="sys-screen-note">{desktop ? "밀도, 색상 모드, 우클릭 메뉴는" : "밀도와 색상 모드는"} 이 브라우저에, 호가 간격은 계정에 저장합니다</p>
      </SettingsGroupTail>
    </div>
  );
}
