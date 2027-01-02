import type { Condition } from "../../api/generated/Condition";
import type { ConditionCode } from "../../api/generated/ConditionCode";
import { isCustom, plotStyleOf, savedPlotDash, type CustomDefinition, type CustomSpec } from "../../chart/indicators/custom";
import { customPlacement, customStyle } from "../../chart/indicators/customStyle";
import { KINDS } from "../../chart/indicators/kinds";
import { asOneSettingsStep, withoutSettingsHistory } from "../../chart/settingsHistory";
import { periodProfileOf, placementOfConfig, removeIndicator, type ChartSettings, type IndicatorConfig, type PeriodProfile } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { flushDocuments } from "../../stores/customIndicatorLibrary";
import { placeOf, type IndicatorCodeTarget } from "../../stores/codePanel";
import { holdsCopy, restoreBaseCondition, wantCopy } from "../../stores/conditionLink";
import { discardEntry, MAX_CUSTOM_INDICATORS, saveEntry, useCustomIndicators, type LibraryEntry } from "../../stores/customIndicators";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import type { ScriptIndicator, ScriptIndicatorAnalysis } from "../../wasm/script/script";
import type { EditPace } from "../code-editor/editPace";
import { customConfigsOf } from "../indicator-dialog/customConfig";
import { newCustomIndicator } from "../indicator-dialog/newCustomIndicator";
import { usedColors } from "../indicator-dialog/indicatorForm";
import { useIndicatorPreview, type Preview } from "../indicator-command/preview";
import { builtinSource } from "./builtin";
import { BUILTIN_ABOUT, type BuiltinKind } from "./builtinAbout";
import { builtinNow, originalsOf, tunedBuiltin, type BuiltinChange, type BuiltinRef, type SpecCheck } from "./builtinTune";
import { freshName, numberedName } from "./code/names";
import { usableLabels } from "./drawnLabels";
import { followedCode, patchedParam, patchedPlot, replaceWithCopy, restoreOriginals, retuned, shownPlace } from "./panelChart";
import { readDraft, writeDraft } from "./panelDrafts";
import { canUndo, openFresh, openMine, openOriginal, savedOf, transition, type Arranged, type Change, type Compiled, type LookPatch, type PanelEffect, type PanelEvent, type PanelState, type Saved, type Step } from "./panelState";

export const MAX_NAME_CHARS = 40;
export const MAX_DESCRIPTION_CHARS = 80;
const NEW_INDICATOR_NAME = "새 지표";
const AUTO_NAME = new RegExp(`^${NEW_INDICATOR_NAME}( \\d+)?$`);

export type SaveStatus = "saved" | "saving" | "failed";
export type Analyze = (source: string) => ScriptIndicatorAnalysis;

export interface PanelSnapshot {
  readonly panel: PanelState;
  readonly save: SaveStatus;
}

export interface ReadCode {
  readonly code: ConditionCode;
  readonly from: Condition;
}

export interface BaseConditionSeed {
  readonly read: ReadCode;
  outgrown(from: Condition): boolean;
  usedElsewhere(indicatorId: string): boolean;
  reopen(): void;
  refusal(definition: CustomDefinition): string | null;
}

export interface BaseCode {
  readonly label: string;
  readonly about: string;
  readonly tag: "기본 지표" | "기본 조건";
}

type Forward = { readonly changes: readonly Change[] } | { readonly slot: string; readonly arranged: Arranged };

export interface PanelSession {
  readonly target: IndicatorCodeTarget;
  readonly base: BaseCode | null;
  snapshot(): PanelSnapshot;
  subscribe(listener: () => void): () => void;
  line(): IndicatorConfig | null;
  drawn(): readonly IndicatorConfig[];
  edit(change: Change): void;
  write(source: string, pace?: EditPace): void;
  followCode(read: ReadCode): void;
  outgrown(): boolean;
  openLatest(): void;
  previewParam(key: string, value: number): void;
  tuneNumber(index: number, value: number): boolean;
  fill(name: string, description: string): void;
  copy(): void;
  duplicate(open: (target: IndicatorCodeTarget) => void): void;
  restoreOrigin(): void;
  retry(): void;
  undo(): void;
  redo(): void;
  revert(): void;
  end(): void;
}

