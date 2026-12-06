import { OVERLAY_GAP, placeOverlay, type Placement, type Rect } from "./position";
interface Layer { panel: HTMLElement; options: LayerOptions }
const layers: Layer[] = [];
const PASSTHROUGH = "[data-layer-passthrough]";
export function hasBlockingLayer(): boolean {
  return layers.some((layer) => layer.options.blockChartKeys !== false);
}
export function ownsChartKeyboard(event: Pick<KeyboardEvent, "key" | "target">): boolean {
  return hasBlockingLayer()
    || (event.key === "Escape" && (layers.length > 0 || (event.target instanceof Element && event.target.closest("[data-chart-escape-owner]") !== null)))
    || (event.target instanceof Element && event.target.closest("[popover]:popover-open") !== null);
}
export function ownsWorkspaceTab(target: EventTarget | null): boolean {
  return layers.some((layer) => layer.options.blockChartKeys !== false || (target instanceof Node && layer.panel.contains(target)));
}
const onKey = (event: KeyboardEvent) => {
  const top = layers.at(-1);
  if (top && event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault(); event.stopImmediatePropagation(); top.options.onClose("escape");
  }
};
let outsideClick: AbortController | null = null;
function consumeOutsidePointer(event: PointerEvent, released?: Node) {
  if (!released) { event.preventDefault(); event.stopPropagation(); }
  outsideClick?.abort();
  const gesture = new AbortController();
  outsideClick = gesture;
  const release = () => { gesture.abort(); if (outsideClick === gesture) outsideClick = null; };
  const click = (event: MouseEvent) => {
    const reachesReleased = released !== undefined && event.type === "click" && event.target instanceof Node && released.contains(event.target);
    if (!reachesReleased && (event.detail > 0 || event.type === "contextmenu")) { event.preventDefault(); event.stopImmediatePropagation(); }
    release();
  };
  const options = { capture: true, once: true, signal: gesture.signal };
  window.addEventListener("click", click, options);
  window.addEventListener("contextmenu", click, options);
  window.addEventListener("pointerdown", release, options);
  window.addEventListener("pointercancel", release, options);
  window.addEventListener("blur", release, { once: true, signal: gesture.signal });
}
const onDown = (event: PointerEvent) => {
  const top = layers.at(-1);
  if (!top || !(event.target instanceof Node)) return;
  const outside = !top.panel.contains(event.target) && !top.options.trigger?.contains(event.target) && !top.options.isInside?.(event.target) && !(event.target instanceof Element && event.target.closest(PASSTHROUGH) !== null);
  if (outside || (top.options.backdrop && event.target === top.panel)) {
    if (top.options.blockChartKeys !== false) consumeOutsidePointer(event, event.button === 0 && top.options.releasesClick?.(event.target) ? (event.target instanceof Element ? event.target.closest("button") ?? event.target : event.target) : undefined);
    top.options.onClose("outside");
  }
};
export interface LayerOptions {
  isInside?(target: Node): boolean;
  releasesClick?(target: Node): boolean;
  anchor?: () => Rect | undefined;
  trigger?: HTMLElement | null;
  focusTarget?: HTMLElement | null;
  placement?: Placement;
  restoreFocus?: boolean;
  focus?: boolean;
  dismiss?: boolean;
  follow?: boolean;
  minTop?(): number;
  backdrop?: boolean;
  blockChartKeys?: boolean;
  onClose(reason: "escape" | "outside"): void;
}
export function mountLayer(panel: HTMLElement, options: LayerOptions) {
  const focusTarget = options.focusTarget ?? options.trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  panel.setAttribute("popover", "manual");
  panel.showPopover();
  const layer = { panel, options };
  if (options.dismiss !== false) {
    if (!layers.length) {
      window.addEventListener("keydown", onKey, true);
      document.addEventListener("pointerdown", onDown, true);
    }
    layers.push(layer);
  }
  const place = () => {
    const anchor = options.anchor?.();
    if (!anchor) return;
    const minTop = options.minTop?.() ?? 0;
    const prevMaxHeight = panel.style.maxHeight;
    let naturalRect: { width: number; height: number };
    let scrollTop = 0;
    let scrollLeft = 0;
    let resetMaxHeight = false;
    if (prevMaxHeight) {
      const currentRect = panel.getBoundingClientRect();
      const borderY = panel.clientHeight > 0 ? Math.max(0, currentRect.height - panel.clientHeight) : 0;
      const probeHeight = panel.scrollHeight > 0 ? Math.max(currentRect.height, panel.scrollHeight + borderY) : currentRect.height;
      const probe = placeOverlay(anchor, { width: currentRect.width, height: probeHeight }, { width: innerWidth, height: innerHeight }, options.placement);
      const probeTop = Math.max(probe.top, minTop);
      const probeAvailable = Math.floor(Math.max(0, innerHeight - probeTop - OVERLAY_GAP));
      if (probeTop > probe.top && probeHeight > probeAvailable && `${probeAvailable}px` === prevMaxHeight) {
        naturalRect = { width: currentRect.width, height: probeHeight };
      } else {
        scrollTop = panel.scrollTop;
        scrollLeft = panel.scrollLeft;
        panel.style.maxHeight = "";
        resetMaxHeight = true;
        naturalRect = panel.getBoundingClientRect();
      }
    } else {
      naturalRect = panel.getBoundingClientRect();
    }
    const position = placeOverlay(anchor, naturalRect, { width: innerWidth, height: innerHeight }, options.placement);
    const top = Math.max(position.top, minTop);
    const available = Math.floor(Math.max(0, innerHeight - top - OVERLAY_GAP));
    const nextMaxHeight = top > position.top && naturalRect.height > available ? `${available}px` : "";
    if (panel.style.maxHeight !== nextMaxHeight) panel.style.maxHeight = nextMaxHeight;
    if (resetMaxHeight && nextMaxHeight) {
      if (scrollTop) panel.scrollTop = scrollTop;
      if (scrollLeft) panel.scrollLeft = scrollLeft;
    }
    const leftPx = `${position.left}px`;
    const topPx = `${top}px`;
    if (panel.style.left !== leftPx) panel.style.left = leftPx;
    if (panel.style.top !== topPx) panel.style.top = topPx;
    if (panel.dataset.side !== position.side) panel.dataset.side = position.side;
  };
  place();
  let frame = 0;
  const schedulePlace = () => {
    if (frame !== 0) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      place();
    });
  };
  const observer = new ResizeObserver(schedulePlace);
  observer.observe(panel);
  if (options.follow && options.trigger) {
    observer.observe(options.trigger);
    for (let around = options.trigger.parentElement; around && around !== document.body; around = around.parentElement) {
      observer.observe(around);
      if (around.parentElement && around.parentElement !== document.body) {
        for (const sibling of around.parentElement.children) {
          if (sibling !== around) observer.observe(sibling);
        }
      }
    }
  }
  const restyled = new MutationObserver(place);
  if (options.follow && options.trigger) {
    restyled.observe(options.trigger, { attributes: true });
    for (let around = options.trigger.parentElement; around && around !== document.body; around = around.parentElement) {
      restyled.observe(around, { attributes: true, childList: true });
    }
  }
  const onScroll = (event: Event) => {
    if (event.target instanceof Node && panel.contains(event.target)) return;
    schedulePlace();
  };
  window.addEventListener("resize", schedulePlace);
  window.addEventListener("scroll", onScroll, true);
  if (options.focus !== false) (panel.querySelector<HTMLElement>("[autofocus]") ?? panel.querySelector<HTMLElement>("button[aria-checked=true]") ?? panel.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled), textarea, [tabindex='0']") ?? panel).focus();
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    restyled.disconnect();
    window.removeEventListener("resize", schedulePlace);
    window.removeEventListener("scroll", onScroll, true);
    const index = layers.indexOf(layer);
    if (index >= 0) layers.splice(index, 1);
    if (!layers.length) {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
    }
    if (panel.matches(":popover-open")) panel.hidePopover();
    if (options.restoreFocus !== false && focusTarget?.isConnected) focusTarget.focus({ preventScroll: true });
  };
}
