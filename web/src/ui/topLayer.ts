import { OVERLAY_GAP, placeOverlay, type Placement, type Rect } from "./position";
interface Layer { panel: HTMLElement; options: LayerOptions; openedFrom: ReadonlySet<Node> }
const layers: Layer[] = [];
const floating = new Set<Layer>();
let pressedLineage: ReadonlySet<Node> | null = null;
const rememberPressed = (event: Event) => { pressedLineage = event.target instanceof Node ? lineageOf(event.target) : null; };
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", rememberPressed, true);
  window.addEventListener("keydown", rememberPressed, true);
}
function lineageOf(opener: Node | null): ReadonlySet<Node> {
  const lineage = new Set<Node>();
  for (let node = opener; node; node = node.parentNode) {
    lineage.add(node);
    for (const layer of floating) if (layer.panel === node) layer.openedFrom.forEach((source) => lineage.add(source));
  }
  return lineage;
}
export const isInLayerOpenedFrom = (source: Node, target: Node): boolean =>
  [...floating].some((layer) => layer.openedFrom.has(source) && layer.panel.contains(target));
export const hasOpenLayerFrom = (source: Node): boolean => layers.some((layer) => layer.openedFrom.has(source));
export function dismissLayersFrom(root: Node): void {
  for (const layer of [...floating].toReversed()) if (root.contains(layer.panel) || layer.openedFrom.has(root)) layer.options.onClose("outside");
}
const PASSTHROUGH = "[data-layer-passthrough]";
let pressedLayer: Layer | null = null;
const clearPressedLayer = () => { pressedLayer = null; };
const trackPressedLayer = (event: MouseEvent) => {
  if (event.detail <= 0 || !(event.target instanceof Node)) {
    pressedLayer = null;
    return;
  }
  for (let i = layers.length - 1; i >= 0; i -= 1) {
    if (layers[i]!.panel.contains(event.target)) {
      pressedLayer = layers[i]!;
      return;
    }
  }
  pressedLayer = null;
};
export function hasBlockingLayer(): boolean {
  return layers.some((layer) => layer.options.blockChartKeys !== false);
}
export const SCREEN_EDITOR = "[data-screen-editor]";
export function ownsChartKeyboard(event: Pick<KeyboardEvent, "key" | "target">): boolean {
  return hasBlockingLayer()
    || (event.key === "Escape" && (layers.length > 0 || (event.target instanceof Element && event.target.closest("[data-chart-escape-owner]") !== null)))
    || (event.target instanceof Element && event.target.closest("[popover]:popover-open") !== null)
    || (event.key !== "Escape" && event.target instanceof Element && event.target.closest(SCREEN_EDITOR) !== null);
}
export function ownsWorkspaceTab(target: EventTarget | null): boolean {
  return layers.some((layer) => layer.options.blockChartKeys !== false || (target instanceof Node && layer.panel.contains(target)));
}
const escapeClaims: (() => void)[] = [];
const releaseKeys = () => {
  if (!layers.length && !escapeClaims.length) window.removeEventListener("keydown", onKey, true);
};
export function claimEscape(onEscape: () => void): () => void {
  escapeClaims.push(onEscape);
  window.addEventListener("keydown", onKey, true);
  return () => {
    const at = escapeClaims.lastIndexOf(onEscape);
    if (at >= 0) escapeClaims.splice(at, 1);
    releaseKeys();
  };
}
const onKey = (event: KeyboardEvent) => {
  if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
  const claim = escapeClaims.at(-1);
  if (claim) {
    event.preventDefault(); event.stopImmediatePropagation();
    claim();
    return;
  }
  const top = layers.at(-1);
  if (top) {
    event.preventDefault(); event.stopImmediatePropagation();
    if (pressedLayer === top) pressedLayer = null;
    top.options.onClose("escape");
  }
};
let outsideClick: AbortController | null = null;
let dblClickGuard: AbortController | null = null;
function suppressFollowingDblClick(): void {
  dblClickGuard?.abort();
  const guard = new AbortController();
  dblClickGuard = guard;
  const clear = () => {
    guard.abort();
    if (dblClickGuard === guard) dblClickGuard = null;
  };
  const block = (event: MouseEvent) => {
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  let sawPointerDown = false;
  const markPointerDown = (event: PointerEvent) => {
    if (event.button === 0) sawPointerDown = true;
  };
  const releaseOnFreshDown = (event: MouseEvent) => {
    if (event.detail <= 1) clear();
  };
  const releaseOnFreshClick = (event: MouseEvent) => {
    if (sawPointerDown && event.button === 0 && event.detail === 1) clear();
  };
  window.addEventListener("dblclick", block, { capture: true, signal: guard.signal });
  window.addEventListener("pointerdown", markPointerDown, { capture: true, signal: guard.signal });
  window.addEventListener("mousedown", releaseOnFreshDown, { capture: true, signal: guard.signal });
  window.addEventListener("click", releaseOnFreshClick, { capture: true, signal: guard.signal });
  window.addEventListener("blur", clear, { signal: guard.signal });
  window.addEventListener("pagehide", clear, { signal: guard.signal });
}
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
    if (top.options.consumeOutside ?? top.options.blockChartKeys !== false) consumeOutsidePointer(event, event.button === 0 && top.options.releasesClick?.(event.target) ? (event.target instanceof Element ? event.target.closest("button") ?? event.target : event.target) : undefined);
    if (pressedLayer === top) pressedLayer = null;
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
  consumeOutside?: boolean;
  onClose(reason: "escape" | "outside"): void;
}
interface SavedScrollPosition {
  readonly element: Element;
  readonly top: number;
  readonly left: number;
}
function collectScrollPositions(root: HTMLElement): SavedScrollPosition[] {
  const saved: SavedScrollPosition[] = [];
  if (root.scrollTop !== 0 || root.scrollLeft !== 0) {
    saved.push({ element: root, top: root.scrollTop, left: root.scrollLeft });
  }
  for (const descendant of root.querySelectorAll("*")) {
    if (descendant.scrollTop !== 0 || descendant.scrollLeft !== 0) {
      saved.push({ element: descendant, top: descendant.scrollTop, left: descendant.scrollLeft });
    }
  }
  return saved;
}
const boxOf = (panel: HTMLElement): { readonly width: number; readonly height: number } =>
  panel.matches("[data-context-menu], [data-drop], .login-pop, .tip-drop, :has(> .pop-frame)") ? { width: panel.offsetWidth, height: panel.offsetHeight } : panel.getBoundingClientRect();
