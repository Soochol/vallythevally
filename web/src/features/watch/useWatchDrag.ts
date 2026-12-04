import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import { dropRow, type DropTarget, MAX_WATCH_GROUPS, type WatchRowRef } from "../../lib/watchlist";
import { hasDraggedSymbol, readDraggedSymbol, type SymbolDragPayload, useSymbolDragStore } from "../../stores/symbolDrag";
import { useWatchlistStore } from "../../stores/watchlist";
import type { WatchVariant } from "./columns";
import { type HeadDrop, REFUSAL_NOTE } from "./GroupHead";
import { type GroupNaming, putSymbolWithToast, setCollapsed, startGroup, startGroupByMove, startGroupWithSymbol } from "./groupActions";
import type { RowDrag } from "./WatchRow";

const COPY_KEY_IS_OPTION = /Mac|iPhone|iPad/.test(navigator.platform);
const copyKeyHeld = (e: React.DragEvent) => (COPY_KEY_IS_OPTION ? e.altKey : e.ctrlKey);
const EDGE_SCROLL_ZONE_PX = 24;
const EDGE_SCROLL_MAX_SPEED_PX = 14;

export type NewGroupSlotOver = "move" | "copy" | "add";

export interface NewGroupSlotProps {
  full: boolean;
  desktop: boolean;
  over: NewGroupSlotOver | null;
  create(): void;
  dragOver(e: React.DragEvent): void;
  dragLeave(e: React.DragEvent): void;
  drop(e: React.DragEvent): void;
}

type WatchHover =
  | { readonly mode: "internal"; readonly target: DropTarget; readonly how: "move" | "copy"; readonly tailKey?: string }
  | { readonly mode: "internal-slot"; readonly how: "move" | "copy" }
  | { readonly mode: "external"; readonly target: DropTarget; readonly fromStore: boolean; readonly tailKey?: string; readonly fromArea?: boolean }
  | { readonly mode: "external-slot"; readonly fromStore: boolean };

function sameHover(a: WatchHover | null, b: WatchHover): boolean {
  if (a === null || a.mode !== b.mode) return false;
  if (a.mode === "internal" && b.mode === "internal") {
    return a.how === b.how && a.target.groupId === b.target.groupId && a.target.before === b.target.before && a.tailKey === b.tailKey;
  }
  if (a.mode === "internal-slot" && b.mode === "internal-slot") return a.how === b.how;
  if (a.mode === "external" && b.mode === "external") {
    return a.fromStore === b.fromStore && a.target.groupId === b.target.groupId && a.target.before === b.target.before && a.tailKey === b.tailKey && a.fromArea === b.fromArea;
  }
  if (a.mode === "external-slot" && b.mode === "external-slot") return a.fromStore === b.fromStore;
  return false;
}

interface UseWatchDragOptions {
  readonly list: Watchlist;
  readonly variant: WatchVariant;
  readonly sender: WindowId | null;
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly onNaming: GroupNaming["onNaming"];
  readonly onFocusRow: (row: WatchRowRef) => void;
  readonly onClearSwipe: () => void;
}

interface DragHandlersRef {
  list: Watchlist;
  hoverOver(e: React.DragEvent, target: DropTarget): void;
  dropOn(e: React.DragEvent, target: DropTarget, sameSectionIndex: number | null): void;
  start(row: WatchRowRef): void;
  end(): void;
  pointerStart(e: React.PointerEvent<HTMLButtonElement>, row: WatchRowRef): void;
}

