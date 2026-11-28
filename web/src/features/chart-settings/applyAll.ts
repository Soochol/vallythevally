import { PERIOD_PROFILE_LABEL, type PeriodApplyScope } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { type PeriodApplyAllResult, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { clearPeriodSettingsHistory, withoutSettingsHistory } from "../indicator-command/settingsHistory";

const APPLY_ALL_TOAST_MESSAGE: Record<PeriodApplyScope, (label: string, count: number) => string> = {
  all: (label, count) => `${label} 차트 ${count}개에 적용했습니다`,
  indicators: (label, count) => `${label} 차트 ${count}개에 지표를 적용했습니다`,
};

export function applyPeriodSettingsToAllWithUndo(cellId: WindowId, scope: PeriodApplyScope = "all"): PeriodApplyAllResult | null {
  const result = withoutSettingsHistory(() => useLayoutStore.getState().applyPeriodSettingsToAll(cellId, scope));
  if (!result) return null;
  const { profile, appliedCount, snapshot } = result;
  clearPeriodSettingsHistory(profile);
  let used = false;
  const available = (): boolean => {
    if (used) return false;
    const state = useLayoutStore.getState();
    return state.layout.id === snapshot.layoutId && state.session === snapshot.session;
  };
  useSelectionStore.getState().showToast(APPLY_ALL_TOAST_MESSAGE[scope](PERIOD_PROFILE_LABEL[profile], appliedCount), {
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
