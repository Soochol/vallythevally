import { PERIOD_PROFILE_LABEL } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { type PeriodApplyAllResult, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { clearPeriodSettingsHistory, withoutSettingsHistory } from "../indicator-command/settingsHistory";

export function applyPeriodSettingsToAllWithUndo(cellId: WindowId): PeriodApplyAllResult | null {
  const result = withoutSettingsHistory(() => useLayoutStore.getState().applyPeriodSettingsToAll(cellId));
  if (!result) return null;
  const { profile, appliedCount, snapshot } = result;
  clearPeriodSettingsHistory(profile);
  let used = false;
  const available = (): boolean => {
    if (used) return false;
    const state = useLayoutStore.getState();
    return state.layout.id === snapshot.layoutId && state.session === snapshot.session;
  };
  useSelectionStore.getState().showToast(`${PERIOD_PROFILE_LABEL[profile]} 차트 ${appliedCount}개에 적용했습니다`, {
    tone: "success",
    undo: {
      available,
      run: () => {
        if (!available()) return;
        used = true;
        clearPeriodSettingsHistory(profile);
        withoutSettingsHistory(() => useLayoutStore.getState().restorePeriodSettingsBatch(snapshot));
      },
      subscribe: (listener) => useLayoutStore.subscribe(listener),
    },
  });
  return result;
}
