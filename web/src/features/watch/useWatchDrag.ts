import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import { toward } from "../../lib/josa";
import { type DropRefusal, dropRow, type DropTarget, type WatchRowRef } from "../../lib/watchlist";
import { hasDraggedSymbol, readDraggedSymbol, type SymbolDragPayload, useSymbolDragStore } from "../../stores/symbolDrag";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { putSymbolWithToast, setCollapsed } from "./groupActions";
import { dropRowAcrossListsAction } from "./listActions";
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

export interface DraggedWatchRow {
  readonly listId: string;
  readonly cell: number;
  readonly row: WatchRowRef;
}

type WatchHover =
  | { readonly mode: "internal"; readonly listId: string; readonly cell: number; readonly target: DropTarget; readonly how: "move" | "copy"; readonly tailCell?: number; readonly memo?: string }
  | { readonly mode: "external"; readonly listId: string; readonly cell: number; readonly target: DropTarget; readonly fromStore: boolean; readonly tailCell?: number; readonly memo?: string; readonly fromArea?: boolean };

function sameHover(a: WatchHover | null, b: WatchHover): boolean {
  if (a === null || a.mode !== b.mode || a.listId !== b.listId || a.cell !== b.cell) return false;
  if (a.mode === "internal" && b.mode === "internal") {
    return a.how === b.how && a.target.groupId === b.target.groupId && a.target.before === b.target.before && a.tailCell === b.tailCell && a.memo === b.memo;
  }
  if (a.mode === "external" && b.mode === "external") {
    return a.fromStore === b.fromStore && a.target.groupId === b.target.groupId && a.target.before === b.target.before && a.tailCell === b.tailCell && a.memo === b.memo && a.fromArea === b.fromArea;
  }
  return false;
}

type DropVerdict = { readonly ok: true } | { readonly ok: false; readonly refusal: DropRefusal };

function checkInternalDrop(
  from: DraggedWatchRow,
  fromList: Watchlist | null,
  toList: Watchlist | null,
  target: DropTarget,
  how: "move" | "copy",
): DropVerdict {
  if (fromList === null || toList === null) return { ok: false, refusal: "missing" };
  if (from.listId === toList.id) {
    if (from.row.groupId === target.groupId) return { ok: true };
    const result = dropRow(fromList, from.row, target, how);
    return "list" in result ? { ok: true } : { ok: false, refusal: result.refusal };
  }
  const group = toList.groups.find((candidate) => candidate.id === target.groupId);
  if (group === undefined) return { ok: false, refusal: "missing" };
  if (group.symbols.includes(from.row.code)) return { ok: false, refusal: "already-in-group" };
  return { ok: true };
}

interface UseWatchDragOptions {
  readonly cellLists: readonly (Watchlist | null)[];
  readonly sender: WindowId | null;
  readonly edge: EdgeScroll;
  readonly onFocusRow: (row: WatchRowRef) => void;
}

interface DragHandlersRef {
  hoverOver(e: React.DragEvent, listId: string, target: DropTarget): void;
  dropOn(e: React.DragEvent, listId: string, target: DropTarget, sameSectionIndex: number | null): void;
  start(listId: string, row: WatchRowRef): void;
  end(): void;
}

