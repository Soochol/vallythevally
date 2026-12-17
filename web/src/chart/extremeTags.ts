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

const MARK_CLEARANCE_PX = 9;
const LABEL_HEIGHT_PX = 16;
const PANE_EDGE_PX = 8;
const LEGEND_GAP_PX = 8;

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

class Tag {
  readonly root = document.createElement("div");
  private readonly price = document.createElement("b");
  private readonly change = document.createElement("em");
  private readonly label = document.createElement("span");
  private lastHidden = true;
  private lastTransform = "";
  private lastLabelTransform = "";

  constructor(private readonly side: ExtremeSide) {
    this.root.className = "chart-extreme";
    this.root.dataset.extreme = side;
    this.root.hidden = true;
    this.label.append(this.price, " ", this.change);
    this.root.append(document.createElement("i"), this.label);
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
    if (this.price.textContent !== tag.price) this.price.textContent = tag.price;
    if (this.change.textContent !== change) this.change.textContent = change;
    const slot = extremeLabelSlot(this.side, y, surface);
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