export type Opened = { readonly session: PanelSession } | { readonly refused: "gone" | "full" };

const cellOf = (cellId: WindowId | null) => chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === cellId);

const drawnAnywhere = (indicatorId: string): boolean => chartWindows(useLayoutStore.getState().layout).some((cell) => [cell.chartSettings, ...Object.values(cell.settingsByPeriod ?? {})].some((settings) => customConfigsOf(settings, indicatorId).length > 0));

export const takenNames = () => new Set(useCustomIndicators.getState().entries.map((entry) => entry.name));

export const clippedName = (name: string, suffix = "") => `${[...name].slice(0, MAX_NAME_CHARS - [...suffix].length).join("").trim()}${suffix}`;

interface Prepared {
  readonly state: PanelState;
  readonly originalIds: readonly string[];
  readonly copyStyle: Partial<IndicatorConfig["style"]>;
  readonly base: PanelSession["base"];
}

const BASE_CONDITION_ABOUT = "조건검색의 기본 조건입니다";

function prepare(target: IndicatorCodeTarget, compiled: (source: string) => Compiled, code: ConditionCode | null): Prepared | { readonly refused: "gone" | "full" } {
  const { entries } = useCustomIndicators.getState();
  const none = { originalIds: [], copyStyle: {}, base: null };
  if (target.kind === "condition") {
    if (!code) return { refused: "gone" };
    const copy = { id: target.indicatorId, name: numberedName(target.name, takenNames()), compiled: compiled(code.source), look: { place: null, plots: [] }, description: "" };
    return { ...none, state: openOriginal(copy, null), base: { label: target.name, about: BASE_CONDITION_ABOUT, tag: "기본 조건" } };
  }
  if (target.kind === "mine") {
    const entry: LibraryEntry | undefined = entries.find((held) => held.id === target.indicatorId);
    if (!entry) return { refused: "gone" };
    const { id, name, look, description, originSource } = entry;
    return { state: openMine({ id, name, look, description, originSource, compiled: compiled(entry.source) }, readDraft(entry.id, entry.source)), ...none };
  }
  if (entries.length >= MAX_CUSTOM_INDICATORS) return { refused: "full" };
  if (target.kind === "new") {
    return { state: openFresh({ id: target.indicatorId ?? crypto.randomUUID(), name: freshName(NEW_INDICATOR_NAME, takenNames()), look: { place: null, plots: [] } }), ...none };
  }
  const cell = cellOf(target.chart);
  if (!cell) return { refused: "gone" };
  const { indicators } = cell.chartSettings;
  const clicked = indicators.find((config) => config.id === target.configId);
  if (!clicked) return { refused: "gone" };
  const sources = clicked.spec.kind === "ma" ? indicators.filter((config) => config.spec.kind === "ma") : [clicked];
  const builtin = builtinSource(sources, cell.period, clicked.id);
  if (!builtin) return { refused: "gone" };
  const about = BUILTIN_ABOUT[clicked.spec.kind as BuiltinKind];
  const copy = { id: crypto.randomUUID(), name: freshName(builtin.base, takenNames().add(builtin.base)), compiled: compiled(builtin.source), look: builtin.look, description: about };
  return { state: openOriginal(copy, target.draft ?? null), originalIds: builtin.ids, copyStyle: builtin.style, base: { label: KINDS[clicked.spec.kind].label, about, tag: "기본 지표" } };
}

