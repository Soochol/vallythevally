import { useLayoutEffect, useRef } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { type ContextMenuLook, useChosenContextMenuLook } from "../../persist/contextMenuLook";

export type StyledLook = Exclude<ContextMenuLook, "current">;

const ROW = ".pop-frame-body :is([data-menu-item], .pop-item, .od-list-row, .draw-tool-choice)";
const MAGNIFIED = 1.25;
const TRAILING_GAP_PX = 10;

export function useContextMenuLook(isContextMenu: boolean): StyledLook | undefined {
  const chosen = useChosenContextMenuLook();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  return isContextMenu && desktop && chosen !== "current" ? chosen : undefined;
}

const isOff = (row: HTMLElement) => row.matches(":disabled, [data-disabled]");

const rowAt = (target: EventTarget | null): HTMLElement | null => {
  const row = target instanceof Element ? target.closest<HTMLElement>(ROW) : null;
  return row === null || isOff(row) ? null : row;
};

function offsetWithin(row: HTMLElement, frame: Element): { left: number; top: number } {
  let left = 0;
  let top = 0;
  for (let node: Element | null = row; node instanceof HTMLElement && node !== frame; node = node.offsetParent) {
    left += node.offsetLeft;
    top += node.offsetTop;
  }
  return { left, top };
}

function fitMagnification(row: HTMLElement): number {
  const label = row.querySelector<HTMLElement>("[data-menu-body], .pop-item-label");
  if (!label || label.offsetWidth === 0) return MAGNIFIED;
  const next = label.nextElementSibling;
  const end = next instanceof HTMLElement ? next.offsetLeft + parseFloat(getComputedStyle(next).paddingLeft || "0") : row.offsetLeft + row.offsetWidth;
  return Math.max(1, Math.min(MAGNIFIED, (end - label.offsetLeft - TRAILING_GAP_PX) / label.offsetWidth));
}

export function ContextMenuHighlight({ look }: { readonly look: StyledLook }) {
  const plate = useRef<HTMLSpanElement>(null);
  const marked = useRef<HTMLElement | null>(null);
  const mark = useRef<(row: HTMLElement | null) => void>(() => {});

  useLayoutEffect(() => {
    const node = plate.current;
    const panel = node?.closest<HTMLElement>(".ui-popover");
    if (!node || !panel) return;
    mark.current = (row) => {
      marked.current = row;
      panel.querySelectorAll("[data-row-on], [data-row-near]").forEach((old) => {
        old.removeAttribute("data-row-on");
        old.removeAttribute("data-row-near");
      });
      panel.toggleAttribute("data-row-picked", row !== null);
      if (row === null) return;
      const rows = [...panel.querySelectorAll<HTMLElement>(ROW)];
      const at = rows.indexOf(row);
      row.setAttribute("data-row-on", "");
      rows[at - 1]?.setAttribute("data-row-near", "");
      rows[at + 1]?.setAttribute("data-row-near", "");
      if (look === "magnify") {
        row.style.setProperty("--row-zoom", String(fitMagnification(row)));
        return;
      }
      const { left, top } = offsetWithin(row, node.parentElement!);
      node.style.transform = `translate(${left}px, ${top}px)`;
      node.style.width = `${row.offsetWidth}px`;
      node.style.height = `${row.offsetHeight}px`;
      node.toggleAttribute("data-danger", row.hasAttribute("data-danger"));
    };
    const point = (event: PointerEvent) => mark.current(rowAt(event.target));
    const leave = () => mark.current(rowAt(panel.querySelector("[data-submenu][aria-expanded=true]")));
    const focus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.matches(":focus-visible")) mark.current(rowAt(event.target));
    };
    panel.addEventListener("pointerover", point);
    panel.addEventListener("pointerleave", leave);
    panel.addEventListener("focusin", focus);
    return () => {
      panel.removeEventListener("pointerover", point);
      panel.removeEventListener("pointerleave", leave);
      panel.removeEventListener("focusin", focus);
      mark.current(null);
    };
  }, [look]);

  useLayoutEffect(() => {
    const row = marked.current;
    if (row !== null) mark.current(row.isConnected && !isOff(row) ? row : null);
  });

  return <span ref={plate} aria-hidden="true" data-row-plate="" />;
}
