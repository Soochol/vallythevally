import type { ConditionDraft, ScreenDraft } from "./screenForm";

export interface Grouped {
  readonly conditions: readonly ConditionDraft[];
  readonly joined?: readonly number[];
}

export type Clauses = readonly (readonly ConditionDraft[])[];
export type Join = "and" | "or";
export const JOIN_LABEL: Record<Join, string> = { and: "그리고", or: "또는" };
export type DropSpot =
  | { readonly kind: "line"; readonly key: number }
  | { readonly kind: "between"; readonly above: number; readonly below: number }
  | { readonly kind: "top" }
  | { readonly kind: "bottom" };

export function clausesOf({ conditions, joined = [] }: Grouped): ConditionDraft[][] {
  const clauses: ConditionDraft[][] = [];
  for (const line of conditions) {
    const open = clauses.at(-1);
    if (open && joined.includes(line.key)) open.push(line);
    else clauses.push([line]);
  }
  return clauses;
}

export type BlockPlace = "first" | "middle" | "last" | undefined;

export const blockPlaces = (clauses: Clauses): BlockPlace[] =>
  clauses.flatMap((clause) => clause.map((_, i) => (clause.length === 1 ? undefined : i === 0 ? "first" : i === clause.length - 1 ? "last" : "middle")));

export function withClauses(draft: ScreenDraft, clauses: Clauses): ScreenDraft {
  const { joined: _previous, ...rest } = draft;
  const conditions = clauses.flat();
  const joined = clauses.flatMap((clause) => clause.slice(1).map((line) => line.key));
  return joined.length > 0 ? { ...rest, conditions, joined } : { ...rest, conditions };
}

export function orPositions(draft: Grouped): number[] {
  let at = 0;
  return clausesOf(draft).flatMap((clause) => {
    const start = at;
    at += clause.length;
    return clause.slice(1).map((_, i) => start + i + 1);
  });
}

const clauseIndex = (clauses: Clauses, key: number) => clauses.findIndex((clause) => clause.some((line) => line.key === key));
export const removedLine = (clauses: Clauses, key: number): Clauses => clauses.map((clause) => clause.filter((line) => line.key !== key)).filter((clause) => clause.length > 0);

export function joinAbove(draft: Grouped, key: number): Join {
  return clausesOf(draft).some((clause) => clause.findIndex((line) => line.key === key) > 0) ? "or" : "and";
}

export function joinedAbove(clauses: Clauses, key: number, join: Join): Clauses {
  const at = clauseIndex(clauses, key);
  const clause = clauses[at];
  if (!clause) return clauses;
  const position = clause.findIndex((line) => line.key === key);
  if (join === "and") return position === 0 ? clauses : clauses.toSpliced(at, 1, clause.slice(0, position), clause.slice(position));
  const above = clauses[at - 1];
  return position > 0 || !above ? clauses : clauses.toSpliced(at - 1, 2, [...above, ...clause]);
}

export function duplicatedLine(clauses: Clauses, key: number, copyKey: number): Clauses {
  const at = clauseIndex(clauses, key);
  const clause = clauses[at];
  const position = clause?.findIndex((line) => line.key === key) ?? -1;
  const source = clause?.[position];
  if (!clause || !source) return clauses;
  const copy: ConditionDraft = { ...source, key: copyKey };
  return clause.length > 1 ? clauses.toSpliced(at, 1, clause.toSpliced(position + 1, 0, copy)) : clauses.toSpliced(at + 1, 0, [copy]);
}

export function movedLine(clauses: Clauses, key: number, by: -1 | 1): Clauses {
  const at = clauseIndex(clauses, key);
  const clause = clauses[at];
  if (!clause) return clauses;
  const position = clause.findIndex((line) => line.key === key);
  const line = clause[position]!;
  if (clause.length === 1) {
    const neighbor = clauses[at + by];
    if (!neighbor) return clauses;
    return clauses.toSpliced(Math.min(at, at + by), 2, ...(by === 1 ? [neighbor, clause] : [clause, neighbor]));
  }
  const rest = clause.toSpliced(position, 1);
  const inside = position + by >= 0 && position + by < clause.length;
  if (inside) return clauses.toSpliced(at, 1, rest.toSpliced(position + by, 0, line));
  return clauses.toSpliced(at, 1, ...(by === 1 ? [rest, [line]] : [[line], rest]));
}

export function droppedLine(clauses: Clauses, key: number, spot: DropSpot): Clauses {
  const flat = clauses.flat();
  const from = flat.findIndex((line) => line.key === key);
  const dragged = flat[from];
  if (!dragged || (spot.kind === "line" && spot.key === key)) return clauses;
  const placeholder: ConditionDraft = { ...dragged, key: -1 };
  const marked = markedSpot(clauses, placeholder, spot, from);
  if (!marked) return clauses;
  return removedLine(marked, key).map((clause) => clause.map((line) => (line === placeholder ? dragged : line)));
}

function markedSpot(clauses: Clauses, placeholder: ConditionDraft, spot: DropSpot, from: number): Clauses | null {
  if (spot.kind === "top") return [[placeholder], ...clauses];
  if (spot.kind === "bottom") return [...clauses, [placeholder]];
  if (spot.kind === "between") {
    const at = clauseIndex(clauses, spot.below);
    const clause = clauses[at];
    if (!clause) return null;
    const position = clause.findIndex((line) => line.key === spot.below);
    return position > 0 ? clauses.toSpliced(at, 1, clause.toSpliced(position, 0, placeholder)) : clauses.toSpliced(at, 0, [placeholder]);
  }
  const at = clauseIndex(clauses, spot.key);
  const clause = clauses[at];
  if (!clause) return null;
  const after = from < clauses.flat().findIndex((line) => line.key === spot.key) ? 1 : 0;
  if (clause.length === 1) return clauses.toSpliced(at + after, 0, [placeholder]);
  const position = clause.findIndex((line) => line.key === spot.key);
  return clauses.toSpliced(at, 1, clause.toSpliced(position + after, 0, placeholder));
}

export function replacedLine(clauses: Clauses, key: number, lines: readonly [ConditionDraft, ...ConditionDraft[]]): Clauses {
  const at = clauseIndex(clauses, key);
  const clause = clauses[at];
  if (!clause) return clauses;
  const position = clause.findIndex((line) => line.key === key);
  if (lines.length === 1) return clauses.toSpliced(at, 1, clause.toSpliced(position, 1, lines[0]));
  const alone = lines.map((line) => [line]);
  const rest = clause.toSpliced(position, 1);
  return rest.length > 0 ? clauses.toSpliced(at, 1, rest, ...alone) : clauses.toSpliced(at, 1, ...alone);
}
