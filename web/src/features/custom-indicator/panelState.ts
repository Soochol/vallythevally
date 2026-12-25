import type { CustomIndicatorLook } from "../../api/generated/CustomIndicatorLook";
import type { CustomIndicatorPlotLook } from "../../api/generated/CustomIndicatorPlotLook";
import type { Place } from "./types";

const MAX_LOOK_PLOTS = 16;
const SAME_GESTURE_MS = 50;
const SAME_EDIT_MS = 1000;

export type LookPatch = Partial<Omit<CustomIndicatorPlotLook, "label">>;
export type PanelStage = "original" | "fresh" | "mine" | "copy";

export interface Compiled {
  readonly source: string;
  readonly labels: readonly string[];
}

export type Change =
  | { readonly type: "source"; readonly source: string; readonly labels: readonly string[] | null; readonly chosen?: Readonly<Record<string, number>> }
  | { readonly type: "name"; readonly name: string }
  | { readonly type: "param"; readonly key: string; readonly value: number | null }
  | { readonly type: "look"; readonly label: string; readonly patch: LookPatch }
  | { readonly type: "place"; readonly place: Place };

export type PanelEvent =
  | { readonly type: "edit"; readonly change: Change; readonly before: Change; readonly at: number }
  | { readonly type: "undo"; readonly keepCopy?: boolean }
  | { readonly type: "login" }
  | { readonly type: "close" };

export type PanelEffect =
  | { readonly type: "save"; readonly id: string; readonly name: string; readonly source: string; readonly look: CustomIndicatorLook }
  | { readonly type: "hold"; readonly id: string; readonly name: string; readonly source: string; readonly look: CustomIndicatorLook }
  | { readonly type: "draft"; readonly id: string; readonly source: string | null }
  | { readonly type: "discard"; readonly id: string }
  | { readonly type: "copy" }
  | { readonly type: "uncopy" }
  | { readonly type: "keepLine" }
  | { readonly type: "dropLine" }
  | { readonly type: "follow"; readonly from: string; readonly to: string }
  | { readonly type: "restore"; readonly params: Readonly<Record<string, number>> }
  | { readonly type: "chart"; readonly change: Extract<Change, { type: "param" | "look" | "place" }> };

interface Step {
  readonly at: number;
  readonly changes: readonly Change[] | "uncopy";
}

export interface PanelState {
  readonly stage: PanelStage;
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly compiled: Compiled;
  readonly look: CustomIndicatorLook;
  readonly params: Readonly<Record<string, number>>;
  readonly history: readonly Step[];
  readonly original: { readonly name: string; readonly compiled: Compiled; readonly look: CustomIndicatorLook } | null;
}

export interface OpenDocument {
  readonly id: string;
  readonly name: string;
  readonly compiled: Compiled;
  readonly look: CustomIndicatorLook;
}

const opened = (stage: PanelStage, document: OpenDocument, draft: string | null = null): PanelState => ({
  stage,
  id: document.id,
  name: document.name,
  source: draft ?? document.compiled.source,
  compiled: document.compiled,
  look: document.look,
  params: {},
  history: [],
  original: stage === "original" ? { name: document.name, compiled: document.compiled, look: document.look } : null,
});

export const openOriginal = (copy: OpenDocument, draft: string | null = null): PanelState => opened("original", copy, draft);
export const openMine = (document: OpenDocument, draft: string | null): PanelState => opened("mine", document, draft);

export function openFresh(document: OpenDocument): { state: PanelState; effects: PanelEffect[] } {
  const state = opened("fresh", document);
  return { state, effects: [{ ...saveOf(state), type: "hold" }] };
}

export const canUndo = (state: PanelState): boolean => state.history.length > 0;

function savedLook(state: PanelState): CustomIndicatorLook {
  return { place: state.look.place, plots: state.look.plots.filter((plot) => state.compiled.labels.includes(plot.label)).slice(0, MAX_LOOK_PLOTS) };
}

const saveOf = (state: PanelState): Extract<PanelEffect, { type: "save" }> => ({ type: "save", id: state.id, name: state.name, source: state.compiled.source, look: savedLook(state) });

function patchedLook(look: CustomIndicatorLook, label: string, patch: LookPatch): CustomIndicatorLook {
  const held = look.plots.find((plot) => plot.label === label) ?? { label, color: null, width: null, view: null };
  return { ...look, plots: [...look.plots.filter((plot) => plot.label !== label), { ...held, ...patch }] };
}

