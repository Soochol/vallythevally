import type { IndicatorSpec, Validate } from "../../chart/indicators/kinds";
import { loadValidator } from "../../chart/indicators/validate";
import { furthestAllowed, scrubbedNumber, scrubField, specNumber, steppedNumber, withSpecNumber, type ScrubField, type StepDirection } from "../../chart/indicators/scrubValue";
import type { ValueScrubDrag, ValueScrubTarget } from "../../chart/indicators/valueScrub";
import { asOneSettingsStep, undoChartSettings } from "../../chart/settingsHistory";
import { placementOfConfig, sameJsonValue, type IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { DESKTOP_QUERY } from "../../lib/media";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useIndicatorPreview, type Preview } from "./preview";

let validator: Validate | null = null;

function withValidator(use: (validate: Validate) => void): void {
  if (validator) return use(validator);
  loadValidator().then(
    (validate) => {
      validator = validate;
      use(validate);
    },
    (error: unknown) => console.error("지표 검사기를 불러오지 못했습니다", error),
  );
}

interface ScrubStart {
  readonly config: IndicatorConfig;
  readonly field: ScrubField;
  readonly value: number;
}

function cellOf(cellId: WindowId) {
  return chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === cellId);
}

function startOf(cellId: WindowId, indicatorId: string, key: string): ScrubStart | null {
  if (!matchMedia(DESKTOP_QUERY).matches) return null;
  const config = cellOf(cellId)?.chartSettings.indicators.find((candidate) => candidate.id === indicatorId);
  if (!config) return null;
  const field = scrubField(config.spec, key);
  const value = specNumber(config.spec, key);
  return field && value !== null ? { config, field, value } : null;
}

function drag(cellId: WindowId, indicatorId: string, key: string): ValueScrubDrag | null {
  const start = startOf(cellId, indicatorId, key);
  if (!start) return null;
  const { config, field, value } = start;
  const layoutId = useLayoutStore.getState().layout.id;
  const session = useLayoutStore.getState().session;
  const period = cellOf(cellId)!.period;
  let spec: IndicatorSpec = config.spec;
  let wanted = value;
  let preview: Preview | null = null;
  let ended = false;
  const stops: (() => void)[] = [];

  const end = () => {
    ended = true;
    for (const stop of stops) stop();
    const current = useIndicatorPreview.getState().current;
    if (preview && current?.preview === preview) useIndicatorPreview.getState().set(cellId, null);
  };

  const publish = (validate: Validate) => {
    if (ended) return;
    const specAt = (at: number) => (at === value ? config.spec : withSpecNumber(config.spec, key, at));
    const reached = furthestAllowed(field, specNumber(spec, key) ?? value, wanted, (at) => validate(specAt(at)).ok);
    const candidate = specAt(reached);
    if (sameJsonValue(candidate, spec)) return;
    spec = candidate;
    preview = { kind: "edit", id: config.id, panelId: config.panel, spec, style: config.style, placement: placementOfConfig(config) };
    useIndicatorPreview.getState().set(cellId, preview);
  };

  stops.push(
    useLayoutStore.subscribe((state) => {
      const cell = chartWindows(state.layout).find((candidate) => candidate.id === cellId);
      const unchanged = state.layout.id === layoutId
        && state.session === session
        && cell?.period === period
        && cell.chartSettings.indicators.includes(config);
      if (!unchanged) end();
    }),
    useIndicatorPreview.subscribe((state) => {
      if (preview && state.current?.preview !== preview) end();
    }),
  );

  return {
    move(dx) {
      wanted = scrubbedNumber(field, value, dx);
      withValidator(publish);
    },
    commit() {
      withValidator((validate) => {
        publish(validate);
        if (ended) return;
        for (const stop of stops.splice(0)) stop();
        if (spec !== config.spec) asOneSettingsStep(() => useLayoutStore.getState().updateIndicator(cellId, config.id, { spec }));
        end();
      });
    },
    cancel: end,
  };
}

function step(cellId: WindowId, indicatorId: string, key: string, direction: StepDirection): void {
  withValidator((validate) => {
    const start = startOf(cellId, indicatorId, key);
    if (!start) return;
    const next = steppedNumber(start.field, start.value, direction);
    if (next === start.value) return;
    const spec = withSpecNumber(start.config.spec, key, next);
    if (validate(spec).ok) useLayoutStore.getState().updateIndicator(cellId, indicatorId, { spec });
  });
}

export const indicatorScrub = (cellId: WindowId, indicatorId: string, key: string): ValueScrubTarget => ({
  drag: () => drag(cellId, indicatorId, key),
  step: (direction) => step(cellId, indicatorId, key, direction),
  undo: (redo) => void undoChartSettings({ kind: "chart", cellId }, redo),
});
