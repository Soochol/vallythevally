import { useId } from "react";
import type { LayoutMode } from "../../layout/modes";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useUiStore } from "../../stores/ui";
import type { SegmentedOption } from "../ui/Segmented";
import { setPlacementMode } from "../workspace/canvasCommands";
import { SettingsChoice } from "./SettingsChoice";
import "./screen-tab.css";

const PLACEMENT_LABEL = "창 배치 방식";

const PLACEMENT_MODES: readonly SegmentedOption<LayoutMode>[] = [
  { value: "dock", label: "도킹", title: "묶음이 작업 영역을 빈틈없이 나눠 씁니다" },
  { value: "canvas", label: "캔버스", title: "창을 아무 자리에 아무 크기로 겹쳐 놓습니다" },
];

export function PlacementModeSection() {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const placementMode = useUiStore((s) => s.prefs.placementMode);
  const description = useId();
  if (!desktop) return null;
  return (
    <section aria-label={PLACEMENT_LABEL} className="sys-screen-row">
      <div className="sys-screen-row-text">
        <h4>{PLACEMENT_LABEL}</h4>
        <p id={description}>도킹은 창들이 작업 영역을 빈틈없이 나눠 쓰고, 캔버스는 창을 아무 자리에 겹쳐 놓습니다</p>
      </div>
      <SettingsChoice label={PLACEMENT_LABEL} options={PLACEMENT_MODES} value={placementMode} describedBy={description} onChange={setPlacementMode} />
    </section>
  );
}
