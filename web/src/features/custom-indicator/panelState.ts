import type { CustomIndicatorLook } from "../../api/generated/CustomIndicatorLook";
import type { CustomIndicatorPlotLook } from "../../api/generated/CustomIndicatorPlotLook";
import type { ChartSettings, PeriodProfile } from "../../chart/settings";
import type { EditPace } from "../code-editor/editPace";
import type { Place } from "./types";

const MAX_LOOK_PLOTS = 16;
const SAME_GESTURE_MS = 50;
const SAME_EDIT_MS = 1000;
export const SAME_TYPING_MS = 500;

export type LookPatch = Partial<Omit<CustomIndicatorPlotLook, "label" | "dashed">>;
export type PanelStage = "original" | "fresh" | "mine" | "copy";

export interface Compiled {
  readonly source: string;
  readonly labels: readonly string[];
}

export type Change =
  | { readonly type: "source"; readonly source: string; readonly labels: readonly string[] | null; readonly chosen?: Readonly<Record<string, number>> }
  | { readonly type: "name"; readonly name: string }
  | { readonly type: "description"; readonly description: string }
  | { readonly type: "param"; readonly key: string; readonly value: number | null }
  | { readonly type: "look"; readonly label: string; readonly patch: LookPatch }
  | { readonly type: "place"; readonly place: Place };

export interface Arranged {
  readonly profile: PeriodProfile;
  readonly indicators: ChartSettings["indicators"];
  readonly panels: ChartSettings["panels"];
}

export type PanelEvent =
  | { readonly type: "edit"; readonly change: Change; readonly before: Change; readonly at: number; readonly pace?: EditPace }
  | { readonly type: "copy"; readonly at: number }
  | { readonly type: "tuned"; readonly slot: string; readonly before: Arranged; readonly at: number }
  | { readonly type: "mirror"; readonly compiled: Compiled; readonly look: CustomIndicatorLook }
  | { readonly type: "undo"; readonly keepCopy?: boolean }
  | { readonly type: "revert" }
  | { readonly type: "close" };

export interface Saved {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly look: CustomIndicatorLook;
  readonly description: string;
  readonly originSource?: string;
}

export type PanelEffect =
  | ({ readonly type: "save" } & Saved)
  | { readonly type: "draft"; readonly id: string; readonly source: string | null }
  | { readonly type: "discard"; readonly id: string }
  | { readonly type: "copy" }
  | { readonly type: "uncopy" }
  | { readonly type: "dropLine" }
  | { readonly type: "retune"; readonly arranged: Arranged }
  | { readonly type: "follow"; readonly from: string; readonly to: string }
  | { readonly type: "restore"; readonly params: Readonly<Record<string, number>> }
  | { readonly type: "chart"; readonly change: Extract<Change, { type: "param" | "look" | "place" }> };

export type Step = { readonly at: number; readonly typing?: boolean } & (
  | { readonly kind: "edit"; readonly changes: readonly Change[] }
  | { readonly kind: "copy"; readonly source: string }
  | { readonly kind: "tune"; readonly slot: string; readonly before: Arranged }
);

interface Original {
  readonly name: string;
  readonly description: string;
  readonly compiled: Compiled;
  readonly look: CustomIndicatorLook;
}

export interface PanelState {
  readonly stage: PanelStage;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly origin: string | null;
  readonly born: string | null;
  readonly source: string;
  readonly compiled: Compiled;
  readonly look: CustomIndicatorLook;
  readonly params: Readonly<Record<string, number>>;
  readonly history: readonly Step[];
  readonly original: Original | null;
}

export interface OpenDocument {
  readonly id: string;
  readonly name: string;
  readonly compiled: Compiled;
  readonly look: CustomIndicatorLook;
  readonly description?: string;
  readonly originSource?: string;
}

