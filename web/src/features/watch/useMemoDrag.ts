import { useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { type MemoSpot, moveGroupBefore, moveMemo, spotAfter } from "../../lib/watchlist";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { moveMemoAcrossListsAction } from "./listActions";
import { moveMemoRow } from "./memoActions";
import type { MemoDragProps } from "./MemoRow";
import { removalUndo } from "./removalUndo";
import type { EdgeScroll } from "./useEdgeScroll";

const MEMO_DRAG_MIME = "application/x-vally-watch-group";

interface DraggedMemo {
  readonly listId: string;
  readonly cell: number;
  readonly groupId: string;
}

type MemoHover =
  | { readonly kind: "line"; readonly cell: number; readonly listId: string; readonly before: MemoSpot }
  | { readonly kind: "section"; readonly cell: number; readonly listId: string; readonly before: string | null };

function sameHover(a: MemoHover | null, b: MemoHover | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.cell !== b.cell || a.listId !== b.listId) return false;
  if (a.kind === "section") return b.kind === "section" && a.before === b.before;
  return b.kind === "line" && a.before?.groupId === b.before?.groupId && a.before?.code === b.before?.code;
}

const overLowerHalf = (e: React.DragEvent, element: Element): boolean => {
  const rect = element.getBoundingClientRect();
  return e.clientY > rect.top + rect.height / 2;
};

interface UseMemoDragOptions {
  readonly cellLists: readonly (Watchlist | null)[];
  readonly collapsed: readonly string[];
  readonly edge: EdgeScroll;
}

function groupAfter(ids: readonly string[], id: string): string | null {
  return ids[ids.indexOf(id) + 1] ?? null;
}

export function useMemoDrag({ cellLists, collapsed, edge }: UseMemoDragOptions) {
  const draggedRef = useRef<DraggedMemo | null>(null);
  const [dragged, setDragged] = useState<DraggedMemo | null>(null);
  const [hover, setHover] = useState<MemoHover | null>(null);

  const end = () => {
    edge.stop();
    draggedRef.current = null;
    setDragged(null);
    setHover(null);
  };

  const lineOf = (e: React.DragEvent, list: Watchlist, ids: readonly string[]): MemoSpot => {
    const at = e.target instanceof Element ? e.target : null;
    const row = at?.closest<HTMLElement>("li[data-row]");
    const section = at?.closest<HTMLElement>("[data-watch-group]");
    if (!section) return null;
    const line: MemoSpot = { groupId: section.dataset.watchGroup!, code: row?.dataset.code ?? null };
    return overLowerHalf(e, row ?? section.querySelector("[data-memo-row]") ?? section) ? spotAfter(list, ids, collapsed, line) : line;
  };

  const sectionBefore = (e: React.DragEvent, ids: readonly string[]): string | null => {
    const section = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-watch-group]") : null;
    const over = section?.dataset.watchGroup;
    if (section === null || over === undefined || !ids.includes(over)) return null;
    return overLowerHalf(e, section) ? groupAfter(ids, over) : over;
  };

  const targetOf = (e: React.DragEvent, cell: number): MemoHover | null => {
    const from = draggedRef.current;
    const toList = cellLists[cell] ?? null;
    if (from === null || toList === null) return null;
    const ids = toList.groups.map((g) => g.id);
    if (from.cell === cell) {
      if (!collapsed.includes(from.groupId)) {
        const before = lineOf(e, toList, ids);
        return moveMemo(toList, ids, collapsed, from.groupId, before, "spare") === null ? null : { kind: "line", cell, listId: toList.id, before };
      }
      const before = sectionBefore(e, ids);
      const stays = before === from.groupId || before === groupAfter(ids, from.groupId);
      return stays ? null : { kind: "section", cell, listId: toList.id, before };
    }
    if (from.listId === toList.id) return null;
    return { kind: "section", cell, listId: toList.id, before: sectionBefore(e, ids) };
  };

  return {
    dragged,
    isActive: () => draggedRef.current !== null,
    rowProps: (cell: number, listId: string, groupId: string): MemoDragProps => ({
      draggable: true,
      onDragStart: (e: React.DragEvent) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(MEMO_DRAG_MIME, groupId);
        const next: DraggedMemo = { listId, cell, groupId };
        draggedRef.current = next;
        setDragged(next);
      },
      onDragEnd: end,
    }),
    cellProps: (cell: number) => ({
      onDragOverCapture: (e: React.DragEvent) => {
        if (draggedRef.current === null) return;
        e.stopPropagation();
        const next = targetOf(e, cell);
        if (next !== null) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        }
        setHover((now) => (sameHover(now, next) ? now : next));
      },
      onDropCapture: (e: React.DragEvent) => {
        const from = draggedRef.current;
        if (from === null) return;
        const toList = cellLists[cell] ?? null;
        if (toList === null) {
          end();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const target = targetOf(e, cell);
        end();
        if (target === null) return;
        if (target.kind === "line") {
          moveMemoRow(toList, { window: null, cell, ids: toList.groups.map((g) => g.id) }, collapsed, from.groupId, target.before);
        } else if (from.cell === target.cell) {
          const undo = removalUndo(useWatchlistStore.getState().editWithUndo(toList.id, (l) => moveGroupBefore(l, from.groupId, target.before)));
          if (undo) useSelectionStore.getState().showToast("메모를 옮겼습니다", undo);
        } else {
          moveMemoAcrossListsAction(from.listId, from.groupId, toList.id, target.before);
        }
      },
      onDragLeave: (e: React.DragEvent) => {
        if (draggedRef.current === null || e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setHover((now) => (now?.cell === cell ? null : now));
      },
    }),
    isOverCell: (cell: number) => hover?.kind === "section" && hover.cell === cell && hover.before === null,
    isOverEnd: (cell: number) => hover?.kind === "line" && hover.cell === cell && hover.before === null,
    isBeforeMemo: (listId: string, groupId: string) =>
      hover !== null && hover.listId === listId && (hover.kind === "section" ? hover.before === groupId : hover.before?.groupId === groupId && hover.before.code === null),
    isBeforeRow: (listId: string, groupId: string, code: SymbolCode) =>
      hover?.kind === "line" && hover.listId === listId && hover.before?.groupId === groupId && hover.before.code === code,
  };
}
