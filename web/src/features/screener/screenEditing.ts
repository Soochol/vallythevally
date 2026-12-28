import type { Revision } from "../../api/generated/Revision";
import type { Screen } from "../../api/generated/Screen";
import type { Screens } from "../../api/generated/Screens";
import type { CustomContext } from "../../lib/customCondition";
import { runOf, type ScreenRun, stableJson } from "../../stores/screener";
import { checkDraft, type ConditionDraft, draftOf, type DraftCheck, type ScreenDraft, withScreen } from "../screen-dialog/screenForm";

export type LoadOutcome = { kind: "ok"; list: Screens } | { kind: "error"; message: string };
export type PutOutcome = { kind: "ok"; saved: Screens } | { kind: "stale"; latest: Screens } | { kind: "error"; message: string };

export interface ScreensPort {
  watch(see: (list: Screens) => void): void;
  load(): Promise<LoadOutcome>;
  put(screens: Screen[], base: Revision): Promise<PutOutcome>;
}

export type RunCheck = { kind: "ready" } | { kind: "blocked" } | { kind: "error"; message: string };
export type Runs = Readonly<Record<string, ScreenRun>>;

export interface ScreenRunner {
  runs(): Runs;
  check(): Promise<RunCheck>;
  run(screen: Screen): Promise<void>;
}

export interface ScreenEntry {
  source: Screen;
  name: string;
  title: string;
  conditions: number;
  dirty: boolean;
}

export interface ChosenScreen {
  source: Screen;
  screen: Screen;
  draft: ScreenDraft;
  title: string;
  stored: boolean;
  dirty: boolean;
  canSave: boolean;
  runnable: DraftCheck;
  run: ScreenRun | null;
  saving: boolean;
  flagged: boolean;
  nameError: string | null;
  alerts: readonly string[];
}

export interface ScreenEditingView {
  entries: readonly ScreenEntry[];
  chosen: ChosenScreen | null;
}

export type RunOutcome = { kind: "ran" | "none" | "invalid" | "blocked" | "busy" } | { kind: "failed"; message: string };

export interface ChosenSlot {
  get(): string | null;
  set(id: string | null): void;
}

export interface ScreenEditing {
  view(): ScreenEditingView;
  subscribe(listener: () => void): () => void;
  choose(id: string): void;
  edit(update: (draft: ScreenDraft) => ScreenDraft): void;
  create(copy?: boolean): void;
  save(): Promise<boolean>;
  remove(): Promise<boolean>;
  run(): Promise<RunOutcome>;
}

export interface ScreenEditingHub extends ScreenEditing {
  over(slot: ChosenSlot): ScreenEditing;
  drafts(): readonly ConditionDraft[];
  lines(): readonly ConditionDraft[];
  rewrite(screen: (screen: Screen) => Screen, line: (line: ConditionDraft) => ConditionDraft): void;
  rebase(from: Revision, saved: Screens): void;
}

export interface Indicators {
  current(): CustomContext;
  subscribe(listener: () => void): () => void;
}

type Saving = { kind: "idle" } | { kind: "saving" } | { kind: "failed"; message: string };

interface EditState {
  source: Screen;
  base: Screens;
  initial: ScreenDraft | null;
  form: ScreenDraft;
  saving: Saving;
  tried: boolean;
}

interface State {
  list: Screens | null;
  edits: Readonly<Record<string, EditState>>;
}

type Edits = State["edits"];

interface Picked {
  list: Screens;
  source: Screen;
  edit: EditState;
}

export const FIX_INVALID = "조건식의 잘못된 값을 고쳐 주세요";
const STALE_SAVE = "다른 탭이나 기기에서 조건식 목록이 바뀌어 덮어쓰지 않았습니다. 변경 내용은 유지했습니다. 다시 저장하면 최신 목록에 반영합니다.";
const STALE_DELETE = "다른 탭이나 기기에서 조건식 목록이 바뀌어 삭제하지 않았습니다. 바뀐 목록을 불러왔으니 다시 삭제하세요.";
const titleOf = (name: string) => name || "이름 없음";
const canSave = (edit: EditState) => edit.saving.kind !== "saving" && isDirty(edit);
const failed = (message: string): Saving => ({ kind: "failed", message });
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

const fresh = (list: Screens, source: Screen): EditState => ({ source, base: list, initial: draftOf(source), form: draftOf(source), saving: { kind: "idle" }, tried: false });
const isDirty = (edit: EditState) => stableJson(edit.form) !== stableJson(edit.initial);
const latest = (list: Screens, edit: EditState) => (edit.base.revision > list.revision ? edit.base : list);

