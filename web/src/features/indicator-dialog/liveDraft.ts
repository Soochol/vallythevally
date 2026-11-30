import { useEffect, useRef, useState } from "react";
import { colorsFrom, shownColor, slottedPartsOf, specLines } from "../../chart/indicators/kinds";
import { type IndicatorConfig, DEFAULT_PANEL_STRETCH, placementOfConfig, sameIndicatorStyle, sameJsonValue } from "../../chart/settings";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { checkForm, draftSpecShape, draftStyle, startDraft } from "./indicatorForm";
import { useValidator } from "./IndicatorSettingsForm";
import type { WindowId } from "../../layout/kinds";

const sameConfig = (a: IndicatorConfig, b: IndicatorConfig): boolean =>
  sameJsonValue(a.spec, b.spec)
  && sameIndicatorStyle(a.spec.kind, a.style, b.style)
  && placementOfConfig(a) === placementOfConfig(b);

const findIndicator = (cellId: WindowId, indicatorId: string): IndicatorConfig | undefined =>
  chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === cellId)?.chartSettings.indicators.find((i) => i.id === indicatorId);

export function useLiveIndicatorDraft(cellId: WindowId, initial: IndicatorConfig) {
  const live = useLayoutStore(
    (s) => chartWindows(s.layout).find((cell) => cell.id === cellId)?.chartSettings.indicators.find((i) => i.id === initial.id),
  );
  const [draft, setDraft] = useState(() => startDraft(initial, initial.spec.kind));
  const lastSyncedRef = useRef<IndicatorConfig>(live ?? initial);
  const validator = useValidator();
  const check = checkForm(draft.form, typeof validator === "function" ? validator : null);
  const color = shownColor(check.spec ?? draftSpecShape(draft.form), draft.colors);
  const [opened] = useState(() => {
    const panels = chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === cellId)?.chartSettings.panels ?? [];
    const at = panels.findIndex((p) => p.id === initial.panel);
    return { panel: panels[at] ?? { id: crypto.randomUUID(), stretch: DEFAULT_PANEL_STRETCH }, at: Math.max(0, at) };
  });
  const placementChanged = useRef(false);

  useEffect(() => {
    if (!live) return;
    if (!sameConfig(live, lastSyncedRef.current)) {
      lastSyncedRef.current = live;
      setDraft(startDraft(live, live.spec.kind));
      return;
    }
    const store = useLayoutStore.getState();
    const current = findIndicator(cellId, initial.id);
    if (!current) return;
    if (placementOfConfig(current) !== draft.placement) {
      placementChanged.current = true;
      store.setIndicatorPlacement(cellId, initial.id, draft.placement, { id: opened.panel.id, stretch: DEFAULT_PANEL_STRETCH });
    }
    if (!check.ok) {
      const afterPlacement = findIndicator(cellId, initial.id);
      if (afterPlacement) lastSyncedRef.current = afterPlacement;
      return;
    }
    const latest = findIndicator(cellId, initial.id);
    if (!latest) return;
    const spec = sameJsonValue(latest.spec, check.spec) ? latest.spec : check.spec;
    const colors = specLines(spec).length === specLines(initial.spec).length || draft.colors.length >= slottedPartsOf(spec).length
      ? draft.colors
      : colorsFrom(spec, shownColor(spec, draft.colors));
    const next = draftStyle(draft, colors);
    const style = sameIndicatorStyle(spec.kind, latest.style, next) ? latest.style : next;
    if (spec !== latest.spec || style !== latest.style) store.updateIndicator(cellId, initial.id, { spec, style });
    const after = findIndicator(cellId, initial.id);
    if (after) lastSyncedRef.current = after;
  }, [live, draft, validator, cellId, initial]);

  const revert = () => {
    const store = useLayoutStore.getState();
    store.updateIndicator(cellId, initial.id, { spec: initial.spec, style: initial.style });
    if (placementChanged.current) {
      store.setIndicatorPlacement(cellId, initial.id, "price");
      store.setIndicatorPlacement(cellId, initial.id, placementOfConfig(initial), opened.panel, opened.at);
    }
    const after = findIndicator(cellId, initial.id);
    if (after) lastSyncedRef.current = after;
  };

  return { draft, setDraft, validator, check, color, revert };
}
