export type Side = "bottom" | "top" | "right" | "left";
export type Placement = Side | "left-center" | "left-end" | "right-center" | "bottom-center" | "bottom-end" | "top-center";
export interface Rect { left: number; top: number; right: number; bottom: number }
export const OVERLAY_GAP = 8;
export const belowTopbar = (): number => (document.querySelector(".desktop-topbar")?.getBoundingClientRect().bottom ?? 0) + OVERLAY_GAP;
export function placeOverlay(anchor: Rect, box: { width: number; height: number }, viewport: { width: number; height: number }, preferred: Placement = "bottom", gap = OVERLAY_GAP) {
  const room = { bottom: viewport.height - anchor.bottom, top: anchor.top, right: viewport.width - anchor.right, left: anchor.left };
  const wanted: Side = preferred === "left-center" || preferred === "left-end" ? "left" : preferred === "right-center" ? "right" : preferred === "bottom-center" || preferred === "bottom-end" ? "bottom" : preferred === "top-center" ? "top" : preferred;
  const opposite = { bottom: "top", top: "bottom", right: "left", left: "right" } as const;
  const needed = (side: Side) => (side === "top" || side === "bottom" ? box.height : box.width) + gap * 2;
  const flip = opposite[wanted];
  const side = room[wanted] < needed(wanted) && room[flip] > room[wanted] ? flip : wanted;
  const alongside = preferred === "left-end" ? anchor.bottom - box.height : preferred === "left-center" || preferred === "right-center" ? (anchor.top + anchor.bottom - box.height) / 2 : anchor.top;
  const along = preferred === "bottom-center" || preferred === "top-center" ? (anchor.left + anchor.right - box.width) / 2 : preferred === "bottom-end" ? anchor.right - box.width : anchor.left;
  const x = side === "right" ? anchor.right + gap : side === "left" ? anchor.left - box.width - gap : along;
  const y = side === "bottom" ? anchor.bottom + gap : side === "top" ? anchor.top - box.height - gap : alongside;
  return { left: Math.max(gap, Math.min(x, viewport.width - box.width - gap)), top: Math.max(gap, Math.min(y, viewport.height - box.height - gap)), side };
}
export function menuIndex(labels: readonly string[], current: number, key: string, query = ""): number {
  if (!labels.length) return -1;
  if (key === "Home") return 0;
  if (key === "End") return labels.length - 1;
  if (key === "ArrowDown") return (current + 1 + labels.length) % labels.length;
  if (key === "ArrowUp") return (current - 1 + labels.length) % labels.length;
  if (query) {
    for (let step = 1; step <= labels.length; step++) {
      const index = (current + step + labels.length) % labels.length;
      if (labels[index]?.toLocaleLowerCase().startsWith(query.toLocaleLowerCase())) return index;
    }
  }
  return current;
}