export function openPanelSession(target: IndicatorCodeTarget, analyze: Analyze, onGone: () => void, allows: SpecCheck = () => true, onChangedElsewhere: (target: IndicatorCodeTarget) => void = () => {}, seed: BaseConditionSeed | null = null, earlier: PanelState["history"] = []): Opened {
  const labelsOf = (source: string): string[] | null => {
    const analysis = analyze(source);
    return analysis.ok ? usableLabels(analysis.indicator) : null;
  };
  const compiledOf = (source: string): Compiled => ({ source, labels: labelsOf(source) ?? [] });
  const prepared = prepare(target, compiledOf, seed?.read.code ?? null);
  if ("refused" in prepared) return prepared;
  const cellId = target.chart;
  const { originalIds } = prepared;
  let written = seed?.read;
  let latest = written;
  const listeners = new Set<() => void>();
  let snapshot: PanelSnapshot = { panel: { ...prepared.state, history: earlier }, save: "saved" };
  let lineId: string | null = target.kind === "mine" ? target.configId : null;
  let copyStyle = prepared.copyStyle;
  let beforeCopy: { readonly settings: ChartSettings; readonly replaced: readonly string[] } | null = null;
  let copyProfile: PeriodProfile | null = null;
  let newProfile: PeriodProfile | null = null;
  const openedOnItsChart = target.chart === target.beside;
  const joinsWhenDrawn = openedOnItsChart && (target.kind === "new" || (target.kind === "mine" && target.configId === null && prepared.state.compiled.labels.length === 0));
  let preview: Preview | null = null;
  let saves = 0;
  let listed = target.kind === "mine";
  let ended = false;
  let undone: readonly Forward[] = [];
  const arrange = (arranged: Arranged) => {
    if (cellId !== null) asOneSettingsStep(() => useLayoutStore.getState().patchPeriodSettings(cellId, arranged.profile, (current) => retuned(current, arranged)));
  };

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

  const drawn = (): readonly IndicatorConfig[] => {
    const settings = cellOf(cellId)?.chartSettings;
    if (!settings) return [];
    return state().stage === "original" ? originalsOf(settings, originalIds) : customConfigsOf(settings, state().id);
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
    if (cellId !== null && config && isCustom(config.spec)) useLayoutStore.getState().updateIndicator(cellId, config.id, patch(config, config.spec));
  };

  const addLine = (): PeriodProfile | null => {
    const cell = cellOf(cellId);
    const { id, name, compiled, look } = state();
    const definition = definitionOf(compiled.source);
    if (!cell || !definition || usableLabels(definition).length === 0) return null;
    const { spec, style, placement } = newCustomIndicator({ id, name, source: compiled.source, look, revision: 0, definition }, cell.chartSettings.indicators);
    asOneSettingsStep(() => {
      lineId = useLayoutStore.getState().addIndicator(cell.id, spec, style, placement);
    });
    return periodProfileOf(cell.period);
  };

  const addNewLine = () => {
    if (joinsWhenDrawn && newProfile === null && line() === null) newProfile = addLine();
  };

  const keep = (document: Saved) => {
    const save = ++saves;
    publish({ save: "saving" });
    saveEntry(document).then(
      () => save === saves && publish({ save: "saved" }),
      () => save === saves && publish({ save: "failed" }),
    );
    addNewLine();
  };

  const copyOntoChart = () => {
    const cell = cellOf(cellId);
    const definition = definitionOf(state().compiled.source);
    if (!cell || !definition) return;
    const settings = cell.chartSettings;
    const ref = builtinRef();
    const replaced = (ref && builtinNow(settings, ref)?.ids) ?? originalsOf(settings, originalIds).map((config) => config.id);
    beforeCopy = { settings, replaced };
    if (replaced.length === 0) {
      copyProfile = addLine();
      return;
    }
    const others = settings.indicators.filter((config) => !replaced.includes(config.id));
    const id = crypto.randomUUID();
    const spec: CustomSpec = { kind: "custom", indicatorId: state().id, params: {}, definition: null };
    const next = replaceWithCopy(settings, replaced, { id, spec, style: { ...customStyle(definition, state().look, usedColors(others)), ...copyStyle } });
    copyProfile = periodProfileOf(cell.period);
    lineId = id;
    asOneSettingsStep(() => useLayoutStore.getState().setChartSettings(cell.id, next));
  };

  const announceCopy = () => {
    const available = () => !ended && state().history.at(-1)?.kind === "copy";
    useSelectionStore.getState().showToast(`‘${state().name}’ 복사본을 만들었습니다`, { available, run: () => session.undo() });
  };

  const apply: { [Type in PanelEffect["type"]]: (effect: Extract<PanelEffect, { type: Type }>) => void } = {
    save({ type: _type, ...document }) {
      keep(document);
    },
    draft({ id, source }) {
      writeDraft(id, source === null ? null : { source, over: state().compiled.source });
    },
    discard({ id }) {
      listed = false;
      void discardEntry(id);
    },
    copy() {
      if (target.kind === "condition") return wantCopy(state().id, written!.code.output, written!.from);
      copyOntoChart();
      announceCopy();
    },
    uncopy() {
      if (target.kind === "condition") return restoreBaseCondition(state().id);
      if (cellId === null || !beforeCopy || !copyProfile || lineId === null) return;
      const [before, profile, copyId] = [beforeCopy, copyProfile, lineId];
      beforeCopy = null;
      lineId = null;
      asOneSettingsStep(() => useLayoutStore.getState().patchPeriodSettings(cellId, profile, (current) => restoreOriginals(current, copyId, before.settings, before.replaced)));
    },
    dropLine() {
      const id = lineId;
      const cell = cellOf(cellId);
      if (id === null || newProfile === null || !cell) return;
      const profile = newProfile;
      withoutSettingsHistory(() => useLayoutStore.getState().patchPeriodSettings(cell.id, profile, (current) => removeIndicator(current, id)));
    },
    retune: ({ arranged }) => arrange(arranged),
    follow({ from, to }) {
      const config = line();
      const [previous, next] = [indicatorOf(from), indicatorOf(to)];
      if (cellId === null || !config || !isCustom(config.spec) || !previous || !next) return;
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
        if (cellId !== null && config && definition) useLayoutStore.getState().setIndicatorPlacement(cellId, config.id, customPlacement(definition, state().look));
      }
    },
  };

  const send = (event: PanelEvent) => {
    const turn = transition(state(), event);
    publish({ panel: turn.state });
    for (const effect of turn.effects) (apply[effect.type] as (effect: PanelEffect) => void)(effect);
  };

  const endPreview = () => {
    if (cellId !== null && preview && useIndicatorPreview.getState().current?.preview === preview) useIndicatorPreview.getState().set(cellId, null);
    preview = null;
  };

  const builtinRef = (): BuiltinRef | null => {
    const cell = cellOf(cellId);
    return target.kind === "builtin" && cell ? { ids: originalIds, clickedId: target.configId, period: cell.period } : null;
  };

  const mirror = () => {
    const ref = builtinRef();
    const settings = cellOf(cellId)?.chartSettings;
    if (state().stage !== "original" || !ref || !settings) return;
    const built = builtinNow(settings, ref);
    if (!built) return;
    copyStyle = built.style;
    if (built.source === state().compiled.source && JSON.stringify(built.look) === JSON.stringify(state().look)) return;
    send({ type: "mirror", compiled: compiledOf(built.source), look: built.look });
  };

  const arrangedIn = (cell: NonNullable<ReturnType<typeof cellOf>>): Arranged => ({ profile: periodProfileOf(cell.period), indicators: originalsOf(cell.chartSettings, originalIds), panels: cell.chartSettings.panels });

  const tune = (change: BuiltinChange, slot: string): boolean => {
    const ref = builtinRef();
    const cell = cellOf(cellId);
    if (state().stage !== "original" || !ref || !cell) return false;
    if (originalsOf(cell.chartSettings, originalIds).length === 0) {
      useSelectionStore.getState().showToast("지금 차트에 없는 지표라 바꾸지 않았습니다");
      return true;
    }
    const next = tunedBuiltin(cell.chartSettings, ref, change, allows);
    if (!next) return false;
    if (next === cell.chartSettings) return true;
    const before = arrangedIn(cell);
    asOneSettingsStep(() => useLayoutStore.getState().setChartSettings(cell.id, next));
    undone = [];
    send({ type: "tuned", slot, before, at: performance.now() });
    return true;
  };

  const heldLook = (label: string, patch: LookPatch): LookPatch => {
    const config = line();
    const held = config ? plotStyleOf(config.style.plots, label) : state().look.plots.find((plot) => plot.label === label);
    return Object.fromEntries(Object.keys(patch).map((key) => [key, key === "dash" ? savedPlotDash(held) ?? "solid" : held?.[key as Exclude<keyof LookPatch, "dash">] ?? null]));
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
      case "description":
        return { type: "description", description: panel.description };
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

  const edit = (change: Change, pace: EditPace = "gesture") => {
    if (ended) return;
    if (change.type === "param") endPreview();
    if (change.type === "look" && tune(change, `look:${change.label}:${Object.keys(change.patch).join()}`)) return;
    if (change.type === "place" && tune(change, "place")) return;
    undone = [];
    send({ type: "edit", change, before: before(change), at: performance.now(), pace });
  };

  const outgrown = (): boolean => state().stage === "original" && state().source !== state().compiled.source && seed?.outgrown(written!.from) === true;

  const giveBack = (event: PanelEvent) => {
    const { id, stage } = state();
    if (!seed || stage !== "copy" || !(seed.usedElsewhere(id) || drawnAnywhere(id))) return send(event);
    restoreBaseCondition(id);
    seed.reopen();
  };

  const refusedAsCondition = (source: string): boolean => {
    if (!seed || state().stage !== "original") return false;
    if (seed.outgrown(written!.from)) return true;
    const definition = definitionOf(source);
    return definition === null || seed.refusal(definition) !== null;
  };

  const write = (source: string, pace?: EditPace) => {
    if (state().stage === "original" && source === state().compiled.source) written = latest;
    edit({ type: "source", source, labels: refusedAsCondition(source) ? null : labelsOf(source) }, pace);
  };

  const forwardOf = (step: Step | undefined): Forward | null => {
    if (step?.kind === "edit") return { changes: step.changes.map(before) };
    if (step?.kind === "tune") {
      const cell = cellOf(cellId);
      return cell ? { slot: step.slot, arranged: arrangedIn(cell) } : null;
    }
    return step?.kind === "copy" && step.source !== state().source ? { changes: [{ type: "source", source: state().source, labels: null }] } : null;
  };

  const documentOf = (entry: LibraryEntry | undefined) => (entry ? JSON.stringify([entry.name, entry.source, entry.look, entry.description, entry.originSource]) : null);
  let known = documentOf(useCustomIndicators.getState().entries.find((entry) => entry.id === state().id));

  const unwatchLibrary = useCustomIndicators.subscribe((library) => {
    if (state().stage === "original") return;
    const entry = library.entries.find((held) => held.id === state().id);
    const previous = known;
    known = documentOf(entry);
    if (entry) {
      listed = true;
      const mine = previous === null || entry.unsaved !== undefined || snapshot.save !== "saved" || state().source !== state().compiled.source;
      if (!mine && known !== previous) onChangedElsewhere({ kind: "mine", indicatorId: entry.id, configId: lineId, ...placeOf(target) });
    } else if (listed && library.status === "ready") onGone();
  });
  const unwatchLayout = useLayoutStore.subscribe(mirror);

  const session: PanelSession = {
    target,
    base: prepared.base,
    snapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    line,
    drawn,
    edit,
    write,
    followCode(next) {
      const { stage, source, compiled } = state();
      latest = next;
      if (stage !== "original") return;
      if (source === compiled.source) written = next;
      if (next.code.source !== compiled.source) send({ type: "mirror", compiled: compiledOf(next.code.source), look: state().look });
    },
    outgrown,
    openLatest() {
      if (!outgrown()) return;
      written = latest;
      edit({ type: "source", source: state().compiled.source, labels: null });
    },
    previewParam(key, value) {
      const config = line();
      if (cellId === null || !config || !isCustom(config.spec)) return;
      preview = { id: config.id, panelId: config.panel, spec: patchedParam(config.spec, key, value), style: config.style, placement: placementOfConfig(config) };
      useIndicatorPreview.getState().set(cellId, preview);
    },
    tuneNumber: (index, value) => state().source === state().compiled.source && tune({ type: "number", index, value }, `number:${index}`),
    fill(name, description) {
      const panel = state();
      if (panel.stage === "original") return;
      if (AUTO_NAME.test(panel.name)) edit({ type: "name", name: freshName(clippedName(name), takenNames()) });
      if (panel.description.trim() === "") edit({ type: "description", description: [...description].slice(0, MAX_DESCRIPTION_CHARS).join("") });
    },
    copy() {
      undone = [];
      send({ type: "copy", at: performance.now() });
    },
    duplicate(open) {
      const panel = state();
      if (ended || panel.stage === "original" || panel.stage === "fresh") return;
      const id = crypto.randomUUID();
      const name = freshName(clippedName(panel.name, " 복사본"), takenNames());
      const shown = line();
      const stop = useCustomIndicators.subscribe((library) => {
        if (!library.entries.some((entry) => entry.id === id)) return;
        stop();
        if (ended) return;
        if (cellId !== null && shown && isCustom(shown.spec)) {
          const spec: CustomSpec = { ...shown.spec, indicatorId: id, definition: null };
          asOneSettingsStep(() => useLayoutStore.getState().updateIndicator(cellId, shown.id, { spec }));
        }
        open({ kind: "mine", indicatorId: id, configId: shown?.id ?? null, ...placeOf(target) });
        useSelectionStore.getState().showToast(`‘${name}’ 복사본을 만들었습니다`);
      });
      saveEntry({ ...savedOf(panel), id, name, originSource: panel.compiled.source }).catch(stop);
    },
    restoreOrigin() {
      const { origin, source } = state();
      if (origin !== null && origin !== source) write(origin, "whole");
    },
    retry: () => keep(savedOf(state())),
    undo: () => {
      if (!canUndo(state())) return;
      const copying = state().history.at(-1)?.kind === "copy";
      const keepCopy = copying && !(target.kind === "condition" ? holdsCopy(state().id) : copyOnChart());
      const forward = keepCopy ? null : forwardOf(state().history.at(-1));
      undone = forward ? [...undone, forward] : [];
      const event = { type: "undo", keepCopy } as const;
      if (copying && !keepCopy) giveBack(event);
      else send(event);
    },
    redo() {
      const step = undone.at(-1);
      if (ended || !step) return;
      const rest = undone.slice(0, -1);
      if ("arranged" in step) {
        const cell = cellOf(cellId);
        if (!cell) return;
        const replaced = arrangedIn(cell);
        arrange(step.arranged);
        send({ type: "tuned", slot: step.slot, before: replaced, at: performance.now() });
      } else step.changes.forEach((change, index) => {
        const pace = index === 0 ? "whole" : "gesture";
        if (change.type === "source") write(change.source, pace);
        else edit(change, pace);
      });
      undone = rest;
    },
    revert() {
      undone = [];
      giveBack({ type: "revert" });
    },
    end() {
      if (ended) return;
      endPreview();
      unwatchLibrary();
      unwatchLayout();
      send({ type: "close" });
      ended = true;
      flushDocuments();
    },
  };
  return { session };
}
