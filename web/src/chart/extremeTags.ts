import { formatPercent } from "../lib/format";
import type { ExtremeBasis } from "./settings";

export type ExtremeSide = "high" | "low";

export interface ExtremeTag {
  x: number;
  y: number;
  price: string;
  change: string | null;
}

export function extremeChange(price: number, last: number, basis: ExtremeBasis): string | null {
  const [from, to] = basis === "last" ? [last, price] : [price, last];
  return from === 0 ? null : formatPercent((to - from) / from * 100);
}

const ARROW_GAP_PX = 3;
const ARROW_HEIGHT_PX = 10;
const MARK_CLEARANCE_PX = ARROW_GAP_PX + ARROW_HEIGHT_PX;
const LABEL_HEIGHT_PX = 16;
const PANE_EDGE_PX = 8;
const LEGEND_GAP_PX = 8;
const ARROW_HALF_WIDTH_PX = 3.5;
const BESIDE_GAP_PX = 1;
const BESIDE_MARK_GAP_PX = 4;
const BESIDE_LABEL_GAP_PX = 4;

export const EXTREME_LANE_PX = MARK_CLEARANCE_PX + LABEL_HEIGHT_PX + 1;

export interface ExtremeBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface ExtremeSurface {
  readonly paneWidth: number;
  readonly paneHeight: number;
  readonly legend: readonly ExtremeBox[];
  readonly marks: readonly ExtremeBox[];
}

export interface ExtremeLabelSlot {
  readonly top: number;
  readonly minLeft: number;
  readonly maxRight: number;
}

export function extremeLabelSlot(side: ExtremeSide, y: number, surface: ExtremeSurface): ExtremeLabelSlot {
  const wanted = side === "high" ? y - MARK_CLEARANCE_PX - LABEL_HEIGHT_PX : y + MARK_CLEARANCE_PX;
  const top = Math.max(0, Math.min(wanted, surface.paneHeight - LABEL_HEIGHT_PX));
  const beside = surface.legend.filter((box) => top < box.bottom && box.top < top + LABEL_HEIGHT_PX);
  return {
    top,
    minLeft: Math.max(PANE_EDGE_PX, ...beside.map((box) => box.right + LEGEND_GAP_PX)),
    maxRight: surface.paneWidth - PANE_EDGE_PX,
  };
}

export type ExtremeDirection = "left" | "right";

export type ExtremePlacement =
  | { readonly kind: "outside" }
  | { readonly kind: "beside"; readonly direction: ExtremeDirection; readonly arrowCenter: number; readonly labelLeft: number; readonly labelTop: number }
  | { readonly kind: "covered" };

const boxesOverlap = (a: ExtremeBox, b: ExtremeBox): boolean =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

export function extremePlacement(side: ExtremeSide, x: number, y: number, labelWidth: number, surface: ExtremeSurface): ExtremePlacement {
  const slot = extremeLabelSlot(side, y, surface);
  const outsideLeft = Math.min(Math.max(slot.minLeft, x - labelWidth / 2), slot.maxRight - labelWidth);
  const outsideLabel = { left: outsideLeft, right: outsideLeft + labelWidth, top: slot.top, bottom: slot.top + LABEL_HEIGHT_PX };
  const outsideArrow = {
    left: x - ARROW_HALF_WIDTH_PX,
    right: x + ARROW_HALF_WIDTH_PX,
    top: side === "high" ? y - MARK_CLEARANCE_PX : y + ARROW_GAP_PX,
    bottom: side === "high" ? y - ARROW_GAP_PX : y + MARK_CLEARANCE_PX,
  };
  if (!surface.marks.some((mark) => boxesOverlap(mark, outsideLabel) || boxesOverlap(mark, outsideArrow))) return { kind: "outside" };

  const wantedTop = side === "high" ? y - BESIDE_GAP_PX - LABEL_HEIGHT_PX : y + BESIDE_GAP_PX;
  const top = Math.max(0, Math.min(wantedTop, surface.paneHeight - LABEL_HEIGHT_PX));
  const bottom = top + LABEL_HEIGHT_PX;
  const ownMarks = surface.marks.filter((mark) => mark.left <= x && x <= mark.right && mark.top < bottom && top < mark.bottom);
  const obstacles = [...surface.marks, ...surface.legend];
  const length = ARROW_HEIGHT_PX + BESIDE_LABEL_GAP_PX + labelWidth;
  for (const direction of ["right", "left"] as const) {
    const near = direction === "right"
      ? Math.max(x, ...ownMarks.map((mark) => mark.right)) + BESIDE_MARK_GAP_PX
      : Math.min(x, ...ownMarks.map((mark) => mark.left)) - BESIDE_MARK_GAP_PX;
    const taken = direction === "right" ? { left: near, right: near + length, top, bottom } : { left: near - length, right: near, top, bottom };
    if (taken.left < PANE_EDGE_PX || taken.right > surface.paneWidth - PANE_EDGE_PX) continue;
    if (obstacles.some((box) => boxesOverlap(box, taken))) continue;
    return {
      kind: "beside",
      direction,
      arrowCenter: direction === "right" ? near + ARROW_HEIGHT_PX / 2 : near - ARROW_HEIGHT_PX / 2,
      labelLeft: direction === "right" ? taken.right - labelWidth : taken.left,
      labelTop: top,
    };
  }
  return { kind: "covered" };
}