function applied(state: PanelState, change: Change): PanelState {
  switch (change.type) {
    case "source":
      return { ...state, source: change.source, compiled: change.labels ? { source: change.source, labels: change.labels } : state.compiled };
    case "name":
      return { ...state, name: change.name };
    case "param": {
      const { [change.key]: _previous, ...others } = state.params;
      return { ...state, params: change.value === null ? others : { ...others, [change.key]: change.value } };
    }
    case "look":
      return { ...state, look: patchedLook(state.look, change.label, change.patch) };
    case "place":
      return { ...state, look: { ...state.look, place: change.place === "auto" ? null : change.place } };
  }
}

function effectsOf(before: PanelState, after: PanelState, change: Change): PanelEffect[] {
  switch (change.type) {
    case "source":
      if (!change.labels) return [{ type: "draft", id: after.id, source: change.source }];
      return [saveOf(after), { type: "draft", id: after.id, source: null }, { type: "follow", from: before.compiled.source, to: change.source }, ...(change.chosen ? [{ type: "restore" as const, params: change.chosen }] : [])];
    case "name":
      return [saveOf(after)];
    case "param":
      return [{ type: "chart", change }];
    case "look":
    case "place":
      return [saveOf(after), { type: "chart", change }];
  }
}

const slotOf = (change: Change): string => (change.type === "param" ? `param:${change.key}` : change.type === "look" ? `look:${change.label}:${Object.keys(change.patch).join()}` : change.type);

function remembered(history: PanelState["history"], before: Change, at: number): PanelState["history"] {
  const last = history.at(-1);
  if (last?.changes === "uncopy") {
    if (at - last.at < SAME_GESTURE_MS) return [...history.slice(0, -1), { at, changes: "uncopy" }];
  } else if (last !== undefined) {
    const held = last.changes.some((change) => slotOf(change) === slotOf(before));
    if (held && at - last.at < SAME_EDIT_MS) return [...history.slice(0, -1), { at, changes: last.changes }];
    if (at - last.at < SAME_GESTURE_MS) return [...history.slice(0, -1), { at, changes: [...last.changes, before] }];
  }
  return [...history, { at, changes: [before] }];
}

interface Turn {
  readonly state: PanelState;
  readonly effects: readonly PanelEffect[];
}

const same = (state: PanelState): Turn => ({ state, effects: [] });

function edit(state: PanelState, change: Change, before: Change, at: number): Turn {
  const next = applied(state, change);
  if (state.stage === "original") {
    if (change.type === "source" && !change.labels) return same(next);
    const copied: PanelState = { ...next, stage: "copy", history: [{ at, changes: "uncopy" }] };
    const chart: PanelEffect[] = change.type === "param" || change.type === "place" ? [{ type: "chart", change }] : [];
    return { state: copied, effects: [saveOf(copied), { type: "copy" }, ...chart] };
  }
  const kept: PanelState = { ...next, stage: state.stage === "fresh" ? "mine" : state.stage, history: remembered(state.history, before, at) };
  const effects = effectsOf(state, kept, change);
  if (state.stage !== "fresh") return { state: kept, effects };
  return { state: kept, effects: [{ type: "keepLine" }, ...(effects.some((effect) => effect.type === "save") ? [] : [saveOf(kept)]), ...effects] };
}

function undo(state: PanelState, keepCopy: boolean): Turn {
  const last = state.history.at(-1);
  if (last === undefined) return same(state);
  if (last.changes === "uncopy") {
    if (keepCopy) return same({ ...state, history: state.history.slice(0, -1) });
    const { original, id } = state;
    if (!original) return same(state);
    const back = openOriginal({ id, ...original });
    return { state: back, effects: [{ type: "uncopy" }, { type: "draft", id, source: null }, { type: "discard", id }] };
  }
  let next: PanelState = { ...state, history: state.history.slice(0, -1) };
  const effects: PanelEffect[] = [];
  for (const change of last.changes.toReversed()) {
    const before = next;
    next = applied(before, change);
    effects.push(...effectsOf(before, next, change));
  }
  return { state: next, effects };
}

export function transition(state: PanelState, event: PanelEvent): Turn {
  switch (event.type) {
    case "edit":
      return edit(state, event.change, event.before, event.at);
    case "undo":
      return undo(state, event.keepCopy === true);
    case "login":
      return state.stage === "fresh" ? { state: { ...state, stage: "mine" }, effects: [{ type: "keepLine" }, saveOf(state)] } : same(state);
    case "close":
      return state.stage === "fresh" ? { state, effects: [{ type: "dropLine" }, { type: "discard", id: state.id }] } : same(state);
  }
}
