import { type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useRef, useState } from "react";
import { useLayerEscape } from "../../ui/Popover";
import type { Rect } from "../../ui/position";
import { offsetWithin } from "./contextMenu";

const OPEN_DELAY_MS = 90;
const CLOSE_DELAY_MS = 260;
const PANEL_INSET_PX = 4;

export interface SubmenuSlot {
  readonly row: RefObject<HTMLButtonElement | null>;
  readonly panelRef: RefObject<HTMLDivElement | null>;
  anchorRect(): Rect | undefined;
  onBack(): void;
  onClose(restoreFocus: boolean): void;
}

const firstItem = (panel: HTMLElement | null) => panel?.querySelector<HTMLElement>("[data-menu-item]:not(:disabled)") ?? null;

export function useSubmenu(parentRef: RefObject<HTMLDivElement | null>, onClose: (restoreFocus: boolean) => void) {
  const [openLabel, setOpenLabel] = useState<string | null>(null);
  const row = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const entersOnOpen = useRef(false);
  const alignOffset = useRef<number | null>(null);

  const holds = (target: Node | null) => target !== null && panelRef.current?.contains(target) === true;

  const open = (button: HTMLButtonElement, enter: boolean) => {
    clearTimeout(timer.current);
    if (button.dataset.submenu === openLabel) {
      if (enter) firstItem(panelRef.current)?.focus();
      return;
    }
    parentRef.current?.getAnimations?.().forEach((opening) => opening.finish());
    row.current = button;
    alignOffset.current = null;
    entersOnOpen.current = enter;
    setOpenLabel(button.dataset.submenu ?? null);
  };

  const close = (focus: "row" | "parent") => {
    clearTimeout(timer.current);
    if (holds(document.activeElement)) (focus === "row" ? row.current : parentRef.current)?.focus();
    setOpenLabel(null);
  };

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (openLabel !== null && entersOnOpen.current) firstItem(panelRef.current)?.focus();
  }, [openLabel]);

  const onPointerOver = (event: ReactPointerEvent) => {
    if (event.pointerType === "touch" || !(event.target instanceof Element)) return;
    if (holds(event.target)) {
      clearTimeout(timer.current);
      return;
    }
    const button = event.target.closest<HTMLButtonElement>("[data-menu-item]");
    if (button === null) return;
    clearTimeout(timer.current);
    if (button.dataset.submenu !== undefined) {
      if (button.dataset.submenu !== openLabel) timer.current = setTimeout(() => open(button, false), OPEN_DELAY_MS);
    } else if (openLabel !== null) {
      timer.current = setTimeout(() => close("parent"), CLOSE_DELAY_MS);
    }
  };

  const anchorRect = (): Rect | undefined => {
    const beside = row.current?.getBoundingClientRect();
    const parent = parentRef.current?.getBoundingClientRect();
    const panel = panelRef.current;
    if (!beside || !parent || !panel) return undefined;
    if (alignOffset.current === null) {
      const first = panel.querySelector<HTMLElement>("[data-menu-item]");
      alignOffset.current = first ? offsetWithin(first, panel).top + first.offsetHeight / 2 : 0;
    }
    return { left: parent.left + PANEL_INSET_PX, right: parent.right - PANEL_INSET_PX, top: beside.top + beside.height / 2 - alignOffset.current, bottom: beside.bottom };
  };

  const slot: SubmenuSlot = { row, panelRef, anchorRect, onBack: () => close("row"), onClose };
  return { openLabel, slot, open, close, holds, onPointerOver };
}

export function SubmenuEscape({ slot, holds }: { readonly slot: SubmenuSlot; holds(target: Node | null): boolean }) {
  useLayerEscape(true, () => {
    if (!holds(document.activeElement)) return false;
    slot.onBack();
  });
  return null;
}
