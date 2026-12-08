import { specName } from "../../chart/indicators/kinds";
import {
  addIndicator as addIndicatorToSettings,
  applyPeriodSettings,
  type ChartSettings,
  SAVED_CHART_BASE_SETTINGS,
  extractPeriodSettings,
  type IndicatorConfig,
  mergeIndicatorIntoPanel as mergeIndicatorInSettings,
  type PeriodChartSettings,
  type PeriodProfile,
  periodProfileOf,
  placementOfConfig,
  setIndicatorAxis as setIndicatorAxisInSettings,
  updateIndicator as updateIndicatorInSettings,
} from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { forgetRemembered, rememberRemoved } from "../indicator-command/memory";

function restoreIndicatorConfigs(periodSettings: PeriodChartSettings, configs: readonly IndicatorConfig[]): PeriodChartSettings {
  let settings: ChartSettings = applyPeriodSettings(SAVED_CHART_BASE_SETTINGS, periodSettings);
  const restoredPanels = new Map<string, string>();
  for (const config of configs) {
    const added = addIndicatorToSettings(settings, config.spec, config.style, undefined, placementOfConfig(config));
    settings = added.settings;
    if (!config.visible) settings = updateIndicatorInSettings(settings, added.id, { visible: false });
    if (config.axis && config.axis !== "auto") settings = setIndicatorAxisInSettings(settings, added.id, config.axis);
    const created = settings.indicators.find((item) => item.id === added.id);
    if (!created || config.panel === "price") continue;
    const sharedPanel = restoredPanels.get(config.panel);
    if (sharedPanel) {
      settings = mergeIndicatorInSettings(settings, created.id, sharedPanel);
      if (config.axis && config.axis !== "auto") settings = setIndicatorAxisInSettings(settings, created.id, config.axis);
    } else {
      restoredPanels.set(config.panel, created.panel);
    }
  }
  return extractPeriodSettings(settings);
}

export function restoreIndicator(cellId: WindowId, config: IndicatorConfig): IndicatorConfig | null {
  const layout = useLayoutStore.getState();
  const createdId = layout.addIndicator(cellId, config.spec, config.style, placementOfConfig(config));
  if (!createdId) return null;
  if (!config.visible) useLayoutStore.getState().updateIndicator(cellId, createdId, { visible: false });
  if (config.axis && config.axis !== "auto") useLayoutStore.getState().setIndicatorAxis(cellId, createdId, config.axis);
  return chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === cellId)?.chartSettings.indicators.find((item) => item.id === createdId) ?? null;
}

export function restoreIndicators(cellId: WindowId, configs: readonly IndicatorConfig[]): void {
  const restoredPanels = new Map<string, string>();
  for (const config of configs) {
    const restored = restoreIndicator(cellId, config);
    if (!restored || config.panel === "price") continue;
    const sharedPanel = restoredPanels.get(config.panel);
    if (sharedPanel) {
      useLayoutStore.getState().mergeIndicatorIntoPanel(cellId, restored.id, sharedPanel);
      if (config.axis && config.axis !== "auto") useLayoutStore.getState().setIndicatorAxis(cellId, restored.id, config.axis);
    } else {
      restoredPanels.set(config.panel, restored.panel);
    }
  }
}

function restoreIndicatorsInProfile(cellId: WindowId, profile: PeriodProfile, configs: readonly IndicatorConfig[]): void {
  const cell = chartWindows(useLayoutStore.getState().layout).find((item) => item.id === cellId);
  if (!cell) return;
  if (periodProfileOf(cell.period) === profile) {
    restoreIndicators(cellId, configs);
    return;
  }
  useLayoutStore.getState().patchPeriodSettings(cellId, profile, (current) => restoreIndicatorConfigs(current, configs));
}

function activeProfileOf(cellId: WindowId): PeriodProfile | null {
  const cell = chartWindows(useLayoutStore.getState().layout).find((item) => item.id === cellId);
  return cell ? periodProfileOf(cell.period) : null;
}

export function removeIndicatorWithUndo(cellId: WindowId, config: IndicatorConfig): void {
  const state = useLayoutStore.getState();
  const profile = activeProfileOf(cellId);
  if (!profile) return;
  const { id: layoutId } = state.layout;
  const { session } = state;
  const snapshot = structuredClone(config);
  rememberRemoved(cellId, profile, [snapshot]);
  state.removeIndicator(cellId, snapshot.id);
  let used = false;
  const available = (): boolean => {
    if (used) return false;
    const current = useLayoutStore.getState();
    return current.layout.id === layoutId && current.session === session && chartWindows(current.layout).some((cell) => cell.id === cellId);
  };
  useSelectionStore.getState().showToast(`${specName(snapshot.spec)} 지표를 지웠습니다`, {
    available,
    run: () => {
      if (!available()) return;
      used = true;
      forgetRemembered(cellId, profile, snapshot.spec.kind);
      restoreIndicatorsInProfile(cellId, profile, [snapshot]);
    },
    subscribe: (listener) => useLayoutStore.subscribe(listener),
  });
}

export function removeIndicatorsWithUndo(cellId: WindowId, configs: readonly IndicatorConfig[], toastText: string): void {
  if (configs.length === 0) return;
  if (configs.length === 1) {
    removeIndicatorWithUndo(cellId, configs[0]!);
    return;
  }
  const state = useLayoutStore.getState();
  const profile = activeProfileOf(cellId);
  if (!profile) return;
  const { id: layoutId } = state.layout;
  const { session } = state;
  const snapshot = configs.map((config) => structuredClone(config));
  rememberRemoved(cellId, profile, snapshot);
  for (const config of snapshot) state.removeIndicator(cellId, config.id);
  let used = false;
  const available = (): boolean => {
    if (used) return false;
    const current = useLayoutStore.getState();
    return current.layout.id === layoutId && current.session === session && chartWindows(current.layout).some((cell) => cell.id === cellId);
  };
  useSelectionStore.getState().showToast(toastText, {
    available,
    run: () => {
      if (!available()) return;
      used = true;
      for (const config of snapshot) forgetRemembered(cellId, profile, config.spec.kind);
      restoreIndicatorsInProfile(cellId, profile, snapshot);
    },
    subscribe: (listener) => useLayoutStore.subscribe(listener),
  });
}