function current(list: Screens, source: Screen, edits: Edits): EditState {
  const edit = edits[source.id];
  if (!edit) return fresh(list, source);
  if (isDirty(edit) || edit.saving.kind === "saving") return edit;
  if (edit.initial && stableJson(edit.source) === stableJson(source)) return { ...edit, base: list };
  return { ...fresh(list, source), saving: edit.saving, tried: edit.tried };
}

const sources = (list: Screens, edits: Edits): Screen[] => [
  ...list.screens,
  ...Object.values(edits).filter((edit) => isDirty(edit) && !list.screens.some((screen) => screen.id === edit.source.id)).map((edit) => edit.source),
];

export function createScreenEditing({ screens, runner, indicators }: { screens: ScreensPort; runner: ScreenRunner; indicators?: Indicators }): ScreenEditingHub {
  let state: State = { list: null, edits: {} };
  let ownChosen: string | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const set = (next: State) => {
    state = next;
    notify();
  };
  const ownSlot: ChosenSlot = {
    get: () => ownChosen,
    set: (id) => {
      ownChosen = id;
      notify();
    },
  };
  const keep = (id: string, edit: EditState) => set({ ...state, edits: { ...state.edits, [id]: edit } });
  const see = (list: Screens) => {
    if (!state.list || list.revision > state.list.revision) set({ ...state, list });
  };
  const discard = (id: string, slot: ChosenSlot) => {
    const edits = Object.fromEntries(Object.entries(state.edits).filter(([key]) => key !== id));
    const next = state.list ? sources(state.list, edits)[0] : undefined;
    set({ ...state, edits });
    slot.set(next?.id ?? null);
  };
  const pick = (slot: ChosenSlot): Picked | null => {
    const { list } = state;
    if (!list) return null;
    const all = sources(list, state.edits);
    const chosenId = slot.get();
    const source = all.find((screen) => screen.id === chosenId) ?? all[0];
    return source ? { list, source, edit: current(list, source, state.edits) } : null;
  };
  const chosenOf = ({ list, source, edit }: Picked, runs: Runs): ChosenScreen => {
    const runnable = checkDraft(edit.form, source.id, latest(list, edit).screens, indicators?.current());
    const named = edit.tried || edit.form.name !== edit.initial?.name;
    const flagged = edit.tried && !runnable.ok;
    const listError = flagged ? runnable.errors.list ?? FIX_INVALID : null;
    const notice = edit.saving.kind === "failed" ? edit.saving.message : null;
    return {
      source,
      screen: runnable.ok ? runnable.screen : source,
      draft: edit.form,
      title: titleOf(edit.form.name),
      stored: list.screens.some((screen) => screen.id === source.id),
      dirty: isDirty(edit),
      canSave: canSave(edit),
      runnable,
      run: runnable.ok ? runOf(runs, runnable.screen) : null,
      saving: edit.saving.kind === "saving",
      flagged,
      nameError: !runnable.ok && named ? runnable.errors.name : null,
      alerts: [listError, notice].filter((message): message is string => message !== null),
    };
  };
  const viewOf = (slot: ChosenSlot, runs: Runs): ScreenEditingView => {
    const { list } = state;
    if (!list) return { entries: [], chosen: null };
    const entries = sources(list, state.edits).map((source): ScreenEntry => {
      const edit = current(list, source, state.edits);
      return { source, name: edit.form.name, title: titleOf(edit.form.name), conditions: edit.form.conditions.length, dirty: isDirty(edit) };
    });
    const picked = pick(slot);
    return { entries, chosen: picked && chosenOf(picked, runs) };
  };
  const invalid = (picked: Picked, runs: Runs) => {
    if (chosenOf(picked, runs).runnable.ok) return false;
    keep(picked.source.id, { ...picked.edit, tried: true });
    return true;
  };
  screens.watch(see);
  const over = (slot: ChosenSlot): ScreenEditing => {
    let shown: { state: State; runs: Runs; chosenId: string | null; shelf: CustomContext["shelf"] | undefined; view: ScreenEditingView } | null = null;
    return {
      view: () => {
        const runs = runner.runs();
        const chosenId = slot.get();
        const shelf = indicators?.current().shelf;
        if (shown?.state !== state || shown.runs !== runs || shown.chosenId !== chosenId || shown.shelf !== shelf) shown = { state, runs, chosenId, shelf, view: viewOf(slot, runs) };
        return shown.view;
      },
      subscribe: (listener) => {
        listeners.add(listener);
        const stop = indicators?.subscribe(listener);
        return () => {
          stop?.();
          listeners.delete(listener);
        };
      },
      choose: (id) => slot.set(id),
      edit: (update) => {
        const picked = pick(slot);
        if (picked && picked.edit.saving.kind !== "saving") keep(picked.source.id, { ...picked.edit, form: update(picked.edit.form) });
      },
      create: (copy = false) => {
        const { list } = state;
        if (!list) return;
        const id = crypto.randomUUID();
        const source: Screen = { id, name: "새 조건식", conditions: [], markets: [], exclude: [] };
        const from = copy ? pick(slot)?.edit.form : undefined;
        const form = from ? { ...structuredClone(from), name: `${from.name} 복사` } : draftOf(source);
        set({ ...state, edits: { ...state.edits, [id]: { ...fresh(list, source), form, initial: null } } });
        slot.set(id);
      },
      save: async () => {
        const picked = pick(slot);
        if (!picked || !canSave(picked.edit)) return false;
        const { source, edit } = picked;
        const known = latest(picked.list, edit);
        const checked = checkDraft(edit.form, source.id, known.screens, indicators?.current());
        if (!checked.ok) {
          keep(source.id, { ...edit, tried: true });
          return false;
        }
        keep(source.id, { ...edit, saving: { kind: "saving" } });
        const outcome = await screens.put(withScreen(known.screens, checked.screen), edit.base.revision);
        if (outcome.kind === "error") {
          keep(source.id, { ...edit, saving: failed(`저장하지 못했습니다: ${outcome.message}`) });
          return false;
        }
        if (outcome.kind === "stale") {
          see(outcome.latest);
          keep(source.id, { ...edit, base: outcome.latest, saving: failed(STALE_SAVE) });
          return false;
        }
        see(outcome.saved);
        keep(source.id, { ...edit, source: checked.screen, base: state.list ?? outcome.saved, initial: edit.form, saving: { kind: "idle" }, tried: false });
        return true;
      },
      remove: async () => {
        const picked = pick(slot);
        if (!picked || picked.edit.saving.kind === "saving") return false;
        const { source, edit } = picked;
        if (edit.initial === null) {
          discard(source.id, slot);
          return true;
        }
        const known = latest(picked.list, edit);
        keep(source.id, { ...edit, saving: { kind: "saving" } });
        const outcome = await screens.put(known.screens.filter((screen) => screen.id !== source.id), edit.base.revision);
        if (outcome.kind === "error") {
          keep(source.id, { ...edit, saving: failed(`삭제하지 못했습니다: ${outcome.message}`) });
          return false;
        }
        if (outcome.kind === "stale") {
          see(outcome.latest);
          keep(source.id, { ...edit, base: outcome.latest, saving: failed(STALE_DELETE) });
          return false;
        }
        see(outcome.saved);
        discard(source.id, slot);
        return true;
      },
      run: async () => {
        const startedOn = slot.get();
        const pinned: ChosenSlot = { get: () => startedOn, set: slot.set };
        const before = pick(pinned);
        if (before && invalid(before, runner.runs())) return { kind: "invalid" };
        const [loaded, check] = await Promise.all([screens.load(), runner.check()]);
        if (loaded.kind === "error") return { kind: "failed", message: loaded.message };
        see(loaded.list);
        const picked = pick(pinned);
        if (!picked) return { kind: "none" };
        const runs = runner.runs();
        if (invalid(picked, runs)) return { kind: "invalid" };
        if (check.kind === "error") return { kind: "failed", message: check.message };
        if (check.kind === "blocked") return { kind: "blocked" };
        const chosen = chosenOf(picked, runs);
        if (chosen.run?.kind === "running") return { kind: "busy" };
        try {
          await runner.run(chosen.screen);
          return { kind: "ran" };
        } catch (e) {
          return { kind: "failed", message: reason(e) };
        }
      },
    };
  };
  return {
    ...over(ownSlot),
    over,
    drafts: () => Object.values(state.edits).filter(isDirty).flatMap((edit) => edit.form.conditions),
    lines: () => {
      const { list, edits } = state;
      return list ? sources(list, edits).flatMap((source) => current(list, source, edits).form.conditions) : [];
    },
    rewrite: (screen, line) => {
      const rewritten = (draft: ScreenDraft): ScreenDraft => {
        const conditions = draft.conditions.map(line);
        return conditions.every((next, at) => next === draft.conditions[at]) ? draft : { ...draft, conditions };
      };
      const entries = Object.entries(state.edits).map(([id, edit]): [string, EditState] => {
        const form = rewritten(edit.form);
        const initial = edit.initial && rewritten(edit.initial);
        const source = screen(edit.source);
        return [id, form === edit.form && initial === edit.initial && source === edit.source ? edit : { ...edit, form, initial, source }];
      });
      if (entries.some(([id, edit]) => state.edits[id] !== edit)) set({ ...state, edits: Object.fromEntries(entries) });
    },
    rebase: (from, saved) => {
      see(saved);
      const entries = Object.entries(state.edits);
      if (entries.every(([, edit]) => edit.base.revision !== from)) return;
      set({ ...state, edits: Object.fromEntries(entries.map(([id, edit]) => [id, edit.base.revision === from ? { ...edit, base: saved } : edit])) });
    },
  };
}