export function useWatchDrag({ list, variant, sender, scroller, onNaming, onFocusRow, onClearSwipe }: UseWatchDragOptions) {
  const [hover, setHover] = useState<WatchHover | null>(null);
  const [dragged, setDragged] = useState<WatchRowRef | null>(null);
  const draggedRef = useRef<WatchRowRef | null>(null);
  const edgeScrollRef = useRef<{ raf: number | null; velocity: number }>({ raf: null, velocity: 0 });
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

  const stopAutoScroll = () => {
    const state = edgeScrollRef.current;
    state.velocity = 0;
    if (state.raf !== null) {
      cancelAnimationFrame(state.raf);
      state.raf = null;
    }
  };

  const updateAutoScroll = (clientY: number) => {
    const box = scroller.current;
    if (!box || box.scrollHeight <= box.clientHeight) {
      stopAutoScroll();
      return;
    }
    const rect = box.getBoundingClientRect();
    let velocity = 0;
    if (clientY < rect.top + EDGE_SCROLL_ZONE_PX) {
      const ratio = Math.max(0.15, Math.min(1, (rect.top + EDGE_SCROLL_ZONE_PX - clientY) / EDGE_SCROLL_ZONE_PX));
      velocity = -Math.ceil(ratio * EDGE_SCROLL_MAX_SPEED_PX);
    } else if (clientY > rect.bottom - EDGE_SCROLL_ZONE_PX) {
      const ratio = Math.max(0.15, Math.min(1, (clientY - (rect.bottom - EDGE_SCROLL_ZONE_PX)) / EDGE_SCROLL_ZONE_PX));
      velocity = Math.ceil(ratio * EDGE_SCROLL_MAX_SPEED_PX);
    }
    if (velocity === 0) {
      stopAutoScroll();
      return;
    }
    edgeScrollRef.current.velocity = velocity;
    if (edgeScrollRef.current.raf === null) {
      const step = () => {
        const currentBox = scroller.current;
        const speed = edgeScrollRef.current.velocity;
        if (!currentBox || speed === 0) {
          edgeScrollRef.current.raf = null;
          return;
        }
        currentBox.scrollTop += speed;
        edgeScrollRef.current.raf = requestAnimationFrame(step);
      };
      edgeScrollRef.current.raf = requestAnimationFrame(step);
    }
  };

  useEffect(() => {
    if (isExternalStale) {
      stopAutoScroll();
      setHover(null);
    }
  }, [isExternalStale]);

  useEffect(() => () => {
    stopAutoScroll();
  }, []);

  const setNextHover = (next: WatchHover) => {
    setHover((now) => (sameHover(now, next) ? now : next));
  };

  const startDrag = (row: WatchRowRef) => {
    draggedRef.current = row;
    setDragged(row);
    setHover(null);
  };

  const endDrag = () => {
    stopAutoScroll();
    draggedRef.current = null;
    setDragged(null);
    setHover(null);
  };

  const isExternalSymbolDrag = (e: React.DragEvent): boolean =>
    variant === "desktop" && draggedRef.current === null && dragged === null && hasDraggedSymbol(e.dataTransfer);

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
    stopAutoScroll();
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

  const dropExternalNewGroup = (e: React.DragEvent) => {
    finishExternalDrop(e, (payload) => {
      if (!slotFull) startGroupWithSymbol(list, onNaming, payload.code);
    });
  };

  const howFor = (e: React.DragEvent, target: DropTarget): "move" | "copy" =>
    dragged !== null && dragged.groupId !== target.groupId && copyKeyHeld(e) ? "copy" : "move";

  const hoverOver = (e: React.DragEvent, target: DropTarget) => {
    if (isExternalSymbolDrag(e)) {
      hoverExternal(e, { mode: "external", target, fromStore: externalFromStore() });
      return;
    }
    if (dragged === null) return;
    e.stopPropagation();
    const how = howFor(e, target);
    const refused = dragged.groupId !== target.groupId && "refusal" in dropRow(list, dragged, target, how);
    if (refused) e.dataTransfer.dropEffect = "none";
    else if (dragged.groupId !== target.groupId || target.before !== null) {
      e.preventDefault();
      e.dataTransfer.dropEffect = how;
    } else {
      setHover(null);
      return;
    }
    setNextHover({ mode: "internal", target, how });
  };

  const dropOn = (e: React.DragEvent, target: DropTarget, sameSectionIndex: number | null) => {
    stopAutoScroll();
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
        store.dropRow(list.id, dragged, target, how);
        setCollapsed(target.groupId, false);
        onFocusRow({ code: dragged.code, groupId: target.groupId });
      }
    }
    endDrag();
  };

  const pointerStart = (e: React.PointerEvent<HTMLButtonElement>, row: WatchRowRef) => {
    if (e.button > 0) return;
    e.preventDefault();
    onClearSwipe();
    startDrag(row);
    const pointerId = e.pointerId;
    let raf: number | null = null;
    let lastY = e.clientY;
    let targetRef: { target: DropTarget; index: number | null } | null = null;

    const updateTarget = () => {
      raf = null;
      const box = scroller.current;
      if (!box) return;
      const items = box.querySelectorAll<HTMLLIElement>("li[data-row]");
      let hit: { target: DropTarget; index: number | null } | null = null;
      for (const item of items) {
        const rect = item.getBoundingClientRect();
        if (lastY >= rect.top && lastY <= rect.bottom) {
          const code = item.dataset.code;
          const groupId = item.dataset.groupId;
          const idx = Number(item.dataset.rowIndex);
          if (code && groupId) {
            hit = {
              target: { groupId, before: code },
              index: Number.isFinite(idx) ? idx : null,
            };
          }
          break;
        }
      }
      targetRef = hit;
      if (!hit) {
        setHover(null);
        return;
      }
      const currentList = latest.current.list;
      if (row.groupId !== hit.target.groupId && "refusal" in dropRow(currentList, row, hit.target, "move")) {
        setHover(null);
        return;
      }
      setNextHover({ mode: "internal", target: hit.target, how: "move" });
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      lastY = ev.clientY;
      if (raf === null) raf = requestAnimationFrame(updateTarget);
    };

    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      if (raf !== null) {
        cancelAnimationFrame(raf);
        if (ev.type === "pointerup") updateTarget();
      }
      if (ev.type === "pointerup" && targetRef !== null) {
        const currentList = latest.current.list;
        const store = useWatchlistStore.getState();
        const { target, index: targetIndex } = targetRef;
        if (row.groupId === target.groupId) {
          if (targetIndex !== null) store.move(currentList.id, row, targetIndex);
        } else if ("list" in dropRow(currentList, row, target, "move")) {
          store.dropRow(currentList.id, row, target, "move");
          setCollapsed(target.groupId, false);
        }
      }
      endDrag();
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const latest = useRef<DragHandlersRef>(null as unknown as DragHandlersRef);
  useLayoutEffect(() => {
    latest.current = { list, hoverOver, dropOn, start: startDrag, end: endDrag, pointerStart };
  });

  const rowDrag = useMemo<RowDrag>(() => ({
    start: (row) => latest.current.start(row),
    over: (e, row) => latest.current.hoverOver(e, { groupId: row.groupId, before: row.code }),
    drop: (e, row, index) => latest.current.dropOn(e, { groupId: row.groupId, before: row.code }, index),
    end: () => latest.current.end(),
    pointerStart: (e, row) => latest.current.pointerStart(e, row),
  }), []);

  const slotHowFor = (e: React.DragEvent): "move" | "copy" => (dragged !== null && copyKeyHeld(e) ? "copy" : "move");

  const slotOver: NewGroupSlotOver | null =
    slotFull
      ? null
      : activeHover?.mode === "internal-slot"
        ? activeHover.how
        : activeHover?.mode === "external-slot"
          ? "add"
          : null;

  const newGroupSlot: NewGroupSlotProps | null = list.symbols.length === 0 ? null : {
    full: slotFull,
    desktop: variant === "desktop",
    over: slotOver,
    create: () => startGroup(list, onNaming),
    dragOver: (e) => {
      if (isExternalSymbolDrag(e)) {
        e.stopPropagation();
        if (slotFull) {
          e.dataTransfer.dropEffect = "none";
          setHover(null);
          return;
        }
        hoverExternal(e, { mode: "external-slot", fromStore: externalFromStore() });
        return;
      }
      if (dragged === null) return;
      if (slotFull) {
        setHover(null);
        e.dataTransfer.dropEffect = "none";
        return;
      }
      e.preventDefault();
      const how = slotHowFor(e);
      e.dataTransfer.dropEffect = how;
      setNextHover({ mode: "internal-slot", how });
    },
    dragLeave: (e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setHover((now) => (now !== null && (now.mode === "internal-slot" || now.mode === "external-slot") ? null : now));
      }
    },
    drop: (e) => {
      if (isExternalSymbolDrag(e)) {
        dropExternalNewGroup(e);
        return;
      }
      e.preventDefault();
      if (dragged !== null && !slotFull) {
        if (slotHowFor(e) === "copy") startGroup(list, onNaming, [dragged.code]);
        else startGroupByMove(list, onNaming, dragged);
      }
      endDrag();
    },
  };

  const internalHover = activeHover?.mode === "internal" ? activeHover : null;
  const externalHover = activeHover?.mode === "external" ? activeHover : null;
  const hoverVerdict = internalHover === null || dragged === null ? null : dropRow(list, dragged, internalHover.target, internalHover.how);

  const externalAlreadyIn = (groupId: string): boolean => {
    if (externalPayload === null) return false;
    return list.groups.some((g) => g.id === groupId && g.symbols.includes(externalPayload.code));
  };

  const headDrop = (groupId: string): HeadDrop => {
    if (externalHover !== null && externalHover.target.groupId === groupId) {
      const already = externalAlreadyIn(groupId);
      return {
        state: "accept",
        note: already ? { text: "이미 있음", tone: "muted" } : { text: "추가", tone: "accent" },
        over: (e) => hoverOver(e, { groupId, before: null }),
        leave: () => {},
        drop: (e) => dropOn(e, { groupId, before: null }, null),
      };
    }
    const mine = internalHover !== null && internalHover.target.groupId === groupId && hoverVerdict !== null && dragged?.groupId !== groupId ? internalHover : null;
    const refusal = mine !== null && hoverVerdict !== null && "refusal" in hoverVerdict ? hoverVerdict.refusal : null;
    const refusalText = refusal === null ? null : REFUSAL_NOTE[refusal] ?? null;
    const accepts = mine !== null && refusal === null && mine.target.before === null;
    return {
      state: refusal !== null ? "refuse" : accepts ? "accept" : "idle",
      note: refusalText === null ? null : { text: refusalText, tone: "danger" },
      over: (e) => hoverOver(e, { groupId, before: null }),
      leave: (e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHover((now) => (now !== null && now.mode === "internal" && now.target.groupId === groupId ? null : now));
        }
      },
      drop: (e) => dropOn(e, { groupId, before: null }, null),
    };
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

  const columnTailDropProps = (tailKey: string, groupId: string, sectionLength: number) => ({
    onDragOver: (e: React.DragEvent) => {
      if (isExternalSymbolDrag(e)) {
        hoverExternal(e, { mode: "external", target: { groupId, before: null }, fromStore: externalFromStore(), tailKey });
        return;
      }
      if (dragged === null) return;
      e.stopPropagation();
      const target: DropTarget = { groupId, before: null };
      if (dragged.groupId === groupId) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setNextHover({ mode: "internal", target, how: "move", tailKey });
        return;
      }
      const how = howFor(e, target);
      const refused = "refusal" in dropRow(list, dragged, target, how);
      if (refused) e.dataTransfer.dropEffect = "none";
      else {
        e.preventDefault();
        e.dataTransfer.dropEffect = how;
      }
      setNextHover({ mode: "internal", target, how, tailKey });
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setHover((now) => (now !== null && (now.mode === "internal" || now.mode === "external") && now.tailKey === tailKey ? null : now));
      }
    },
    onDrop: (e: React.DragEvent) => {
      stopAutoScroll();
      if (isExternalSymbolDrag(e)) {
        dropExternalSection(e, groupId, null);
        return;
      }
      if (dragged === null) return;
      const sameSectionIndex = dragged.groupId === groupId && sectionLength > 0 ? sectionLength - 1 : null;
      dropOn(e, { groupId, before: null }, sameSectionIndex);
    },
  });

  const isColumnTailDropActive = (tailKey: string): boolean => {
    if (externalHover !== null && externalHover.tailKey === tailKey) return true;
    if (internalHover !== null && internalHover.tailKey === tailKey && dragged !== null) {
      return dragged.groupId === internalHover.target.groupId || (hoverVerdict !== null && "list" in hoverVerdict);
    }
    return false;
  };

  const fallbackGroupId = list.groups[list.groups.length - 1]!.id;
  const areaDropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (isExternalSymbolDrag(e)) {
        hoverExternal(e, { mode: "external", target: { groupId: fallbackGroupId, before: null }, fromStore: externalFromStore(), fromArea: true });
      }
    },
    onDrop: (e: React.DragEvent) => {
      if (isExternalSymbolDrag(e)) dropExternalSection(e, fallbackGroupId, null);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        stopAutoScroll();
        setHover(null);
      }
    },
  };

  const scrollerDragOverCapture = (e: React.DragEvent) => {
    if (draggedRef.current !== null || dragged !== null || isExternalSymbolDrag(e)) {
      updateAutoScroll(e.clientY);
    }
  };

  const scrollerDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      stopAutoScroll();
      setHover((now) => (now !== null && now.mode === "internal" ? null : now));
    }
  };

  return {
    active: dragged !== null || externalPayload !== null || activeHover !== null,
    dragged,
    rowDrag,
    newGroupSlot,
    headDrop,
    isRowDropBefore,
    isSectionDropActive: (groupId: string) => externalHover !== null && externalHover.target.groupId === groupId && externalHover.tailKey === undefined,
    isListDropActive: (grouped: boolean) => !grouped && externalHover !== null && externalHover.fromArea === true && externalHover.tailKey === undefined,
    isColumnTailDropActive,
    sectionDropProps,
    columnTailDropProps,
    areaDropProps,
    scrollerDragOverCapture,
    scrollerDragLeave,
  };
}
