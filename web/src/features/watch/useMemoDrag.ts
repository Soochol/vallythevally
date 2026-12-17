import { useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import type { WatchPlacement } from "../../layout/windows/watchGrid";
import { type MemoSpot, moveMemo, spotAfter } from "../../lib/watchlist";
import { moveMemoRow } from "./memoActions";
import type { MemoDragProps } from "./MemoRow";
import type { EdgeScroll } from "./useEdgeScroll";
import { moveWatchGroup } from "./watchGridActions";

const MEMO_DRAG_MIME = "application/x-vally-watch-group";

type MemoHover =
  | { readonly kind: "line"; readonly cell: number; readonly before: MemoSpot }
  | { readonly kind: "section"; readonly cell: number; readonly before: string | null };

function sameHover(a: MemoHover | null, b: MemoHover | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.cell !== b.cell) return false;
  if (a.kind === "section") return b.kind === "section" && a.before === b.before;
  return b.kind === "line" && a.before?.groupId === b.before?.groupId && a.before?.code === b.before?.code;
}

const overLowerHalf = (e: React.DragEvent, element: Element): boolean => {
  const rect = element.getBoundingClientRect();
  return e.clientY > rect.top + rect.height / 2;
};

interface UseMemoDragOptions {
  readonly sender: WindowId;
  readonly list: Watchlist;
  readonly cells: WatchPlacement;
  readonly collapsed: readonly string[];
  readonly edge: EdgeScroll;
}

function groupAfter(ids: readonly string[], id: string): string | null {
  return ids[ids.indexOf(id) + 1] ?? null;
}

export function useMemoDrag({ sender, list, cells, collapsed, edge }: UseMemoDragOptions) {
  const draggedRef = useRef<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [hover, setHover] = useState<MemoHover | null>(null);

  const end = () => {
    edge.stop();
    draggedRef.current = null;
    setDragged(null);
    setHover(null);
  };

  const lineOf = (e: React.DragEvent, ids: readonly string[]): MemoSpot => {
    const at = e.target instanceof Element ? e.target : null;
    const row = at?.closest<HTMLElement>("li[data-row]");
    const section = at?.closest<HTMLElement>("[data-watch-group]");
    if (!section) return null;
    const line: MemoSpot = { groupId: section.dataset.watchGroup!, code: row?.dataset.code ?? null };
    return overLowerHalf(e, row ?? section.querySelector("[data-memo-row]") ?? section) ? spotAfter(list, ids, collapsed, line) : line;
  };

  const targetOf = (e: React.DragEvent, cell: number): MemoHover | null => {
    const ids = cells[cell] ?? [];
    const moving = draggedRef.current;
    if (moving !== null && ids.includes(moving) && !collapsed.includes(moving)) {
      const before = lineOf(e, ids);
      return moveMemo(list, ids, collapsed, moving, before, "spare") === null ? null : { kind: "line", cell, before };
    }
    const section = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-watch-group]") : null;
    const over = section?.dataset.watchGroup;
    let before: string | null = null;
    if (section !== null && over !== undefined && ids.includes(over)) {
      before = overLowerHalf(e, section) ? groupAfter(ids, over) : over;
    }
    const id = draggedRef.current;
    const stays = id !== null && ids.includes(id) && (before === id || before === groupAfter(ids, id));
    return stays ? null : { kind: "section", cell, before };
  };

  return {
    dragged,
    isActive: () => draggedRef.current !== null,
    rowProps: (groupId: string): MemoDragProps => ({
      draggable: true,
      onDragStart: (e: React.DragEvent) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(MEMO_DRAG_MIME, groupId);
        draggedRef.current = groupId;
        setDragged(groupId);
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
        const id = draggedRef.current;
        if (id === null) return;
        e.preventDefault();
        e.stopPropagation();
        const target = targetOf(e, cell);
        const group = list.groups.find((g) => g.id === id);
        end();
        if (target === null || group === undefined) return;
        if (target.kind === "line") moveMemoRow(list, { window: sender, cell, ids: cells[cell] ?? [] }, collapsed, id, target.before);
        else moveWatchGroup(sender, list, group, target.cell, target.before);
      },
      onDragLeave: (e: React.DragEvent) => {
        if (draggedRef.current === null || e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setHover((now) => (now?.cell === cell ? null : now));
      },
    }),
    isOverCell: (cell: number) => hover?.kind === "section" && hover.cell === cell && hover.before === null,
    isOverEnd: (cell: number) => hover?.kind === "line" && hover.cell === cell && hover.before === null,
    isBeforeMemo: (groupId: string) =>
      hover?.kind === "section" ? hover.before === groupId : hover !== null && hover.before?.groupId === groupId && hover.before.code === null,
    isBeforeRow: (groupId: string, code: SymbolCode) => hover?.kind === "line" && hover.before?.groupId === groupId && hover.before.code === code,
  };
}
