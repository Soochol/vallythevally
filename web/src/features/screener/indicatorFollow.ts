import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import type { Condition } from "../../api/generated/Condition";
import type { IndicatorOutput } from "../../api/generated/IndicatorOutput";
import type { Screen } from "../../api/generated/Screen";
import { saveScreens, screensQuery } from "../../api/screener";
import { type BrokenSlot, followRenames, indicatorOfSlot, type IndicatorRefs, isCustomCondition, outputKey, refsOf, type RenameMemory, renamedParams, renamedScreen, type Renames, replacedCondition } from "../../lib/customCondition";
import { object, toward } from "../../lib/josa";
import { useCustomIndicators } from "../../stores/customIndicators";
import { useSelectionStore } from "../../stores/selection";
import type { ConditionDraft, CustomDraft } from "../screen-dialog/screenForm";
import type { ScreenEditingHub } from "./screenEditing";

export const useIndicatorFollow = create<{ pending: Readonly<Record<string, number>>; notes: Readonly<Record<string, string>> }>()(() => ({ pending: {}, notes: {} }));

export const dismissFollowNote = (indicatorId: string): void => useIndicatorFollow.setState((state) => {
  if (state.notes[indicatorId] === undefined) return state;
  const notes = { ...state.notes };
  delete notes[indicatorId];
  return { notes };
});

export interface IndicatorFollow {
  replace(screenId: string, index: number, slot: BrokenSlot, value: string): void;
}

const draftRefs = (line: CustomDraft): IndicatorRefs => ({
  indicatorId: line.indicatorId,
  outputs: line.op !== "holds" && line.against.kind === "output" ? [line.output, line.against.output] : [line.output],
  params: Object.keys(line.params),
});

function renamedLine(line: ConditionDraft, renames: ReadonlyMap<string, Renames>): ConditionDraft {
  if (line.kind !== "custom_indicator") return line;
  const held = renames.get(line.indicatorId);
  if (!held) return line;
  const output = (current: IndicatorOutput) => held.outputs.get(outputKey(current)) ?? current;
  const next: CustomDraft = {
    ...line,
    output: output(line.output),
    against: line.against.kind === "output" ? { kind: "output", output: output(line.against.output) } : line.against,
    params: renamedParams(line.params, held.params),
  };
  return JSON.stringify(next) === JSON.stringify(line) ? line : next;
}

const noteOf = ({ outputs, params }: Renames): string => [
  ...[...outputs].map(([before, after]) => [before.slice(before.indexOf(":") + 1), after.name] as const),
  ...params,
].map(([before, after]) => `‘${before}’${object(before).slice(before.length)} ‘${after}’${toward(after).slice(after.length)}`).join(", ");

const counted = (pending: Readonly<Record<string, number>>, ids: readonly string[], by: 1 | -1) => ids.reduce<Record<string, number>>((next, id) => {
  const count = (next[id] ?? 0) + by;
  if (count > 0) next[id] = count;
  else delete next[id];
  return next;
}, { ...pending });

export function followIndicators(client: QueryClient, hub: ScreenEditingHub): IndicatorFollow {
  const memory: RenameMemory = new Map();
  const refused = new Map<string, string>();
  let queue: Promise<void> = Promise.resolve();

  const stampOf = (indicatorId: string) => JSON.stringify([
    useCustomIndicators.getState().entries.find((entry) => entry.id === indicatorId)?.source,
    client.getQueryData(screensQuery.queryKey)?.revision,
  ]);

  const write = async (update: (screen: Screen) => Screen, unchanged?: () => void) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const list = await client.ensureQueryData(screensQuery);
      const next = list.screens.map(update);
      if (next.every((screen, at) => screen === list.screens[at])) return unchanged?.();
      const outcome = await saveScreens(client, next, list.revision);
      if (outcome.kind === "ok") return hub.rebase(list.revision, outcome.saved);
    }
    throw new Error("조건식 목록이 계속 바뀝니다");
  };

  const recall = (held: RenameMemory, ids: readonly string[]) => {
    const mine = (slot: string) => ids.includes(indicatorOfSlot(slot));
    for (const slot of [...memory.keys()].filter(mine)) memory.delete(slot);
    for (const [slot, remembered] of held) if (mine(slot)) memory.set(slot, remembered);
  };

  const persist = (ids: readonly string[], update: (screen: Screen) => Screen, { unchanged, undo }: { unchanged?: () => void; undo?: () => void } = {}) => {
    queue = queue.then(() => write(update, unchanged)).catch((error: unknown) => {
      undo?.();
      for (const id of ids) {
        refused.set(id, stampOf(id));
        dismissFollowNote(id);
      }
      console.warn("지표를 따라 조건식을 고치지 못했습니다", error);
      useSelectionStore.getState().showToast("지표를 따라 조건식을 고쳐 저장하지 못했습니다", { tone: "error" });
    }).finally(() => {
      useIndicatorFollow.setState((state) => ({ pending: counted(state.pending, ids, -1) }));
      scan();
    });
  };

  const scan = () => {
    const { pending } = useIndicatorFollow.getState();
    const saved = client.getQueryData(screensQuery.queryKey)?.screens ?? [];
    const refs = [
      ...saved.flatMap((screen) => screen.conditions.filter(isCustomCondition).map(refsOf)),
      ...hub.drafts().filter((line): line is CustomDraft => line.kind === "custom_indicator").map(draftRefs),
    ];
    const before = new Map(memory);
    const waiting = (indicatorId: string) => pending[indicatorId] !== undefined || refused.get(indicatorId) === stampOf(indicatorId);
    const renames = followRenames(refs, useCustomIndicators.getState(), memory, waiting);
    if (renames.size === 0) return;
    const ids = [...renames.keys()];
    useIndicatorFollow.setState((state) => ({
      pending: counted(state.pending, ids, 1),
      notes: { ...state.notes, ...Object.fromEntries([...renames].map(([id, held]) => [id, `이름을 따라 조건식을 바꿨습니다: ${noteOf(held)}`])) },
    }));
    const update = (screen: Screen) => renamedScreen(screen, renames);
    hub.rewrite(update, (line) => renamedLine(line, renames));
    persist(ids, update, { undo: () => recall(before, ids) });
  };

  useCustomIndicators.subscribe(scan);
  client.getQueryCache().subscribe((event) => {
    if (event.query.queryKey[0] === screensQuery.queryKey[0]) scan();
  });
  hub.subscribe(scan);
  scan();

  return {
    replace(screenId, index, slot, value) {
      const screen = client.getQueryData(screensQuery.queryKey)?.screens.find((held) => held.id === screenId);
      const condition = screen?.conditions[index];
      if (!condition || !isCustomCondition(condition)) return;
      const ids = [condition.indicatorId];
      const chosen = JSON.stringify(condition);
      const same = (current: Condition | undefined) => JSON.stringify(current) === chosen;
      useIndicatorFollow.setState((state) => ({ pending: counted(state.pending, ids, 1) }));
      persist(ids, (held) => {
        if (held.id !== screenId) return held;
        const found = same(held.conditions[index]) ? index : held.conditions.findIndex(same);
        return found < 0 ? held : { ...held, conditions: held.conditions.map((current, at) => (at === found && isCustomCondition(current) ? replacedCondition(current, slot, value) : current)) };
      }, { unchanged: () => useSelectionStore.getState().showToast("조건식이 그사이 바뀌어 고치지 않았습니다. 다시 골라 주세요", { tone: "error" }) });
    },
  };
}
