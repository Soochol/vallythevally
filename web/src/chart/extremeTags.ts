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

export const EXTREME_LANE_PX = MARK_CLEARANCE_PX + LABEL_HEIGHT_PX + 1;
export const MARK_LANE_PX = 24;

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

export function extremeShift(side: ExtremeSide, x: number, y: number, labelWidth: number, surface: ExtremeSurface): number {
  const direction = side === "high" ? -1 : 1;
  const depth = MARK_CLEARANCE_PX + LABEL_HEIGHT_PX;
  const room = Math.max(0, (side === "high" ? y : surface.paneHeight - y) - depth);
  const near = surface.marks
    .map((box) => (side === "high"
      ? { left: box.left, right: box.right, from: y - box.bottom, to: y - box.top }
      : { left: box.left, right: box.right, from: box.top - y, to: box.bottom - y }))
    .sort((a, b) => a.from - b.from);
  let shift = 0;
  for (const box of near) {
    const slot = extremeLabelSlot(side, y + direction * shift, surface);
    const left = Math.min(Math.max(slot.minLeft, x - labelWidth / 2), slot.maxRight - labelWidth);
    if (box.right <= left || left + labelWidth <= box.left) continue;
    if (box.from < shift + depth && shift < box.to) shift = box.to;
  }
  return Math.ceil(Math.min(shift, room));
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
    const shift = surface.marks.length === 0 ? 0 : extremeShift(this.side, x, y, (this.labelWidth ??= this.label.offsetWidth), surface);
    const moved = this.side === "high" ? -shift : shift;
    const arrowTransform = moved === 0 ? "" : `translateY(${moved}px)`;
    if (this.lastArrowTransform !== arrowTransform) {
      this.lastArrowTransform = arrowTransform;
      this.arrow.style.transform = arrowTransform;
    }
    const slot = extremeLabelSlot(this.side, y + moved, surface);
    const left = `min(max(${Math.ceil(slot.minLeft) - x}px, -50%), ${Math.floor(slot.maxRight) - x}px - 100%)`;
    const labelTransform = `translate(${left}, ${slot.top - y}px)`;
    if (this.lastLabelTransform !== labelTransform) {
      this.lastLabelTransform = labelTransform;
      this.label.style.transform = labelTransform;
    }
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
