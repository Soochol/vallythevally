import { useLayoutEffect, useRef } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";

const ROW = ".pop-frame-body :is([data-menu-item], .pop-item, .od-list-row, .od-pill-row, .draw-tool-choice)";

export function useDropMenu(): boolean {
  return useMediaQuery(DESKTOP_QUERY);
}

export function offsetWithin(node: HTMLElement, frame: Element): { readonly left: number; readonly top: number } {
  let left = 0;
  let top = 0;
  for (let at: Element | null = node; at instanceof HTMLElement && at !== frame; at = at.offsetParent) {
    left += at.offsetLeft;
    top += at.offsetTop;
  }
  return { left, top };
}

const isOff = (row: HTMLElement) => row.matches(":disabled, [data-disabled]");

const rowAt = (target: EventTarget | null): HTMLElement | null => {
  const row = target instanceof Element ? target.closest<HTMLElement>(ROW) : null;
  return row === null || isOff(row) ? null : row;
};

type Edges = Readonly<Record<"top" | "right" | "bottom" | "left", number>>;

function edgesOf(row: HTMLElement, frame: HTMLElement): Edges {
  const { left, top } = offsetWithin(row, frame);
  return { top, left, right: frame.clientWidth - left - row.offsetWidth, bottom: frame.clientHeight - top - row.offsetHeight };
}

const LEAD = "var(--dur-drop-lead) var(--ease-drop-lead)";
const TRAIL = "var(--dur-drop-trail) var(--ease-drop-trail)";

function stretchBetween(from: Edges, to: Edges): string {
  const down = to.top > from.top;
  const right = to.left > from.left;
  return [
    `top ${down ? TRAIL : LEAD}`,
    `bottom ${down ? LEAD : TRAIL}`,
    `left ${right ? TRAIL : LEAD}`,
    `right ${right ? LEAD : TRAIL}`,
    "background-color var(--dur) var(--ease)",
    "opacity var(--dur) var(--ease)",
  ].join(", ");
}

interface HighlightProps {
  readonly onMark?: (mark: string | null) => void;
  readonly restKey?: string;
}

export function ContextMenuHighlight({ onMark, restKey }: HighlightProps) {
  const plate = useRef<HTMLSpanElement>(null);
  const marked = useRef<HTMLElement | null>(null);
  const place = useRef<(row: HTMLElement | null) => void>(() => {});
  const settle = useRef<() => void>(() => {});
  const report = useRef(onMark);
  report.current = onMark;

  useLayoutEffect(() => {
    const node = plate.current;
    const panel = node?.closest<HTMLElement>(".ui-popover");
    if (!node || !panel) return;
    let edges: Edges | null = null;
    let mark: string | null = null;
    place.current = (row) => {
      marked.current = row;
      panel.querySelectorAll("[data-row-on]").forEach((old) => {
        if (old !== row) old.removeAttribute("data-row-on");
      });
      panel.toggleAttribute("data-row-picked", row !== null);
      const nextMark = row?.dataset.menuMark ?? null;
      if (nextMark !== mark) {
        mark = nextMark;
        report.current?.(mark);
      }
      if (row === null) {
        edges = null;
        return;
      }
      row.setAttribute("data-row-on", "");
      const next = edgesOf(row, node.parentElement!);
      const same = edges !== null && edges.top === next.top && edges.left === next.left && edges.right === next.right && edges.bottom === next.bottom;
      if (!same) {
        node.style.transition = edges === null ? "opacity var(--dur) var(--ease)" : stretchBetween(edges, next);
        node.style.top = `${next.top}px`;
        node.style.right = `${next.right}px`;
        node.style.bottom = `${next.bottom}px`;
        node.style.left = `${next.left}px`;
        edges = next;
      }
      node.toggleAttribute("data-danger", row.hasAttribute("data-danger"));
    };
    const point = (event: PointerEvent) => place.current(rowAt(event.target));
    const rest = () => place.current(rowAt(panel.querySelector("[data-submenu][aria-expanded=true]")) ?? rowAt(panel.querySelector("[data-row-rest]")));
    const focus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.matches(":focus-visible")) place.current(rowAt(event.target));
    };
    panel.addEventListener("pointerover", point);
    panel.addEventListener("pointerleave", rest);
    panel.addEventListener("focusin", focus);
    settle.current = rest;
    return () => {
      panel.removeEventListener("pointerover", point);
      panel.removeEventListener("pointerleave", rest);
      panel.removeEventListener("focusin", focus);
      place.current(null);
    };
  }, []);

  useLayoutEffect(() => {
    const row = marked.current;
    if (row !== null) place.current(row.isConnected && !isOff(row) ? row : null);
  });

  useLayoutEffect(() => settle.current(), [restKey]);

  return <span ref={plate} aria-hidden="true" data-row-plate="" />;
}