const opened = (stage: PanelStage, document: OpenDocument, draft: string | null = null): PanelState => {
  const { id, name, compiled, look, description = "" } = document;
  return {
    stage,
    id,
    name,
    description,
    origin: stage === "original" ? compiled.source : (document.originSource ?? null),
    born: stage === "fresh" ? name : null,
    source: draft ?? compiled.source,
    compiled,
    look,
    params: {},
    history: [],
    original: stage === "original" ? { name, description, compiled, look } : null,
  };
};

export const openOriginal = (copy: OpenDocument, draft: string | null = null): PanelState => opened("original", copy, draft);
export const openMine = (document: OpenDocument, draft: string | null): PanelState => opened("mine", document, draft);
export const openFresh = (document: Omit<OpenDocument, "compiled">): PanelState => opened("fresh", { ...document, compiled: { source: "", labels: [] } });

export const canUndo = (state: PanelState): boolean => state.history.length > 0;

export const editsSinceCopy = ({ history }: PanelState): readonly Step[] => history.slice(history.findLastIndex((step) => step.kind !== "edit") + 1);

export const isUnwritten = (state: PanelState): boolean =>
  state.born !== null && state.name === state.born && [state.source, state.compiled.source, state.description].every((text) => text.trim() === "");

function savedLook(state: PanelState): CustomIndicatorLook {
  return { place: state.look.place, plots: state.look.plots.filter((plot) => state.compiled.labels.includes(plot.label)).slice(0, MAX_LOOK_PLOTS) };
}

export const savedOf = (state: PanelState): Saved => ({
  id: state.id,
  name: state.name,
  source: state.compiled.source,
  look: savedLook(state),
  description: state.description,
  ...(state.origin === null ? {} : { originSource: state.origin }),
});

const saveOf = (state: PanelState): Extract<PanelEffect, { type: "save" }> => ({ type: "save", ...savedOf(state) });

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
    case "description":
      return { ...state, description: change.description };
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
    case "description":
      return [saveOf(after)];
    case "param":
      return [{ type: "chart", change }];
    case "look":
    case "place":
      return [saveOf(after), { type: "chart", change }];
  }
}

const slotOf = (change: Change): string => (change.type === "param" ? `param:${change.key}` : change.type === "look" ? `look:${change.label}:${Object.keys(change.patch).join()}` : change.type);

const typingOn = (last: Step | undefined, at: number, pace: EditPace): boolean => pace === "typing" && last?.typing === true && at - last.at < SAME_TYPING_MS;

function remembered(history: PanelState["history"], before: Change, at: number, pace: EditPace): PanelState["history"] {
  const last = history.at(-1);
  const merged = (step: Step) => [...history.slice(0, -1), step];
  if (last && typingOn(last, at, pace)) return merged({ ...last, at });
  const held = pace !== "gesture";
  if (last?.kind === "copy") {
    if (!held && at - last.at < SAME_GESTURE_MS) return merged({ ...last, at });
  } else if (last?.kind === "edit") {
    const sameSlot = last.changes.some((change) => slotOf(change) === slotOf(before));
    if (sameSlot && !held && !last.typing && at - last.at < SAME_EDIT_MS) return merged({ ...last, at });
    if (!sameSlot && at - last.at < SAME_GESTURE_MS) return merged({ at, kind: "edit", changes: [...last.changes, before] });
  }
  return [...history, { at, kind: "edit", changes: [before], ...(pace === "typing" ? { typing: true } : {}) }];
}

interface Turn {
  readonly state: PanelState;
  readonly effects: readonly PanelEffect[];
}

const same = (state: PanelState): Turn => ({ state, effects: [] });

function copied(next: PanelState, from: PanelState, at: number, pace: EditPace): PanelState {
  const last = from.history.at(-1);
  const [typed] = last?.kind === "edit" && typingOn(last, at, pace) ? last.changes : [];
  const began = typed?.type === "source" ? typed.source : null;
  const history = began === null ? from.history : from.history.slice(0, -1);
  return { ...next, stage: "copy", history: [...history, { at, kind: "copy", source: began ?? from.source, ...(pace === "typing" ? { typing: true } : {}) }] };
}

