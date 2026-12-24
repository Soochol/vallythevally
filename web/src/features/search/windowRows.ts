import { WINDOW_FAMILIES, WINDOW_KINDS, type WindowFamily, type WindowKind } from "../../layout/kinds";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { filterWindowKindGroups } from "../workspace/windowPalette";
import { isChoseongQuery, normalizeQuery } from "./highlight";

export type WindowRowGroup = "add-window" | FamilyRowGroup;
export interface WindowRow {
  readonly kind: "window";
  readonly windowKind: WindowKind;
  readonly group: WindowRowGroup;
}

export const QUICK_WINDOW_KINDS: readonly WindowKind[] = ["chart", "book", "order", "trades", "news", "ranking"];

type FamilyRowGroup = `family-${WindowFamily}`;
type WindowArrowKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";
type OptionBox = Pick<DOMRectReadOnly, "left" | "width" | "top">;

export const isWindowArrowKey = (key: string): key is WindowArrowKey => key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight";

export function nextWindowOption(boxes: readonly OptionBox[], from: number, key: WindowArrowKey): number {
  const current = boxes[from];
  if (!current) return 0;
  if (key === "ArrowLeft") return Math.max(0, from - 1);
  if (key === "ArrowRight") return Math.min(boxes.length - 1, from + 1);
  const lines = [...new Set(boxes.map(({ top }) => top))].sort((a, b) => a - b);
  const line = lines[(lines.indexOf(current.top) + (key === "ArrowDown" ? 1 : -1) + lines.length) % lines.length];
  const center = ({ left, width }: OptionBox) => left + width / 2;
  const distance = (index: number) => Math.abs(center(boxes[index]!) - center(current));
  return boxes.flatMap(({ top }, index) => top === line ? [index] : []).reduce((best, index) => distance(index) < distance(best) ? index : best);
}

export const WINDOW_ROW_LABEL: Readonly<Record<WindowRowGroup, string>> = {
  "add-window": "창 더하기",
  ...(Object.fromEntries(WINDOW_FAMILIES.map(({ id, label }) => [`family-${id}`, label])) as Record<FamilyRowGroup, string>),
};

const SHORT_LATIN_OR_DIGITS = /^[A-Z0-9]{1,2}$/;

export function matchingWindowRows(query: string): readonly WindowRow[] {
  if (query === "") return [];
  return filterWindowKindGroups(query)
    .flatMap(({ kinds }) => kinds)
    .filter((kind) => !SHORT_LATIN_OR_DIGITS.test(query) || normalizeQuery(WINDOW_KINDS[kind].name).startsWith(query))
    .map((windowKind) => ({ kind: "window", windowKind, group: "add-window" }));
}

export function familyWindowRows(shown: readonly WindowRow[] = []): readonly WindowRow[] {
  const shownKinds = new Set(shown.map(({ windowKind }) => windowKind));
  return filterWindowKindGroups("").flatMap(({ family, kinds }) =>
    kinds.filter((kind) => !shownKinds.has(kind)).map((windowKind): WindowRow => ({ kind: "window", windowKind, group: `family-${family}` })));
}

export function looksForSymbol(query: string, symbols: readonly SymbolInfo[]): boolean {
  if (symbols.length === 0) return false;
  return isChoseongQuery(query) || symbols.some(({ name, code }) => normalizeQuery(name).startsWith(query) || code.startsWith(query));
}
