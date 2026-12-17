import { useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import type { WatchPlacement } from "../../layout/windows/watchGrid";
import type { EdgeScroll } from "./useEdgeScroll";
import { moveWatchGroup } from "./watchGridActions";

const GROUP_DRAG_MIME = "application/x-vally-watch-group";

interface GroupHover {
  readonly cell: number;
  readonly before: string | null;
}

interface UseGroupDragOptions {
  readonly sender: WindowId;
  readonly list: Watchlist;
  readonly cells: WatchPlacement;
  readonly edge: EdgeScroll;
}

function groupAfter(ids: readonly string[], id: string): string | null {
  return ids[ids.indexOf(id) + 1] ?? null;
}

export function useGroupDrag({ sender, list, cells, edge }: UseGroupDragOptions) {
  const draggedRef = useRef<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [hover, setHover] = useState<GroupHover | null>(null);

  const end = () => {
    edge.stop();
    draggedRef.current = null;
    setDragged(null);
    setHover(null);
  };

  const targetOf = (e: React.DragEvent, cell: number): GroupHover | null => {
    const ids = cells[cell] ?? [];
    const section = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-watch-group]") : null;
    const over = section?.dataset.watchGroup;
    let before: string | null = null;
    if (section !== null && over !== undefined && ids.includes(over)) {
      const rect = section.getBoundingClientRect();
      before = e.clientY > rect.top + rect.height / 2 ? groupAfter(ids, over) : over;
    }
    const id = draggedRef.current;
    const stays = id !== null && ids.includes(id) && (before === id || before === groupAfter(ids, id));
    return stays ? null : { cell, before };
  };

  return {
    dragged,
    isActive: () => draggedRef.current !== null,
    headProps: (groupId: string) => ({
      draggable: true,
      onDragStart: (e: React.DragEvent) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(GROUP_DRAG_MIME, groupId);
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
        setHover((now) => (now?.cell === next?.cell && now?.before === next?.before ? now : next));
      },
      onDropCapture: (e: React.DragEvent) => {
        const id = draggedRef.current;
        if (id === null) return;
        e.preventDefault();
        e.stopPropagation();
        const target = targetOf(e, cell);
        const group = list.groups.find((g) => g.id === id);
        end();
        if (target !== null && group !== undefined) moveWatchGroup(sender, list, group, target.cell, target.before);
      },
      onDragLeave: (e: React.DragEvent) => {
        if (draggedRef.current === null || e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setHover((now) => (now?.cell === cell ? null : now));
      },
    }),
    isOverCell: (cell: number) => hover !== null && hover.cell === cell && hover.before === null,
    isDropBefore: (groupId: string) => hover !== null && hover.before === groupId,
  };
}
