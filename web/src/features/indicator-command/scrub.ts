import { customParams, fitParam, isCustom, paramValue, type CustomSpec } from "../../chart/indicators/custom";
import type { IndicatorSpec, Validate } from "../../chart/indicators/kinds";
import { loadValidator } from "../../chart/indicators/validate";
import { furthestAllowed, scrubbedNumber, scrubField, specNumber, steppedNumber, withSpecNumber, type StepDirection } from "../../chart/indicators/scrubValue";
import type { ValueScrubDrag, ValueScrubTarget } from "../../chart/indicators/valueScrub";
import { asOneSettingsStep, undoChartSettings } from "../../chart/settingsHistory";
import { placementOfConfig, sameJsonValue, type IndicatorConfig } from "../../chart/settings";
import { useCustomIndicators } from "../../stores/customIndicators";
import type { WindowId } from "../../layout/kinds";
import { DESKTOP_QUERY } from "../../lib/media";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { holdGhost, pulseGhost, releaseGhost } from "./ghost";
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
  readonly value: number;
  scrubbed(dx: number): number;
  fitted(at: number): number;
  stepped(direction: StepDirection): number;
  specAt(at: number): IndicatorSpec;
  numberIn(spec: IndicatorSpec): number;
  allowed(validate: Validate, spec: IndicatorSpec): boolean;
  reached(validate: Validate, from: number, wanted: number): number;
}

function cellOf(cellId: WindowId) {
  return chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === cellId);
}

const PX_PER_STEP = 6;
const SWEEP_STEPS = 200;

function customStart(config: IndicatorConfig, spec: CustomSpec, key: string): ScrubStart | null {
  const definition = useCustomIndicators.getState().entries.find((entry) => entry.id === spec.indicatorId)?.definition;
  const param = definition ? customParams({ ...spec, definition }).find((candidate) => candidate.key === key) : undefined;
  if (!param) return null;
  const { low, high, step } = param.spec;
  const size = step ?? ([param.spec.value, low, high].every(Number.isInteger) ? 1 : 0.1);
  const pace = Math.max(1, (high - low) / size / SWEEP_STEPS);
  const moved = (steps: number) => (steps === 0 ? param.value : fitParam(param.spec, Number((param.value + steps * size).toFixed(6))));
  const specAt = (at: number): IndicatorSpec => ({ ...spec, params: { ...spec.params, [key]: at } });
  return {
    config,
    value: param.value,
    scrubbed: (dx) => moved(Math.round((dx / PX_PER_STEP) * pace)),
    fitted: (at) => fitParam(param.spec, at),
    stepped: moved,
    specAt,
    numberIn: (candidate) => paramValue(param.spec, (candidate as CustomSpec).params),
    allowed: () => true,
    reached: (_validate, _from, wanted) => wanted,
  };
}

function startOf(cellId: WindowId, indicatorId: string, key: string): ScrubStart | null {
  if (!matchMedia(DESKTOP_QUERY).matches) return null;
  const config = cellOf(cellId)?.chartSettings.indicators.find((candidate) => candidate.id === indicatorId);
  if (!config) return null;
  if (isCustom(config.spec)) return customStart(config, config.spec, key);
  const field = scrubField(config.spec, key);
  const value = specNumber(config.spec, key);
  if (!field || value === null) return null;
  const specAt = (at: number) => (at === value ? config.spec : withSpecNumber(config.spec, key, at));
  return {
    config,
    value,
    scrubbed: (dx) => scrubbedNumber(field, value, dx),
    fitted: (at) => at,
    stepped: (direction) => steppedNumber(field, value, direction),
    specAt,
    numberIn: (spec) => specNumber(spec, key) ?? value,
    allowed: (validate, spec) => validate(spec).ok,
    reached: (validate, from, wanted) => furthestAllowed(field, from, wanted, (at) => validate(specAt(at)).ok),
  };
}

export interface IndicatorValueDrag extends ValueScrubDrag {
  to(value: number): void;
}

export function dragIndicatorValue(cellId: WindowId, indicatorId: string, key: string): IndicatorValueDrag | null {
  const start = startOf(cellId, indicatorId, key);
  if (!start) return null;
  const { config, value } = start;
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
    releaseGhost();
  };

  const publish = (validate: Validate) => {
    if (ended) return;
    const reached = start.reached(validate, start.numberIn(spec), wanted);
    const candidate = reached === value ? config.spec : start.specAt(reached);
    if (sameJsonValue(candidate, spec)) return;
    spec = candidate;
    holdGhost(cellId, config);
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
      wanted = start.scrubbed(dx);
      withValidator(publish);
    },
    to(at) {
      wanted = start.fitted(at);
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

export function stepIndicatorValue(cellId: WindowId, indicatorId: string, key: string, direction: StepDirection): void {
  withValidator((validate) => {
    const start = startOf(cellId, indicatorId, key);
    if (!start) return;
    const next = start.stepped(direction);
    if (next === start.value) return;
    const spec = start.specAt(next);
    if (!start.allowed(validate, spec)) return;
    pulseGhost(cellId, start.config);
    useLayoutStore.getState().updateIndicator(cellId, indicatorId, { spec });
  });
}

export const indicatorScrub = (cellId: WindowId, indicatorId: string, key: string): ValueScrubTarget => ({
  drag: () => dragIndicatorValue(cellId, indicatorId, key),
  step: (direction) => stepIndicatorValue(cellId, indicatorId, key, direction),
  undo: (redo) => void undoChartSettings({ kind: "chart", cellId }, redo),
});