export function useWatchDrag({ cellLists, sender, edge, onFocusRow }: UseWatchDragOptions) {
  const [hover, setHover] = useState<WatchHover | null>(null);
  const [dragged, setDragged] = useState<DraggedWatchRow | null>(null);
  const draggedRef = useRef<DraggedWatchRow | null>(null);
  const externalPayload = useSymbolDragStore((s) => (s.payload !== null && s.payload.sourceWindow !== sender ? s.payload : null));
  const isExternalStale = hover !== null && hover.mode === "external" && hover.fromStore && externalPayload === null;
  const activeHover: WatchHover | null =
    hover === null
      ? null
      : hover.mode === "internal"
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

  const listAt = (listId: string): { readonly list: Watchlist; readonly cell: number } | null => {
    for (let cell = 0; cell < cellLists.length; cell += 1) {
      const candidate = cellLists[cell] ?? null;
      if (candidate !== null && candidate.id === listId) return { list: candidate, cell };
    }
    return null;
  };

  const setNextHover = (next: WatchHover) => {
    setHover((now) => (sameHover(now, next) ? now : next));
  };

  const startDrag = (listId: string, row: WatchRowRef) => {
    const owner = listAt(listId);
    if (owner === null) return;
    const next: DraggedWatchRow = { listId, cell: owner.cell, row };
    draggedRef.current = next;
    setDragged(next);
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

  const hoverExternal = (e: React.DragEvent, next: Extract<WatchHover, { mode: "external" }>) => {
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

  const dropExternalSection = (e: React.DragEvent, toList: Watchlist, groupId: string, before: SymbolCode | null) => {
    finishExternalDrop(e, (payload) => {
      const outcome = putSymbolWithToast(toList, payload, groupId, before);
      if (outcome === "added" || outcome === "joined") setCollapsed(groupId, false);
    });
  };

  const placeNameOf = (toList: Watchlist, toCell: number, groupId: string): string | null => {
    const name = toList.groups.find((g) => g.id === groupId)?.name ?? "";
    if (name !== "") return name;
    if (dragged !== null && dragged.listId !== toList.id) return toList.name || `칸 ${toCell + 1}`;
    return null;
  };

  const howFor = (e: React.DragEvent, from: DraggedWatchRow, toListId: string, targetGroupId: string): "move" | "copy" => {
    if (from.listId === toListId) {
      if (from.row.groupId === targetGroupId) return "move";
      return copyKeyHeld(e) ? "copy" : "move";
    }
    return e.shiftKey ? "move" : "copy";
  };

  const hoverOver = (e: React.DragEvent, listId: string, target: DropTarget, memo?: string) => {
    const owner = listAt(listId);
    if (owner === null) return;
    if (isExternalSymbolDrag(e)) {
      hoverExternal(e, { mode: "external", listId, cell: owner.cell, target, fromStore: externalFromStore(), memo });
      return;
    }
    if (dragged === null) return;
    e.stopPropagation();
    const fromOwner = listAt(dragged.listId);
    const how = howFor(e, dragged, listId, target.groupId);
    const verdict = checkInternalDrop(dragged, fromOwner?.list ?? null, owner.list, target, how);
    const sameGroup = dragged.listId === listId && dragged.row.groupId === target.groupId;
    if (!verdict.ok) {
      e.dataTransfer.dropEffect = "none";
    } else if (!sameGroup || target.before !== null || memo !== undefined) {
      e.preventDefault();
      e.dataTransfer.dropEffect = how;
    } else {
      setHover(null);
      return;
    }
    setNextHover({ mode: "internal", listId, cell: owner.cell, target, how, memo });
  };

  const dropOn = (e: React.DragEvent, listId: string, target: DropTarget, sameSectionIndex: number | null) => {
    edge.stop();
    const owner = listAt(listId);
    if (owner === null) {
      if (dragged !== null) endDrag();
      return;
    }
    if (isExternalSymbolDrag(e)) {
      dropExternalSection(e, owner.list, target.groupId, target.before);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const store = useWatchlistStore.getState();
    const current = dragged;
    if (current !== null) {
      const fromOwner = listAt(current.listId);
      if (current.listId === listId) {
        if (current.row.groupId === target.groupId) {
          if (sameSectionIndex !== null) store.move(listId, current.row, sameSectionIndex);
        } else {
          const how = howFor(e, current, listId, target.groupId);
          if (fromOwner !== null && "list" in dropRow(fromOwner.list, current.row, target, how)) {
            const name = useSymbolDragStore.getState().payload?.name ?? current.row.code;
            const place = placeNameOf(owner.list, owner.cell, target.groupId);
            const undo = removalUndo(store.dropRow(listId, current.row, target, how));
            setCollapsed(target.groupId, false);
            useSelectionStore.getState().showToast(`${how === "copy" ? "복사했습니다" : "옮겼습니다"}: ${name}${place === null ? "" : ` → ${place}`}`, undo ?? undefined);
            onFocusRow({ code: current.row.code, groupId: target.groupId });
          }
        }
      } else {
        const how = howFor(e, current, listId, target.groupId);
        const name = useSymbolDragStore.getState().payload?.name ?? current.row.code;
        if (dropRowAcrossListsAction(current.listId, current.row, listId, target.groupId, target.before, how, name)) {
          setCollapsed(target.groupId, false);
          onFocusRow({ code: current.row.code, groupId: target.groupId });
        }
      }
    }
    endDrag();
  };

  const latest = useRef<DragHandlersRef>(null as unknown as DragHandlersRef);
  useLayoutEffect(() => {
    latest.current = { hoverOver, dropOn, start: startDrag, end: endDrag };
  });

  const rowDrag = useMemo<RowDrag>(() => ({
    start: (listId, row) => latest.current.start(listId, row),
    over: (e, listId, row) => latest.current.hoverOver(e, listId, { groupId: row.groupId, before: row.code }),
    drop: (e, listId, row, index) => latest.current.dropOn(e, listId, { groupId: row.groupId, before: row.code }, index),
    end: () => latest.current.end(),
  }), []);

  const internalHover = activeHover?.mode === "internal" ? activeHover : null;
  const externalHover = activeHover?.mode === "external" ? activeHover : null;
  const hoverOwner = internalHover === null ? null : listAt(internalHover.listId);
  const fromOwner = dragged === null ? null : listAt(dragged.listId);
  const hoverVerdict = internalHover === null || dragged === null
    ? null
    : checkInternalDrop(dragged, fromOwner?.list ?? null, hoverOwner?.list ?? null, internalHover.target, internalHover.how);

  const dropVerb = ((): string | null => {
    if (dragged === null || internalHover === null || hoverVerdict === null || hoverOwner === null) return null;
    const { listId, target, how } = internalHover;
    if (dragged.listId === listId && target.groupId === dragged.row.groupId) {
      return target.before === dragged.row.code ? null : "순서 바꾸기";
    }
    const place = placeNameOf(hoverOwner.list, hoverOwner.cell, target.groupId) ?? "여기";
    if (!hoverVerdict.ok) return hoverVerdict.refusal === "already-in-group" ? `${place}에 이미 있음` : null;
    return how === "copy" ? `${place}에 복사` : `${toward(place)} 옮김`;
  })();
  useEffect(() => useSymbolDragStore.getState().setVerb(dropVerb), [dropVerb]);

  const externalAlreadyIn = (listId: string, groupId: string): boolean => {
    if (externalPayload === null) return false;
    const owner = listAt(listId);
    return owner?.list.groups.some((g) => g.id === groupId && g.symbols.includes(externalPayload.code)) ?? false;
  };

  const headTarget = (e: React.DragEvent, list: Watchlist, groupId: string): DropTarget => {
    const ids = list.groups.map((g) => g.id);
    const above = ids[ids.indexOf(groupId) - 1];
    const rect = e.currentTarget.getBoundingClientRect();
    if (above !== undefined && e.clientY < rect.top + rect.height / 2) return { groupId: above, before: null };
    return { groupId, before: list.groups.find((g) => g.id === groupId)?.symbols[0] ?? null };
  };

  const dropOnHead = (e: React.DragEvent, list: Watchlist, groupId: string) => {
    const target = headTarget(e, list, groupId);
    const length = list.groups.find((g) => g.id === target.groupId)?.symbols.length ?? 0;
    dropOn(e, list.id, target, target.before === null ? Math.max(0, length - 1) : 0);
  };

  const headDrop = (list: Watchlist, groupId: string): HeadDrop => {
    if (externalHover !== null && externalHover.listId === list.id && (externalHover.memo ?? groupId) === groupId && externalHover.target.groupId === groupId) {
      const already = externalAlreadyIn(list.id, groupId);
      return {
        state: "accept",
        note: already ? { text: "이미 있음", tone: "muted" } : { text: "추가", tone: "accent" },
        over: (e) => hoverOver(e, list.id, headTarget(e, list, groupId), groupId),
        leave: () => {},
        drop: (e) => dropOnHead(e, list, groupId),
      };
    }
    const sameGroup = dragged !== null && dragged.listId === list.id && dragged.row.groupId === groupId;
    const mine = internalHover !== null && internalHover.listId === list.id && (internalHover.memo ?? groupId) === groupId && internalHover.target.groupId === groupId && hoverVerdict !== null && !sameGroup ? internalHover : null;
    const refusal = mine !== null && hoverVerdict !== null && !hoverVerdict.ok ? hoverVerdict.refusal : null;
    const refusalText = refusal === null ? null : REFUSAL_NOTE[refusal] ?? null;
    const accepts = mine?.memo === groupId && refusal === null;
    return {
      state: refusal !== null ? "refuse" : accepts ? "accept" : "idle",
      note: refusalText === null ? null : { text: refusalText, tone: "danger" },
      over: (e) => hoverOver(e, list.id, headTarget(e, list, groupId), groupId),
      leave: (e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHover((now) => (now !== null && now.mode === "internal" && now.listId === list.id && now.memo === groupId ? null : now));
        }
      },
      drop: (e) => dropOnHead(e, list, groupId),
    };
  };

  const isDropAboveMemo = (listId: string, groupId: string): boolean => {
    const over = internalHover ?? externalHover;
    if (over === null || over.listId !== listId || over.memo !== groupId || over.target.groupId === groupId) return false;
    if (internalHover === null) return !externalAlreadyIn(listId, over.target.groupId);
    const sameGroup = dragged !== null && dragged.listId === listId && dragged.row.groupId === over.target.groupId;
    return sameGroup || (hoverVerdict !== null && hoverVerdict.ok);
  };

  const isRowDropBefore = (listId: string, sectionId: string, code: SymbolCode): boolean => {
    const internalHere = internalHover !== null && internalHover.listId === listId && internalHover.target.groupId === sectionId && internalHover.target.before === code;
    if (dragged !== null && dragged.listId === listId && dragged.row.groupId === sectionId) return internalHere;
    const internalJoins = internalHere && hoverVerdict !== null && hoverVerdict.ok;
    const externalJoins =
      externalHover !== null
      && externalHover.listId === listId
      && externalHover.target.groupId === sectionId
      && externalHover.target.before === code
      && !externalAlreadyIn(listId, sectionId);
    return internalJoins || externalJoins;
  };

  const sectionDropProps = (cell: number, list: Watchlist, groupId: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (isExternalSymbolDrag(e)) {
        hoverExternal(e, { mode: "external", listId: list.id, cell, target: { groupId, before: null }, fromStore: externalFromStore() });
      }
    },
    onDrop: (e: React.DragEvent) => {
      if (isExternalSymbolDrag(e)) dropExternalSection(e, list, groupId, null);
    },
  });

  const tailDropProps = (tailCell: number, list: Watchlist, groupId: string, sectionLength: number) => ({
    onDragOver: (e: React.DragEvent) => {
      if (isExternalSymbolDrag(e)) {
        hoverExternal(e, { mode: "external", listId: list.id, cell: tailCell, target: { groupId, before: null }, fromStore: externalFromStore(), tailCell });
        return;
      }
      if (dragged === null) return;
      e.stopPropagation();
      const target: DropTarget = { groupId, before: null };
      if (dragged.listId === list.id && dragged.row.groupId === groupId) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setNextHover({ mode: "internal", listId: list.id, cell: tailCell, target, how: "move", tailCell });
        return;
      }
      const how = howFor(e, dragged, list.id, groupId);
      const verdict = checkInternalDrop(dragged, fromOwner?.list ?? null, list, target, how);
      if (!verdict.ok) e.dataTransfer.dropEffect = "none";
      else {
        e.preventDefault();
        e.dataTransfer.dropEffect = how;
      }
      setNextHover({ mode: "internal", listId: list.id, cell: tailCell, target, how, tailCell });
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setHover((now) => (now !== null && now.tailCell === tailCell ? null : now));
      }
    },
    onDrop: (e: React.DragEvent) => {
      edge.stop();
      if (isExternalSymbolDrag(e)) {
        dropExternalSection(e, list, groupId, null);
        return;
      }
      if (dragged === null) return;
      const sameSectionIndex = dragged.listId === list.id && dragged.row.groupId === groupId && sectionLength > 0 ? sectionLength - 1 : null;
      dropOn(e, list.id, { groupId, before: null }, sameSectionIndex);
    },
  });

  const isTailDropActive = (tailCell: number): boolean => {
    if (externalHover !== null && externalHover.tailCell === tailCell) return true;
    if (internalHover !== null && internalHover.tailCell === tailCell && dragged !== null) {
      return (dragged.listId === internalHover.listId && dragged.row.groupId === internalHover.target.groupId)
        || (hoverVerdict !== null && hoverVerdict.ok);
    }
    return false;
  };

  const areaDropProps = (fallbackList: Watchlist | null) => {
    const fallbackGroupId = fallbackList?.groups.at(-1)?.id ?? null;
    return {
      onDragOver: (e: React.DragEvent) => {
        if (fallbackList !== null && fallbackGroupId !== null && isExternalSymbolDrag(e)) {
          hoverExternal(e, { mode: "external", listId: fallbackList.id, cell: 0, target: { groupId: fallbackGroupId, before: null }, fromStore: externalFromStore(), fromArea: true });
        }
      },
      onDrop: (e: React.DragEvent) => {
        if (fallbackList !== null && fallbackGroupId !== null && isExternalSymbolDrag(e)) {
          dropExternalSection(e, fallbackList, fallbackGroupId, null);
        }
      },
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          edge.stop();
          setHover(null);
        }
      },
    };
  };

  const leaveScroller = () => setHover((now) => (now !== null && now.mode === "internal" ? null : now));

  return {
    carriesSymbol: (e: React.DragEvent): boolean => draggedRef.current !== null || dragged !== null || isExternalSymbolDrag(e),
    dragged,
    rowDrag,
    headDrop,
    isRowDropBefore,
    isDropAboveMemo,
    isSectionDropActive: (listId: string, groupId: string) =>
      externalHover !== null && externalHover.listId === listId && externalHover.target.groupId === groupId && externalHover.tailCell === undefined,
    isListDropActive: () => externalHover !== null && externalHover.fromArea === true && externalHover.tailCell === undefined,
    isTailDropActive,
    sectionDropProps,
    tailDropProps,
    areaDropProps,
    leaveScroller,
  };
}
