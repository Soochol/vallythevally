import { isCustom, keptOutOfStorage, plotStyleOf, type CustomDefinition, type CustomSpec } from "../../chart/indicators/custom";
import { customPlacement, customStyle } from "../../chart/indicators/customStyle";
import { asOneSettingsStep, withoutSettingsHistory } from "../../chart/settingsHistory";
import { periodProfileOf, placementOfConfig, removeIndicator, type ChartSettings, type IndicatorConfig, type PeriodProfile } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { discardDocument, flushDocuments, holdDocument } from "../../stores/customIndicatorLibrary";
import type { CustomCodeTarget } from "../../stores/customIndicatorPanel";
import { MAX_CUSTOM_INDICATORS, saveEntry, useCustomIndicators, type LibraryEntry } from "../../stores/customIndicators";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import type { ScriptIndicator, ScriptIndicatorAnalysis } from "../../wasm/script/script";
import { customConfigsOf } from "../indicator-dialog/customConfig";
import { newCustomIndicator } from "../indicator-dialog/newCustomIndicator";
import { usedColors } from "../indicator-dialog/indicatorForm";
import { useIndicatorPreview, type Preview } from "../indicator-command/preview";
import { builtinNotice, builtinSource } from "./builtin";
import { freshName } from "./code/names";
import { drawnLabels } from "./drawnLabels";
import { followedCode, patchedParam, patchedPlot, replaceWithCopy, restoreOriginals, shownPlace } from "./panelChart";
import { readDraft, writeDraft } from "./panelDrafts";
import { openFresh, openMine, openOriginal, transition, type Change, type LookPatch, type PanelEffect, type PanelEvent, type PanelState } from "./panelState";

const NEW_INDICATOR_NAME = "새 지표";
const NEW_INDICATOR_SOURCE = 'n = param(20, 5, 120, label="기간")\nplot(sma(close, n), "평균")';

export type SaveStatus = "saved" | "saving" | "failed";
export type Analyze = (source: string) => ScriptIndicatorAnalysis;

export interface PanelSnapshot {
  readonly panel: PanelState;
  readonly save: SaveStatus;
}

export interface PanelSession {
  readonly target: CustomCodeTarget;
  readonly notice: string | null;
  snapshot(): PanelSnapshot;
  subscribe(listener: () => void): () => void;
  line(): IndicatorConfig | null;
  edit(change: Change): void;
  previewParam(key: string, value: number): void;
  undo(): void;
  login(): void;
  end(): void;
}

export type Opened = { readonly session: PanelSession } | { readonly refused: "gone" | "full" };

const cellOf = (cellId: WindowId) => chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === cellId);

const labelsOf = (analysis: ScriptIndicatorAnalysis): string[] | null => (analysis.ok ? drawnLabels(analysis.indicator) : null);

const takenNames = () => new Set(useCustomIndicators.getState().entries.map((entry) => entry.name));

interface Prepared {
  readonly state: PanelState;
  readonly effects: readonly PanelEffect[];
  readonly originalIds: readonly string[];
  readonly copyStyle: Partial<IndicatorConfig["style"]>;
  readonly notice: string | null;
}

function prepare(target: CustomCodeTarget, analyze: Analyze): Prepared | { readonly refused: "gone" | "full" } {
  const { entries } = useCustomIndicators.getState();
  const compiled = (source: string) => ({ source, labels: labelsOf(analyze(source)) ?? [] });
  if (target.kind === "mine") {
    const entry: LibraryEntry | undefined = entries.find((held) => held.id === target.indicatorId);
    if (!entry) return { refused: "gone" };
    const state = openMine({ id: entry.id, name: entry.name, compiled: compiled(entry.source), look: entry.look }, readDraft(entry.id, entry.source));
    return { state, effects: [], originalIds: [], copyStyle: {}, notice: null };
  }
  if (entries.length >= MAX_CUSTOM_INDICATORS) return { refused: "full" };
  if (target.kind === "new") {
    const document = { id: crypto.randomUUID(), name: freshName(NEW_INDICATOR_NAME, takenNames()), compiled: compiled(NEW_INDICATOR_SOURCE), look: { place: null, plots: [] } };
    return { ...openFresh(document), originalIds: [], copyStyle: {}, notice: null };
  }
  const cell = cellOf(target.cellId);
  if (!cell) return { refused: "gone" };
  const { indicators } = cell.chartSettings;
  const clicked = indicators.find((config) => config.id === target.configId);
  if (!clicked) return { refused: "gone" };
  const sources = clicked.spec.kind === "ma" ? indicators.filter((config) => config.spec.kind === "ma") : [clicked];
  const builtin = builtinSource(sources, cell.period, clicked.id);
  if (!builtin) return { refused: "gone" };
  const copy = { id: crypto.randomUUID(), name: freshName(builtin.name, takenNames()), compiled: compiled(builtin.source), look: builtin.look };
  return { state: openOriginal(copy, target.draft ?? null), effects: [], originalIds: builtin.ids, copyStyle: builtin.style, notice: builtinNotice(builtin.base) };
}

