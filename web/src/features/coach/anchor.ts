import type { CoachStepId } from "./tour";

export interface AnchorBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ViewportSize {
  readonly w: number;
  readonly h: number;
}

export type CardSide = "bottom" | "top" | "right" | "left" | "center";

export interface CardPlacement {
  readonly left: number;
  readonly top: number;
  readonly side: CardSide;
}

interface SelectorRule {
  readonly mode: "first" | "union";
  readonly selectors: readonly string[];
}

const DEFAULT_PAD = 6;
const DEFAULT_GAP = 14;
const DEFAULT_MARGIN = 12;

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

export function selectorsForCoachStep(stepId: CoachStepId, menuOpen: boolean): SelectorRule {
  switch (stepId) {
    case "search":
      return { mode: "first", selectors: ['header[aria-label="차트 도구 막대"] button[aria-label="종목·창·지표·명령 찾기"]'] };
    case "replay":
      return { mode: "first", selectors: ['[data-testid="chart-replay-toggle"]:not([aria-disabled="true"])', '.chart-period-seg button[aria-label="분봉"]', ".chart-period-seg button"] };
    case "legend":
      return { mode: "first", selectors: [".chart-legend [data-indicator-fold-box]", ".chart-legend"] };
    case "chart-settings":
      return { mode: "first", selectors: ["[data-chart-panel-toggle]", 'button[aria-label="차트 설정 패널"]'] };
    case "layout":
      return menuOpen
        ? { mode: "union", selectors: ["[data-layout-trigger]", "[data-workspace-overview]"] }
        : { mode: "union", selectors: ["[data-layout-trigger]"] };
    case "watchlist":
      return { mode: "union", selectors: ['aside[aria-label="관심종목"]', '[data-kind="watchlist"] :is(.tabbed-head-line, .window-head)'] };
    case "rail":
      return { mode: "union", selectors: ['nav[aria-label="옆 막대"]'] };
    case "settings":
      return { mode: "union", selectors: ['[data-testid="account-menu-button"]'] };
    default: {
      const _exhaustive: never = stepId;
      return _exhaustive;
    }
  }
}

export function unionRects(rects: readonly AnchorBox[], viewport: ViewportSize, pad = DEFAULT_PAD): AnchorBox | null {
  const usable = rects.filter((rect) => rect.w > 0 && rect.h > 0);
  if (usable.length === 0 || viewport.w <= 0 || viewport.h <= 0) return null;

  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (const rect of usable) {
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.w);
    bottom = Math.max(bottom, rect.y + rect.h);
  }

  const clampedLeft = clamp(left - pad, 0, viewport.w);
  const clampedTop = clamp(top - pad, 0, viewport.h);
  const clampedRight = clamp(right + pad, 0, viewport.w);
  const clampedBottom = clamp(bottom + pad, 0, viewport.h);
  const w = clampedRight - clampedLeft;
  const h = clampedBottom - clampedTop;

  if (w <= 0 || h <= 0) return null;
  return { x: clampedLeft, y: clampedTop, w, h };
}

export function placeCoachCard(
  hole: AnchorBox | null,
  card: { readonly w: number; readonly h: number },
  viewport: ViewportSize,
  gap = DEFAULT_GAP,
  margin = DEFAULT_MARGIN,
): CardPlacement {
  const maxLeft = Math.max(margin, viewport.w - card.w - margin);
  const maxTop = Math.max(margin, viewport.h - card.h - margin);

  if (hole === null) {
    return {
      left: clamp((viewport.w - card.w) / 2, margin, maxLeft),
      top: clamp((viewport.h - card.h) / 2, margin, maxTop),
      side: "center",
    };
  }

  const horizontalAligned = clamp(hole.x, margin, maxLeft);
  const verticalAligned = clamp(hole.y, margin, maxTop);

  const belowTop = hole.y + hole.h + gap;
  if (belowTop + card.h <= viewport.h - margin) {
    return { left: horizontalAligned, top: belowTop, side: "bottom" };
  }

  const aboveTop = hole.y - gap - card.h;
  if (aboveTop >= margin) {
    return { left: horizontalAligned, top: aboveTop, side: "top" };
  }

  const rightLeft = hole.x + hole.w + gap;
  if (rightLeft + card.w <= viewport.w - margin) {
    return { left: rightLeft, top: verticalAligned, side: "right" };
  }

  const leftSide = hole.x - gap - card.w;
  if (leftSide >= margin) {
    return { left: leftSide, top: verticalAligned, side: "left" };
  }

  return {
    left: clamp(hole.x + hole.w - card.w, margin, maxLeft),
    top: clamp(belowTop, margin, maxTop),
    side: "bottom",
  };
}

function toAnchorBox(rect: DOMRect): AnchorBox {
  return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
}

export function findCoachTargetElements(stepId: CoachStepId, menuOpen: boolean, root: ParentNode = document): HTMLElement[] {
  const rule = selectorsForCoachStep(stepId, menuOpen);
  const found: HTMLElement[] = [];

  for (const selector of rule.selectors) {
    const element = root.querySelector<HTMLElement>(selector);
    if (!element) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    found.push(element);
    if (rule.mode === "first") return found;
  }

  return found;
}

export function measureCoachAnchor(
  stepId: CoachStepId,
  menuOpen: boolean,
  viewport: ViewportSize,
  root: ParentNode = document,
): { readonly box: AnchorBox | null; readonly elements: readonly HTMLElement[] } {
  const elements = findCoachTargetElements(stepId, menuOpen, root);
  if (elements.length === 0) return { box: null, elements };
  const boxes = elements.map((element) => toAnchorBox(element.getBoundingClientRect()));
  return { box: unionRects(boxes, viewport), elements };
}