function edit(state: PanelState, change: Change, before: Change, at: number, pace: EditPace): Turn {
  const next = applied(state, change);
  if (state.stage === "original") {
    if (change.type === "source" && !change.labels) return same(next.source === state.source ? state : { ...next, history: remembered(state.history, before, at, pace) });
    const copy = copied(next, state, at, pace);
    const chart: PanelEffect[] = change.type === "param" || change.type === "place" ? [{ type: "chart", change }] : [];
    return { state: copy, effects: [saveOf(copy), { type: "copy" }, ...chart] };
  }
  if (state.stage === "fresh" && isUnwritten(next)) return same(next);
  const kept: PanelState = { ...next, stage: state.stage === "fresh" ? "mine" : state.stage, history: remembered(state.history, before, at, pace) };
  const effects = effectsOf(state, kept, change);
  if (state.stage !== "fresh" || effects.some((effect) => effect.type === "save")) return { state: kept, effects };
  return { state: kept, effects: [saveOf(kept), ...effects] };
}

function tuned(state: PanelState, slot: string, before: Arranged, at: number): Turn {
  if (state.stage !== "original") return same(state);
  const last = state.history.at(-1);
  if (last?.kind === "tune" && last.slot === slot && at - last.at < SAME_EDIT_MS) return same({ ...state, history: [...state.history.slice(0, -1), { ...last, at }] });
  return same({ ...state, history: [...state.history, { at, kind: "tune", slot, before }] });
}

function mirrored(state: PanelState, compiled: Compiled, look: CustomIndicatorLook): PanelState {
  if (state.stage !== "original" || !state.original) return state;
  const source = state.source === state.compiled.source ? compiled.source : state.source;
  const old = state.compiled.source;
  const followed = (change: Change): Change => (change.type === "source" && change.source === old ? { ...change, source: compiled.source } : change);
  const history = old === compiled.source ? state.history : state.history.map((step) => (step.kind === "edit" ? { ...step, changes: step.changes.map(followed) } : step));
  return { ...state, source, compiled, look, history, origin: compiled.source, original: { ...state.original, compiled, look } };
}

function reverted(state: PanelState): Turn {
  const { original, id } = state;
  if (!original) return same(state);
  const back = openOriginal({ id, ...original });
  return { state: back, effects: [{ type: "uncopy" }, { type: "draft", id, source: null }, { type: "discard", id }] };
}

function undo(state: PanelState, keepCopy: boolean): Turn {
  const last = state.history.at(-1);
  if (last === undefined) return same(state);
  const history = state.history.slice(0, -1);
  if (last.kind === "copy") {
    if (keepCopy) return same({ ...state, history: [] });
    const back = reverted(state);
    return { state: { ...back.state, source: last.source, history }, effects: back.effects };
  }
  if (last.kind === "tune") return { state: { ...state, history }, effects: [{ type: "retune", arranged: last.before }] };
  if (state.stage === "original") {
    const [typed] = last.changes;
    return same({ ...state, history, ...(typed?.type === "source" ? { source: typed.source } : {}) });
  }
  let next: PanelState = { ...state, history };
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
      return edit(state, event.change, event.before, event.at, event.pace ?? "gesture");
    case "copy": {
      if (state.stage !== "original") return same(state);
      const copy = copied(state, state, event.at, "whole");
      const draft: PanelEffect[] = copy.source === copy.compiled.source ? [] : [{ type: "draft", id: copy.id, source: copy.source }];
      return { state: copy, effects: [saveOf(copy), ...draft, { type: "copy" }] };
    }
    case "tuned":
      return tuned(state, event.slot, event.before, event.at);
    case "mirror":
      return same(mirrored(state, event.compiled, event.look));
    case "undo":
      return undo(state, event.keepCopy === true);
    case "revert":
      return state.stage === "copy" ? reverted(state) : same(state);
    case "close":
      return state.stage !== "fresh" && isUnwritten(state) ? { state, effects: [{ type: "dropLine" }, { type: "discard", id: state.id }] } : same(state);
  }
}
