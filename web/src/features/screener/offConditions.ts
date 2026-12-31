import { useMemo } from "react";
import type { Screen } from "../../api/generated/Screen";
import { hasMinuteConditions } from "../../lib/screener";
import { runOf, useScreenerStore } from "../../stores/screener";
import { offKeysOf, useScreenerRowsStore } from "../../stores/screenerRows";
import type { ChosenScreen } from "./screenEditing";

export function clauseNumbers(screen: Pick<Screen, "conditions" | "orWithPrevious">): number[] {
  const joined = new Set(screen.orWithPrevious);
  let clause = -1;
  return screen.conditions.map((_, at) => (at > 0 && joined.has(at) ? clause : ++clause));
}

export function withoutConditions(screen: Screen, dropped: ReadonlySet<number>): Screen {
  if (dropped.size === 0) return screen;
  const clauses = clauseNumbers(screen);
  const kept = screen.conditions.flatMap((condition, at) => (dropped.has(at) ? [] : [{ condition, clause: clauses[at]! }]));
  const orWithPrevious = kept.flatMap(({ clause }, at) => (at > 0 && kept[at - 1]!.clause === clause ? [at] : []));
  const { minuteBars, orWithPrevious: _joined, ...rest } = screen;
  const conditions = kept.map(({ condition }) => condition);
  return {
    ...rest,
    conditions,
    ...(minuteBars !== undefined && hasMinuteConditions({ conditions }) ? { minuteBars } : {}),
    ...(orWithPrevious.length > 0 ? { orWithPrevious } : {}),
  };
}

export function useActiveScreen(chosen: ChosenScreen | null, windowKey: string): { readonly chosen: ChosenScreen | null; readonly offKeys: readonly number[] } {
  const held = useScreenerRowsStore((s) => offKeysOf(s.off, windowKey, chosen?.source.id ?? null));
  const runs = useScreenerStore((s) => s.runs);
  return useMemo(() => {
    const lines = chosen?.draft.conditions ?? [];
    const offKeys = held.filter((key) => lines.some((line) => line.key === key));
    if (chosen === null || offKeys.length === 0 || !chosen.runnable.ok) return { chosen, offKeys };
    const screen = withoutConditions(chosen.runnable.screen, new Set(offKeys.map((key) => lines.findIndex((line) => line.key === key))));
    return { chosen: { ...chosen, screen, runnable: { ok: true, screen }, run: runOf(runs, screen) }, offKeys };
  }, [chosen, held, runs]);
}
