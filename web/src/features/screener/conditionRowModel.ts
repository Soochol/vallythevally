import type { ScreenerFunnel } from "../../api/generated/ScreenerFunnel";
import { clausesOf } from "../screen-dialog/clauses";
import type { ConditionCheck, ScreenDraft } from "../screen-dialog/screenForm";

export interface RowCount {
  readonly reached: number | null;
  readonly without: number | null;
}

export const hasBrokenLine = (checked: ConditionCheck): boolean => !checked.ok;

export function activeClauses(draft: Pick<ScreenDraft, "conditions" | "joined">, offKeys: readonly number[]): number[][] {
  return clausesOf(draft).map((clause) => clause.map((line) => line.key).filter((key) => !offKeys.includes(key))).filter((clause) => clause.length > 0);
}

export function rowCounts(draft: Pick<ScreenDraft, "conditions" | "joined">, offKeys: readonly number[], funnel: ScreenerFunnel | null, total: number | null): ReadonlyMap<number, RowCount> {
  const clauses = activeClauses(draft, offKeys);
  const steps = funnel?.steps.length === clauses.length ? funnel.steps : null;
  return new Map(
    clauses.map((keys, at) => [
      keys.at(-1)!,
      {
        reached: at === clauses.length - 1 ? total ?? steps?.[at]?.count ?? null : steps?.[at]?.count ?? null,
        without: keys.length === 1 ? steps?.[at]?.without ?? null : null,
      },
    ]),
  );
}
