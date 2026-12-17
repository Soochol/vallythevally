import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import type { WatchPlacement } from "../../layout/windows/watchGrid";
import { toward } from "../../lib/josa";
import { addMemo, type DropRefusal, dropRow, type DropTarget, MAX_WATCH_GROUPS, type WatchRowRef } from "../../lib/watchlist";
import { hasDraggedSymbol, readDraggedSymbol, type SymbolDragPayload, useSymbolDragStore } from "../../stores/symbolDrag";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { putSymbolInNewMemo, putSymbolWithToast, setCollapsed } from "./groupActions";
import { removalUndo } from "./removalUndo";
import type { EdgeScroll } from "./useEdgeScroll";
import type { RowDrag } from "./WatchRow";

const COPY_KEY_IS_OPTION = /Mac|iPhone|iPad/.test(navigator.platform);
const copyKeyHeld = (e: React.DragEvent) => (COPY_KEY_IS_OPTION ? e.altKey : e.ctrlKey);

const REFUSAL_NOTE: Partial<Record<DropRefusal, string>> = { "already-in-group": "이미 있음" };

export type DropNoteTone = "danger" | "accent" | "muted";

export interface HeadDrop {
  readonly state: "idle" | "accept" | "refuse";
  readonly note: { readonly text: string; readonly tone: DropNoteTone } | null;
  over(e: React.DragEvent): void;
  leave(e: React.DragEvent): void;
  drop(e: React.DragEvent): void;
}

export type EmptySlotOver = "move" | "copy" | "add";

export interface EmptySlotProps {
  full: boolean;
  over: EmptySlotOver | null;
  dragOver(e: React.DragEvent): void;
  dragLeave(e: React.DragEvent): void;
  drop(e: React.DragEvent): void;
}

type WatchHover =
  | { readonly mode: "internal"; readonly target: DropTarget; readonly how: "move" | "copy"; readonly tailCell?: number; readonly memo?: string }
  | { readonly mode: "internal-slot"; readonly how: "move" | "copy"; readonly cell: number }
  | { readonly mode: "external"; readonly target: DropTarget; readonly fromStore: boolean; readonly tailCell?: number; readonly memo?: string; readonly fromArea?: boolean }
  | { readonly mode: "external-slot"; readonly fromStore: boolean; readonly cell: number };

function sameHover(a: WatchHover | null, b: WatchHover): boolean {
  if (a === null || a.mode !== b.mode) return false;
  if (a.mode === "internal" && b.mode === "internal") {
    return a.how === b.how && a.target.groupId === b.target.groupId && a.target.before === b.target.before && a.tailCell === b.tailCell && a.memo === b.memo;
  }
  if (a.mode === "internal-slot" && b.mode === "internal-slot") return a.how === b.how && a.cell === b.cell;
  if (a.mode === "external" && b.mode === "external") {
    return a.fromStore === b.fromStore && a.target.groupId === b.target.groupId && a.target.before === b.target.before && a.tailCell === b.tailCell && a.memo === b.memo && a.fromArea === b.fromArea;
  }
  if (a.mode === "external-slot" && b.mode === "external-slot") return a.fromStore === b.fromStore && a.cell === b.cell;
  return false;
}

interface UseWatchDragOptions {
  readonly list: Watchlist;
  readonly cells: WatchPlacement;
  readonly sender: WindowId | null;
  readonly edge: EdgeScroll;
  readonly placeNew: (id: string, cell: number) => void;
  readonly onFocusRow: (row: WatchRowRef) => void;
}

interface DragHandlersRef {
  list: Watchlist;
  hoverOver(e: React.DragEvent, target: DropTarget): void;
  dropOn(e: React.DragEvent, target: DropTarget, sameSectionIndex: number | null): void;
  start(row: WatchRowRef): void;
  end(): void;
}

