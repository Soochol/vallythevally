import type { SymbolCode } from "../api/generated/SymbolCode";
import { checkTapeMatrixAdd, MAX_TAPE_MATRIX_SYMBOLS, resolveTapeMatrixConfig, tapeMatrixAddNotice } from "../features/tape-matrix/tapeMatrixConfig";
import type { WindowId } from "../layout/kinds";
import { isStockCode } from "../lib/symbol";
import { windowIdFromTarget } from "./activeWindow";
import { useLayoutStore } from "./layout";
import { useSelectionStore, type ToastUndo } from "./selection";

export const TAPE_CELL_INDEX_ATTRIBUTE = "data-tape-cell-index";

export interface TapeMatrixDropCell {
  readonly windowId: WindowId;
  readonly index: number;
}

export interface TapeMatrixDroppedSymbol {
  readonly code: SymbolCode;
  readonly name: string;
}

export type SymbolNameLookup = (code: SymbolCode) => string | undefined;

export type TapeMatrixDropPlan =
  | { readonly kind: "ignore" }
  | { readonly kind: "duplicate" }
  | { readonly kind: "full" }
  | { readonly kind: "add"; readonly next: readonly SymbolCode[] }
  | { readonly kind: "replace"; readonly index: number; readonly replaced: SymbolCode; readonly next: readonly SymbolCode[] }
  | { readonly kind: "swap"; readonly index: number; readonly otherIndex: number; readonly replaced: SymbolCode; readonly next: readonly SymbolCode[] };

export function planTapeMatrixDrop(symbols: readonly SymbolCode[], cellIndex: number | null, code: SymbolCode): TapeMatrixDropPlan {
  const dropped = code.trim().toUpperCase();
  if (!isStockCode(dropped)) return { kind: "ignore" };
  const occupant = cellIndex === null ? undefined : symbols[cellIndex];
  if (cellIndex === null || occupant === undefined) {
    const check = checkTapeMatrixAdd(symbols, dropped);
    if (check === "added") return { kind: "add", next: [...symbols, dropped] };
    if (check === "limit") return { kind: "full" };
    return check === "duplicate" ? { kind: "duplicate" } : { kind: "ignore" };
  }
  if (occupant === dropped) return { kind: "ignore" };
  const next = [...symbols];
  next[cellIndex] = dropped;
  const otherIndex = symbols.indexOf(dropped);
  if (otherIndex < 0) return { kind: "replace", index: cellIndex, replaced: occupant, next };
  next[otherIndex] = occupant;
  return { kind: "swap", index: cellIndex, otherIndex, replaced: occupant, next };
}

const labelOf = (code: SymbolCode, nameOf: SymbolNameLookup | undefined): string => nameOf?.(code) ?? code;

export function tapeMatrixDropHint(plan: TapeMatrixDropPlan, dropped: TapeMatrixDroppedSymbol, nameOf?: SymbolNameLookup): string | null {
  switch (plan.kind) {
    case "ignore":
      return null;
    case "replace":
      return `${labelOf(plan.replaced, nameOf)} 칸을 ${dropped.name}(으)로 바꾸기`;
    case "swap":
      return `${labelOf(plan.replaced, nameOf)} 칸과 자리 바꾸기`;
    case "add":
      return `빈 칸에 ${dropped.name} 더하기`;
    case "full":
      return `최대 ${MAX_TAPE_MATRIX_SYMBOLS}종목`;
    case "duplicate":
      return tapeMatrixAddNotice("duplicate", dropped.code, dropped.name);
  }
}

export function tapeMatrixDropNotice(plan: TapeMatrixDropPlan, dropped: TapeMatrixDroppedSymbol, nameOf?: SymbolNameLookup): string | null {
  switch (plan.kind) {
    case "ignore":
    case "add":
      return null;
    case "replace":
      return `${labelOf(plan.replaced, nameOf)} → ${dropped.name}`;
    case "swap":
      return `${labelOf(plan.replaced, nameOf)} ↔ ${dropped.name} 자리 바꿈`;
    case "full":
      return tapeMatrixAddNotice("limit", dropped.code, dropped.name);
    case "duplicate":
      return tapeMatrixAddNotice("duplicate", dropped.code, dropped.name);
  }
}

function symbolsUndo(id: WindowId, previous: readonly SymbolCode[]): ToastUndo {
  const targetRevision = useLayoutStore.getState().revision;
  const targetLayoutId = useLayoutStore.getState().layout.id;
  let used = false;
  const available = () => {
    const state = useLayoutStore.getState();
    return !used && state.layout.id === targetLayoutId && state.revision === targetRevision;
  };
  return {
    available,
    run: () => {
      if (!available()) return;
      used = true;
      useLayoutStore.getState().setWindowTapeMatrix(id, { symbols: previous });
    },
    subscribe: (listener) => useLayoutStore.subscribe(listener),
  };
}

export function applyTapeMatrixCellDrop(
  id: WindowId,
  dropped: TapeMatrixDroppedSymbol,
  cellIndex: number | null,
  nameOf?: SymbolNameLookup,
): TapeMatrixDropPlan {
  const target = useLayoutStore.getState().layout.windows.find((w) => w.id === id);
  if (!target || target.kind !== "tape_matrix") return { kind: "ignore" };
  const previous = resolveTapeMatrixConfig(target).symbols;
  const plan = planTapeMatrixDrop(previous, cellIndex, dropped.code);
  const notice = tapeMatrixDropNotice(plan, dropped, nameOf);
  if (plan.kind === "add" || plan.kind === "replace" || plan.kind === "swap") {
    useLayoutStore.getState().setWindowTapeMatrix(id, { symbols: plan.next });
    if (notice !== null) useSelectionStore.getState().showToast(notice, symbolsUndo(id, previous));
    return plan;
  }
  if (notice !== null) useSelectionStore.getState().showToast(notice);
  return plan;
}

interface CellHost {
  readonly dataset: Record<string, string | undefined>;
  closest(selector: string): CellHost | null;
}

function isCellHost(target: EventTarget | null): target is EventTarget & CellHost {
  const elementCtor = (globalThis as { Element?: abstract new (...args: never[]) => unknown }).Element;
  return typeof elementCtor === "function" && target instanceof elementCtor;
}

export function tapeMatrixCellFromTarget(target: EventTarget | null): TapeMatrixDropCell | null {
  if (!isCellHost(target)) return null;
  const host = target.closest(`[${TAPE_CELL_INDEX_ATTRIBUTE}]`);
  const raw = host?.dataset.tapeCellIndex;
  if (raw === undefined) return null;
  const index = Number(raw);
  const owner = windowIdFromTarget(target);
  if (owner === null || !Number.isInteger(index) || index < 0) return null;
  return { windowId: owner, index };
}

export function sameTapeMatrixDropCell(a: TapeMatrixDropCell | null, b: TapeMatrixDropCell | null): boolean {
  if (a === b) return true;
  return a !== null && b !== null && a.windowId === b.windowId && a.index === b.index;
}