function besideArrowTransform(side: ExtremeSide, x: number, y: number, { direction, arrowCenter, labelTop }: Extract<ExtremePlacement, { kind: "beside" }>): string {
  const restingCenter = side === "high" ? -ARROW_GAP_PX - ARROW_HEIGHT_PX / 2 : ARROW_GAP_PX + ARROW_HEIGHT_PX / 2;
  const turn = (side === "high") === (direction === "right") ? 90 : -90;
  return `translate(${Math.round(arrowCenter - x)}px, ${labelTop + LABEL_HEIGHT_PX / 2 - y - restingCenter}px) rotate(${turn}deg)`;
}

class Tag {
  readonly root = document.createElement("div");
  private readonly price = document.createElement("b");
  private readonly change = document.createElement("em");
  private readonly label = document.createElement("span");
  private readonly arrow = document.createElement("i");
  private lastHidden = true;
  private lastTransform = "";
  private lastLabelTransform = "";
  private lastArrowTransform = "";
  private lastVisibility = "";
  private labelWidth: number | null = null;

  constructor(private readonly side: ExtremeSide) {
    this.root.className = "chart-extreme";
    this.root.dataset.extreme = side;
    this.root.hidden = true;
    this.label.append(this.price, " ", this.change);
    this.root.append(this.arrow, this.label);
  }

  show(tag: ExtremeTag | null, surface: ExtremeSurface): void {
    const hidden = tag === null;
    if (this.lastHidden !== hidden) {
      this.lastHidden = hidden;
      this.root.hidden = hidden;
    }
    if (!tag) return;
    const x = Math.round(tag.x);
    const y = Math.round(tag.y);
    const transform = `translate(${x}px, ${y}px)`;
    if (this.lastTransform !== transform) {
      this.lastTransform = transform;
      this.root.style.transform = transform;
    }
    const change = tag.change ?? "";
    if (this.price.textContent !== tag.price || this.change.textContent !== change) {
      this.price.textContent = tag.price;
      this.change.textContent = change;
      this.labelWidth = null;
    }
    const placement: ExtremePlacement = surface.marks.length === 0
      ? { kind: "outside" }
      : extremePlacement(this.side, x, y, (this.labelWidth ??= this.label.offsetWidth), surface);
    const visibility = placement.kind === "covered" ? "hidden" : "";
    if (this.lastVisibility !== visibility) {
      this.lastVisibility = visibility;
      this.root.style.visibility = visibility;
    }
    if (placement.kind === "covered") return;
    const arrowTransform = placement.kind === "beside" ? besideArrowTransform(this.side, x, y, placement) : "";
    if (this.lastArrowTransform !== arrowTransform) {
      this.lastArrowTransform = arrowTransform;
      this.arrow.style.transform = arrowTransform;
    }
    const labelTransform = placement.kind === "beside"
      ? `translate(${Math.round(placement.labelLeft - x)}px, ${placement.labelTop - y}px)`
      : this.outsideLabelTransform(x, y, surface);
    if (this.lastLabelTransform !== labelTransform) {
      this.lastLabelTransform = labelTransform;
      this.label.style.transform = labelTransform;
    }
  }

  private outsideLabelTransform(x: number, y: number, surface: ExtremeSurface): string {
    const slot = extremeLabelSlot(this.side, y, surface);
    const left = `min(max(${Math.ceil(slot.minLeft) - x}px, -50%), ${Math.floor(slot.maxRight) - x}px - 100%)`;
    return `translate(${left}, ${slot.top - y}px)`;
  }
}

export class ExtremeTags {
  private readonly high = new Tag("high");
  private readonly low = new Tag("low");

  constructor(parent: HTMLElement) {
    parent.append(this.high.root, this.low.root);
  }

  show(tags: Record<ExtremeSide, ExtremeTag | null> | null, surface: ExtremeSurface): void {
    this.high.show(tags?.high ?? null, surface);
    this.low.show(tags?.low ?? null, surface);
  }

  dispose(): void {
    this.high.root.remove();
    this.low.root.remove();
  }
}