export function useWatchDrag({ list, cells, sender, edge, placeNew, onFocusRow }: UseWatchDragOptions) {
  const [hover, setHover] = useState<WatchHover | null>(null);
  const [dragged, setDragged] = useState<WatchRowRef | null>(null);
  const draggedRef = useRef<WatchRowRef | null>(null);
  const externalPayload = useSymbolDragStore((s) => (s.payload !== null && s.payload.sourceWindow !== sender ? s.payload : null));
  const isExternalStale =
    hover !== null && (hover.mode === "external" || hover.mode === "external-slot") && hover.fromStore && externalPayload === null;
  const activeHover: WatchHover | null =
    hover === null
      ? null
      : hover.mode === "internal" || hover.mode === "internal-slot"
        ? (dragged === null ? null : hover)
        : isExternalStale
          ? null
          : hover;

  useEffect(() => {
    if (isExternalStale) {
      edge.stop();
      setHover(null);
    }
  }, [edge, isExternalStale]);

  const setNextHover = (next: WatchHover) => {
    setHover((now) => (sameHover(now, next) ? now : next));
  };

  const startDrag = (row: WatchRowRef) => {
    draggedRef.current = row;
    setDragged(row);
    setHover(null);
  };

  const endDrag = () => {
    edge.stop();
    draggedRef.current = null;
    setDragged(null);
    setHover(null);
    useSymbolDragStore.getState().end();
  };

  const isExternalSymbolDrag = (e: React.DragEvent): boolean =>
    draggedRef.current === null && dragged === null && hasDraggedSymbol(e.dataTransfer);

  const externalFromStore = (): boolean => {
    const payload = useSymbolDragStore.getState().payload;
    return payload !== null && payload.sourceWindow !== sender;
  };

  const hoverExternal = (e: React.DragEvent, next: Extract<WatchHover, { mode: "external" | "external-slot" }>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    if (useSymbolDragStore.getState().target !== null) useSymbolDragStore.getState().setTarget(null);
    setNextHover(next);
  };

  const finishExternalDrop = (e: React.DragEvent, apply: (payload: SymbolDragPayload) => void) => {
    edge.stop();
    const payload = readDraggedSymbol(e.dataTransfer);
    if (!payload) return;
    e.preventDefault();
    e.stopPropagation();
    apply(payload);
    setHover(null);
    useSymbolDragStore.getState().end();
  };

  const slotFull = list.groups.length >= MAX_WATCH_GROUPS;

  const dropExternalSection = (e: React.DragEvent, groupId: string, before: SymbolCode | null) => {
    finishExternalDrop(e, (payload) => {
      const outcome = putSymbolWithToast(list, payload, groupId, before);
      if (outcome === "added" || outcome === "joined") setCollapsed(groupId, false);
    });
  };

  const dropExternalNewGroup = (e: React.DragEvent, cell: number) => {
    finishExternalDrop(e, (payload) => {
      if (slotFull) return;
      const id = putSymbolInNewMemo(list, payload);
      if (id !== null) placeNew(id, cell);
    });
  };

  const cellOf = (groupId: string): number => cells.findIndex((groupIds) => groupIds.includes(groupId));
  const placeNameOf = (groupId: string): string | null => {
    const name = list.groups.find((g) => g.id === groupId)?.name ?? "";
    if (name !== "") return name;
    const cell = cellOf(groupId);
    return dragged !== null && cell !== cellOf(dragged.groupId) ? `칸 ${cell + 1}` : null;
  };
  const howInto = (e: React.DragEvent, cell: number): "move" | "copy" => {
    if (dragged === null) return "move";
    const copies = cellOf(dragged.groupId) === cell ? copyKeyHeld(e) : !e.shiftKey;
    return copies ? "copy" : "move";
  };
  const howFor = (e: React.DragEvent, target: DropTarget): "move" | "copy" =>
    dragged?.groupId === target.groupId ? "move" : howInto(e, cellOf(target.groupId));

  const hoverOver = (e: React.DragEvent, target: DropTarget, memo?: string) => {
    if (isExternalSymbolDrag(e)) {
      hoverExternal(e, { mode: "external", target, fromStore: externalFromStore(), memo });
      return;
    }
    if (dragged === null) return;
    e.stopPropagation();
    const how = howFor(e, target);
    const refused = dragged.groupId !== target.groupId && "refusal" in dropRow(list, dragged, target, how);
    if (refused) e.dataTransfer.dropEffect = "none";
    else if (dragged.groupId !== target.groupId || target.before !== null || memo !== undefined) {
      e.preventDefault();
      e.dataTransfer.dropEffect = how;
    } else {
      setHover(null);
      return;
    }
    setNextHover({ mode: "internal", target, how, memo });
  };

  const dropOn = (e: React.DragEvent, target: DropTarget, sameSectionIndex: number | null) => {
    edge.stop();
    if (isExternalSymbolDrag(e)) {
      dropExternalSection(e, target.groupId, target.before);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const store = useWatchlistStore.getState();
    if (dragged !== null && dragged.groupId === target.groupId) {
      if (sameSectionIndex !== null) store.move(list.id, dragged, sameSectionIndex);
    } else if (dragged !== null) {
      const how = howFor(e, target);
      if ("list" in dropRow(list, dragged, target, how)) {
        const name = useSymbolDragStore.getState().payload?.name ?? dragged.code;
        const place = placeNameOf(target.groupId);
        const undo = removalUndo(store.dropRow(list.id, dragged, target, how));
        setCollapsed(target.groupId, false);
        useSelectionStore.getState().showToast(`${how === "copy" ? "복사했습니다" : "옮겼습니다"}: ${name}${place === null ? "" : ` → ${place}`}`, undo ?? undefined);
        onFocusRow({ code: dragged.code, groupId: target.groupId });
      }
    }
    endDrag();
  };

  const latest = useRef<DragHandlersRef>(null as unknown as DragHandlersRef);
  useLayoutEffect(() => {
    latest.current = { list, hoverOver, dropOn, start: startDrag, end: endDrag };
  });

  const rowDrag = useMemo<RowDrag>(() => ({
    start: (row) => latest.current.start(row),
    over: (e, row) => latest.current.hoverOver(e, { groupId: row.groupId, before: row.code }),
    drop: (e, row, index) => latest.current.dropOn(e, { groupId: row.groupId, before: row.code }, index),
    end: () => latest.current.end(),
  }), []);

  const slotOver = (cell: number): EmptySlotOver | null => {
    if (slotFull) return null;
    if (activeHover?.mode === "internal-slot" && activeHover.cell === cell) return activeHover.how;
    return activeHover?.mode === "external-slot" && activeHover.cell === cell ? "add" : null;
  };

  const emptySlot = (cell: number): EmptySlotProps => ({
    full: slotFull,
    over: slotOver(cell),
    dragOver: (e) => {
      if (isExternalSymbolDrag(e)) {
        e.stopPropagation();
        if (slotFull) {
          e.dataTransfer.dropEffect = "none";
          setHover(null);
          return;
        }
        hoverExternal(e, { mode: "external-slot", fromStore: externalFromStore(), cell });
        return;
      }
      if (dragged === null) return;
      if (slotFull) {
        setHover(null);
        e.dataTransfer.dropEffect = "none";
        return;
      }
      e.preventDefault();
      const how = howInto(e, cell);
      e.dataTransfer.dropEffect = how;
      setNextHover({ mode: "internal-slot", how, cell });
    },
    dragLeave: (e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setHover((now) => (now !== null && (now.mode === "internal-slot" || now.mode === "external-slot") ? null : now));
      }
    },
    drop: (e) => {
      if (isExternalSymbolDrag(e)) {
        dropExternalNewGroup(e, cell);
        return;
      }
      e.preventDefault();
      if (dragged !== null && !slotFull) {
        const id = crypto.randomUUID();
        const store = useWatchlistStore.getState();
        const undo = howInto(e, cell) === "copy"
          ? store.editWithUndo(list.id, (l) => addMemo(l, id, null, [dragged.code]))
          : store.moveToNewMemo(list.id, dragged, id);
        if (undo !== null) {
          placeNew(id, cell);
          onFocusRow({ code: dragged.code, groupId: id });
        }
      }
      endDrag();
    },
  });

  const internalHover = activeHover?.mode === "internal" ? activeHover : null;
  const externalHover = activeHover?.mode === "external" ? activeHover : null;
  const hoverVerdict = internalHover === null || dragged === null ? null : dropRow(list, dragged, internalHover.target, internalHover.how);

  const dropVerb = ((): string | null => {
    if (dragged === null) return null;
    if (activeHover?.mode === "internal-slot") return activeHover.how === "copy" ? `칸 ${activeHover.cell + 1}에 복사` : `${toward(`칸 ${activeHover.cell + 1}`)} 옮김`;
    if (internalHover === null || hoverVerdict === null) return null;
    const { target, how } = internalHover;
    if (target.groupId === dragged.groupId) return target.before === dragged.code ? null : "순서 바꾸기";
    const place = placeNameOf(target.groupId) ?? "여기";
    if ("refusal" in hoverVerdict) return hoverVerdict.refusal === "already-in-group" ? `${place}에 이미 있음` : null;
    return how === "copy" ? `${place}에 복사` : `${toward(place)} 옮김`;
  })();
  useEffect(() => useSymbolDragStore.getState().setVerb(dropVerb), [dropVerb]);

  const externalAlreadyIn = (groupId: string): boolean => {
    if (externalPayload === null) return false;
    return list.groups.some((g) => g.id === groupId && g.symbols.includes(externalPayload.code));
  };

  const headTarget = (e: React.DragEvent, groupId: string): DropTarget => {
    const ids = cells.find((groupIds) => groupIds.includes(groupId)) ?? [];
    const above = ids[ids.indexOf(groupId) - 1];
    const rect = e.currentTarget.getBoundingClientRect();
    if (above !== undefined && e.clientY < rect.top + rect.height / 2) return { groupId: above, before: null };
    return { groupId, before: list.groups.find((g) => g.id === groupId)?.symbols[0] ?? null };
  };

  const dropOnHead = (e: React.DragEvent, groupId: string) => {
    const target = headTarget(e, groupId);
    const length = list.groups.find((g) => g.id === target.groupId)?.symbols.length ?? 0;
    dropOn(e, target, target.before === null ? Math.max(0, length - 1) : 0);
  };

  const headDrop = (groupId: string): HeadDrop => {
    if (externalHover !== null && (externalHover.memo ?? groupId) === groupId && externalHover.target.groupId === groupId) {
      const already = externalAlreadyIn(groupId);
      return {
        state: "accept",
        note: already ? { text: "이미 있음", tone: "muted" } : { text: "추가", tone: "accent" },
        over: (e) => hoverOver(e, headTarget(e, groupId), groupId),
        leave: () => {},
        drop: (e) => dropOnHead(e, groupId),
      };
    }
    const mine = internalHover !== null && (internalHover.memo ?? groupId) === groupId && internalHover.target.groupId === groupId && hoverVerdict !== null && dragged?.groupId !== groupId ? internalHover : null;
    const refusal = mine !== null && hoverVerdict !== null && "refusal" in hoverVerdict ? hoverVerdict.refusal : null;
    const refusalText = refusal === null ? null : REFUSAL_NOTE[refusal] ?? null;
    const accepts = mine?.memo === groupId && refusal === null;
    return {
      state: refusal !== null ? "refuse" : accepts ? "accept" : "idle",
      note: refusalText === null ? null : { text: refusalText, tone: "danger" },
      over: (e) => hoverOver(e, headTarget(e, groupId), groupId),
      leave: (e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHover((now) => (now !== null && now.mode === "internal" && now.memo === groupId ? null : now));
        }
      },
      drop: (e) => dropOnHead(e, groupId),
    };
  };

  const isDropAboveMemo = (groupId: string): boolean => {
    const over = internalHover ?? externalHover;
    if (over === null || over.memo !== groupId || over.target.groupId === groupId) return false;
    if (internalHover === null) return !externalAlreadyIn(over.target.groupId);
    return dragged?.groupId === over.target.groupId || (hoverVerdict !== null && "list" in hoverVerdict);
  };

  const isRowDropBefore = (sectionId: string, code: SymbolCode): boolean => {
    const internalHere = internalHover !== null && internalHover.target.groupId === sectionId && internalHover.target.before === code;
    if (dragged !== null && dragged.groupId === sectionId) return internalHere;
    const internalJoins = internalHere && hoverVerdict !== null && "list" in hoverVerdict;
    const externalJoins =
      externalHover !== null
      && externalHover.target.groupId === sectionId
      && externalHover.target.before === code
      && !externalAlreadyIn(sectionId);
    return internalJoins || externalJoins;
  };

  const sectionDropProps = (groupId: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (isExternalSymbolDrag(e)) {
        hoverExternal(e, { mode: "external", target: { groupId, before: null }, fromStore: externalFromStore() });
      }
    },
    onDrop: (e: React.DragEvent) => {
      if (isExternalSymbolDrag(e)) dropExternalSection(e, groupId, null);
    },
  });

  const tailDropProps = (tailCell: number, groupId: string, sectionLength: number) => ({
    onDragOver: (e: React.DragEvent) => {
      if (isExternalSymbolDrag(e)) {
        hoverExternal(e, { mode: "external", target: { groupId, before: null }, fromStore: externalFromStore(), tailCell });
        return;
      }
      if (dragged === null) return;
      e.stopPropagation();
      const target: DropTarget = { groupId, before: null };
      if (dragged.groupId === groupId) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setNextHover({ mode: "internal", target, how: "move", tailCell });
        return;
      }
      const how = howFor(e, target);
      const refused = "refusal" in dropRow(list, dragged, target, how);
      if (refused) e.dataTransfer.dropEffect = "none";
      else {
        e.preventDefault();
        e.dataTransfer.dropEffect = how;
      }
      setNextHover({ mode: "internal", target, how, tailCell });
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setHover((now) => (now !== null && (now.mode === "internal" || now.mode === "external") && now.tailCell === tailCell ? null : now));
      }
    },
    onDrop: (e: React.DragEvent) => {
      edge.stop();
      if (isExternalSymbolDrag(e)) {
        dropExternalSection(e, groupId, null);
        return;
      }
      if (dragged === null) return;
      const sameSectionIndex = dragged.groupId === groupId && sectionLength > 0 ? sectionLength - 1 : null;
      dropOn(e, { groupId, before: null }, sameSectionIndex);
    },
  });

  const isTailDropActive = (tailCell: number): boolean => {
    if (externalHover !== null && externalHover.tailCell === tailCell) return true;
    if (internalHover !== null && internalHover.tailCell === tailCell && dragged !== null) {
      return dragged.groupId === internalHover.target.groupId || (hoverVerdict !== null && "list" in hoverVerdict);
    }
    return false;
  };

  const areaDropProps = (fallbackGroupId: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (fallbackGroupId !== null && isExternalSymbolDrag(e)) {
        hoverExternal(e, { mode: "external", target: { groupId: fallbackGroupId, before: null }, fromStore: externalFromStore(), fromArea: true });
      }
    },
    onDrop: (e: React.DragEvent) => {
      if (fallbackGroupId !== null && isExternalSymbolDrag(e)) dropExternalSection(e, fallbackGroupId, null);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        edge.stop();
        setHover(null);
      }
    },
  });

  const leaveScroller = () => setHover((now) => (now !== null && now.mode === "internal" ? null : now));

  return {
    carriesSymbol: (e: React.DragEvent): boolean => draggedRef.current !== null || dragged !== null || isExternalSymbolDrag(e),
    dragged,
    rowDrag,
    emptySlot,
    headDrop,
    isRowDropBefore,
    isDropAboveMemo,
    isSectionDropActive: (groupId: string) => externalHover !== null && externalHover.target.groupId === groupId && externalHover.tailCell === undefined,
    isListDropActive: () => externalHover !== null && externalHover.fromArea === true && externalHover.tailCell === undefined,
    isTailDropActive,
    sectionDropProps,
    tailDropProps,
    areaDropProps,
    leaveScroller,
  };
}
