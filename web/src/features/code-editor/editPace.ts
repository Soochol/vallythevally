import type { Transaction } from "@codemirror/state";

export type EditPace = "typing" | "gesture" | "whole";

const breaksLine = (transaction: Transaction): boolean => {
  let broken = false;
  transaction.changes.iterChanges((_fromBefore, _toBefore, _from, _to, inserted) => {
    broken ||= inserted.lines > 1;
  });
  return broken;
};

export function paceOf(transactions: readonly Transaction[]): EditPace {
  const edits = transactions.filter((transaction) => transaction.docChanged);
  if (edits.every((edit) => edit.isUserEvent("input.scrub"))) return "gesture";
  const typed = edits.every((edit) => (edit.isUserEvent("input.type") || (edit.isUserEvent("delete") && !edit.isUserEvent("delete.cut"))) && !breaksLine(edit));
  return typed ? "typing" : "whole";
}