export function mountLayer(panel: HTMLElement, options: LayerOptions) {
  const focusTarget = options.focusTarget ?? options.trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  panel.setAttribute("popover", "manual");
  panel.showPopover();
  const layer: Layer = { panel, options, openedFrom: options.trigger ? lineageOf(options.trigger) : pressedLineage ?? lineageOf(focusTarget) };
  floating.add(layer);
  if (options.dismiss !== false) {
    if (!layers.length) {
      window.addEventListener("keydown", onKey, true);
      document.addEventListener("pointerdown", onDown, true);
      window.addEventListener("mousedown", trackPressedLayer, true);
      window.addEventListener("click", trackPressedLayer, true);
      window.addEventListener("blur", clearPressedLayer);
      window.addEventListener("pagehide", clearPressedLayer);
    }
    layers.push(layer);
  }
  let clampedNaturalHeight: number | null = null;
  const place = () => {
    const anchor = options.anchor?.();
    if (!anchor) return;
    const minTop = options.minTop?.() ?? 0;
    const resolve = (box: { width: number; height: number }) => {
      const position = placeOverlay(anchor, box, { width: innerWidth, height: innerHeight }, options.placement);
      const top = Math.max(position.top, minTop);
      const available = Math.floor(Math.max(0, innerHeight - top - OVERLAY_GAP));
      const maxHeight = top > position.top && box.height > available ? `${available}px` : "";
      return { left: position.left, top, side: position.side, available, maxHeight };
    };
    let next: ReturnType<typeof resolve>;
    if (panel.style.maxHeight) {
      const prevMaxHeight = parseFloat(panel.style.maxHeight);
      const currentRect = boxOf(panel);
      const borderY = panel.clientHeight > 0 ? Math.max(0, currentRect.height - panel.clientHeight) : 0;
      const baseProbe = panel.scrollHeight > 0
        ? Math.max(currentRect.height, panel.scrollHeight + borderY)
        : currentRect.height;
      const probed = resolve({ width: currentRect.width, height: baseProbe });
      const atClamp = Number.isFinite(prevMaxHeight) && currentRect.height >= prevMaxHeight - 0.1;
      const remembered = !probed.maxHeight && atClamp && clampedNaturalHeight !== null
        ? resolve({ width: currentRect.width, height: Math.max(baseProbe, clampedNaturalHeight) })
        : null;
      if (probed.maxHeight) {
        next = probed;
      } else if (remembered && remembered.maxHeight && remembered.available <= prevMaxHeight + 0.5) {
        next = remembered;
      } else {
        const savedScrolls = collectScrollPositions(panel);
        panel.style.maxHeight = "";
        const freshRect = boxOf(panel);
        next = resolve(freshRect);
        clampedNaturalHeight = next.maxHeight ? freshRect.height : null;
        if (next.maxHeight) {
          panel.style.maxHeight = next.maxHeight;
          for (const saved of savedScrolls) {
            if (saved.top) saved.element.scrollTop = saved.top;
            if (saved.left) saved.element.scrollLeft = saved.left;
          }
        }
      }
    } else {
      const freshRect = boxOf(panel);
      next = resolve(freshRect);
      clampedNaturalHeight = next.maxHeight ? freshRect.height : null;
    }
    if (panel.style.maxHeight !== next.maxHeight) panel.style.maxHeight = next.maxHeight;
    const leftPx = `${next.left}px`;
    const topPx = `${next.top}px`;
    if (panel.style.left !== leftPx) panel.style.left = leftPx;
    if (panel.style.top !== topPx) panel.style.top = topPx;
    if (panel.dataset.side !== next.side) panel.dataset.side = next.side;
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
    if (pressedLayer === layer) {
      pressedLayer = null;
      suppressFollowingDblClick();
    }
    const index = layers.indexOf(layer);
    if (index >= 0) layers.splice(index, 1);
    floating.delete(layer);
    releaseKeys();
    if (!layers.length) {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("mousedown", trackPressedLayer, true);
      window.removeEventListener("click", trackPressedLayer, true);
      window.removeEventListener("blur", clearPressedLayer);
      window.removeEventListener("pagehide", clearPressedLayer);
    }
    if (panel.matches(":popover-open")) panel.hidePopover();
    if (options.restoreFocus !== false && focusTarget?.isConnected) focusTarget.focus({ preventScroll: true });
  };
}