export function openPanelSession(target: CustomCodeTarget, analyze: Analyze, onGone: () => void): Opened {
  const prepared = prepare(target, analyze);
  if ("refused" in prepared) return prepared;
  const { cellId } = target;
  const { originalIds } = prepared;
  const listeners = new Set<() => void>();
  let snapshot: PanelSnapshot = { panel: prepared.state, save: "saved" };
  let lineId: string | null = target.kind === "mine" ? target.configId : null;
  let beforeCopy: ChartSettings | null = null;
  let copyProfile: PeriodProfile | null = null;
  let freshProfile: PeriodProfile | null = null;
  let preview: Preview | null = null;
  let saves = 0;
  let listed = false;
  let ended = false;

  const publish = (next: Partial<PanelSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };

  const state = () => snapshot.panel;

  const settingsOf = (profile: PeriodProfile) => {
    const cell = cellOf(cellId);
    if (!cell) return undefined;
    return periodProfileOf(cell.period) === profile ? cell.chartSettings : cell.settingsByPeriod?.[profile];
  };

  const copyOnChart = () => copyProfile !== null && settingsOf(copyProfile)?.indicators.some((config) => config.id === lineId) === true;

  const line = (): IndicatorConfig | null => {
    const settings = cellOf(cellId)?.chartSettings;
    if (!settings || state().stage === "original") return null;
    const lines = customConfigsOf(settings, state().id);
    return lines.find((config) => config.id === lineId) ?? lines[0] ?? null;
  };

  const definitionOf = (source: string): CustomDefinition | null => {
    const analysis = analyze(source);
    return analysis.ok ? { name: state().name, source, ...analysis.indicator } : null;
  };

  const indicatorOf = (source: string): ScriptIndicator | null => {
    const analysis = analyze(source);
    return analysis.ok ? analysis.indicator : null;
  };

  const updateLine = (patch: (config: IndicatorConfig, spec: CustomSpec) => Partial<Pick<IndicatorConfig, "spec" | "style">>) => {
    const config = line();
    if (config && isCustom(config.spec)) useLayoutStore.getState().updateIndicator(cellId, config.id, patch(config, config.spec));
  };

  const addFreshLine = () => {
    const cell = cellOf(cellId);
    const definition = definitionOf(state().compiled.source);
    if (!cell || !definition) return;
    const { id, name, compiled, look } = state();
    const { spec, style, placement } = newCustomIndicator({ id, name, source: compiled.source, look, revision: 0, definition }, cell.chartSettings.indicators);
    freshProfile = periodProfileOf(cell.period);
    withoutSettingsHistory(() => {
      lineId = useLayoutStore.getState().addIndicator(cellId, spec, style, placement);
    });
  };

  const copyOntoChart = () => {
    const cell = cellOf(cellId);
    const definition = definitionOf(state().compiled.source);
    if (!cell || !definition) return;
    const settings = cell.chartSettings;
    const others = settings.indicators.filter((config) => !originalIds.includes(config.id));
    const id = crypto.randomUUID();
    const spec: CustomSpec = { kind: "custom", indicatorId: state().id, params: {}, definition: null };
    const next = replaceWithCopy(settings, originalIds, { id, spec, style: { ...customStyle(definition, state().look, usedColors(others)), ...prepared.copyStyle } });
    if (next === settings) return;
    beforeCopy = settings;
    copyProfile = periodProfileOf(cell.period);
    lineId = id;
    asOneSettingsStep(() => useLayoutStore.getState().setChartSettings(cellId, next));
  };

  const apply: { [Type in PanelEffect["type"]]: (effect: Extract<PanelEffect, { type: Type }>) => void } = {
    save({ id, name, source, look }) {
      const save = ++saves;
      publish({ save: "saving" });
      saveEntry({ id, name, source, look }).then(
        () => save === saves && publish({ save: "saved" }),
        () => save === saves && publish({ save: "failed" }),
      );
    },
    draft({ id, source }) {
      writeDraft(id, source === null ? null : { source, over: state().compiled.source });
    },
    hold({ id, name, source, look }) {
      keptOutOfStorage.add(id);
      holdDocument({ id, name, source, look }).catch((error: unknown) => console.warn("새 지표를 만들지 못했습니다", error));
    },
    discard({ id }) {
      listed = false;
      void discardDocument(id).then(() => keptOutOfStorage.delete(id));
    },
    copy: copyOntoChart,
    uncopy() {
      if (!beforeCopy || !copyProfile || lineId === null) return;
      const [before, profile, copyId] = [beforeCopy, copyProfile, lineId];
      beforeCopy = null;
      lineId = null;
      asOneSettingsStep(() => useLayoutStore.getState().patchPeriodSettings(cellId, profile, (current) => restoreOriginals(current, copyId, before, originalIds)));
    },
    keepLine() {
      keptOutOfStorage.delete(state().id);
      const settings = cellOf(cellId)?.chartSettings;
      if (!settings || lineId === null) return;
      const without = removeIndicator(settings, lineId);
      if (without === settings) return;
      withoutSettingsHistory(() => useLayoutStore.getState().setChartSettings(cellId, without));
      asOneSettingsStep(() => useLayoutStore.getState().setChartSettings(cellId, settings));
    },
    dropLine() {
      const id = lineId;
      if (id === null || freshProfile === null || !cellOf(cellId)) return;
      const profile = freshProfile;
      withoutSettingsHistory(() => useLayoutStore.getState().patchPeriodSettings(cellId, profile, (current) => removeIndicator(current, id)));
    },
    follow({ from, to }) {
      const config = line();
      const [previous, next] = [indicatorOf(from), indicatorOf(to)];
      if (!config || !isCustom(config.spec) || !previous || !next) return;
      const followed = followedCode(config, config.spec, previous, next, state().look.place === null);
      if (followed.spec !== config.spec) useLayoutStore.getState().updateIndicator(cellId, config.id, { spec: followed.spec });
      if (followed.placement) useLayoutStore.getState().setIndicatorPlacement(cellId, config.id, followed.placement);
    },
    restore({ params }) {
      updateLine((_config, spec) => ({ spec: Object.entries(params).reduce((held, [key, value]) => (Object.hasOwn(held.params, key) ? held : patchedParam(held, key, value)), spec) }));
    },
    chart({ change }) {
      if (change.type === "param") {
        asOneSettingsStep(() => updateLine((_config, spec) => ({ spec: patchedParam(spec, change.key, change.value) })));
      } else if (change.type === "look") {
        updateLine((config) => ({ style: patchedPlot(config, change.label, change.patch) }));
      } else {
        const config = line();
        const definition = definitionOf(state().compiled.source);
        if (config && definition) useLayoutStore.getState().setIndicatorPlacement(cellId, config.id, customPlacement(definition, state().look));
      }
    },
  };

  const run = (effects: readonly PanelEffect[]) => {
    for (const effect of effects) (apply[effect.type] as (effect: PanelEffect) => void)(effect);
  };

  const send = (event: PanelEvent) => {
    const turn = transition(state(), event);
    publish({ panel: turn.state });
    run(turn.effects);
  };

  const endPreview = () => {
    if (preview && useIndicatorPreview.getState().current?.preview === preview) useIndicatorPreview.getState().set(cellId, null);
    preview = null;
  };

  const heldLook = (label: string, patch: LookPatch): LookPatch => {
    const config = line();
    const held = config ? plotStyleOf(config.style.plots, label) : state().look.plots.find((plot) => plot.label === label);
    return Object.fromEntries(Object.keys(patch).map((key) => [key, held?.[key as keyof LookPatch] ?? null]));
  };

  const chosenNow = (): Readonly<Record<string, number>> => {
    const config = line();
    return config && isCustom(config.spec) ? config.spec.params : state().params;
  };

  const before = (change: Change): Change => {
    const panel = state();
    switch (change.type) {
      case "source":
        return { type: "source", source: panel.source, labels: panel.source === panel.compiled.source ? panel.compiled.labels : null, chosen: chosenNow() };
      case "name":
        return { type: "name", name: panel.name };
      case "param": {
        const held = chosenNow();
        return { ...change, value: Object.hasOwn(held, change.key) ? held[change.key]! : null };
      }
      case "look":
        return { ...change, patch: heldLook(change.label, change.patch) };
      case "place":
        return { type: "place", place: shownPlace(panel.look, line()) };
    }
  };

  const unwatch = useCustomIndicators.subscribe((library) => {
    if (state().stage === "original") return;
    if (library.entries.some((entry) => entry.id === state().id)) listed = true;
    else if (listed && library.status === "ready") onGone();
  });
  listed = target.kind === "mine";

  if (target.kind === "new") {
    run(prepared.effects);
    addFreshLine();
  }

  const session: PanelSession = {
    target,
    notice: prepared.notice,
    snapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    line,
    edit(change) {
      if (ended) return;
      if (change.type === "param") endPreview();
      send({ type: "edit", change, before: before(change), at: performance.now() });
    },
    previewParam(key, value) {
      const config = line();
      if (!config || !isCustom(config.spec)) return;
      preview = { kind: "edit", id: config.id, panelId: config.panel, spec: patchedParam(config.spec, key, value), style: config.style, placement: placementOfConfig(config) };
      useIndicatorPreview.getState().set(cellId, preview);
    },
    undo: () => send({ type: "undo", keepCopy: state().history.at(-1)?.changes === "uncopy" && !copyOnChart() }),
    login: () => send({ type: "login" }),
    end() {
      if (ended) return;
      endPreview();
      unwatch();
      send({ type: "close" });
      ended = true;
      flushDocuments();
    },
  };
  return { session };
}
