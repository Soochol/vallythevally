const FLIGHT_MS = 560;
const FLIGHT_GAP_MS = 38;
const FLIGHT_EASE = "cubic-bezier(0.45, 0.1, 0.3, 1)";
const MAX_FLIGHTS = 16;
const ARC_RISE = 26;
const BASE_SIZE = 24;

export type DropRects = ReadonlyMap<string, DOMRect>;

const centerOf = (rect: DOMRect) => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, scale: rect.width / BASE_SIZE });

const placed = (x: number, y: number, scale: number): string => `translate(${x}px, ${y}px) scale(${scale})`;

export function dropRectsIn(box: HTMLElement): DropRects {
  const rects = new Map<string, DOMRect>();
  for (const drop of box.querySelectorAll<HTMLElement>("[data-drop-key]")) {
    const rect = drop.getBoundingClientRect();
    if (rect.width > 1) rects.set(drop.dataset.dropKey!, rect);
  }
  return rects;
}

export function pourDrops(from: DropRects, list: HTMLElement, overlay: HTMLElement): () => void {
  if (typeof overlay.animate !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return () => undefined;
  const view = list.getBoundingClientRect();
  const landings: (() => void)[] = [];
  for (const target of list.querySelectorAll<HTMLElement>("[data-land-key]")) {
    const start = from.get(target.dataset.landKey!);
    const end = target.getBoundingClientRect();
    if (start === undefined || end.bottom > view.bottom || landings.length >= MAX_FLIGHTS) continue;
    const flying = document.createElement("i");
    flying.className = "cal-dot";
    flying.dataset.kind = target.dataset.kind;
    overlay.append(flying);
    target.style.visibility = "hidden";
    const a = centerOf(start);
    const b = centerOf(end);
    const flight = flying.animate(
      [
        { transform: placed(a.x, a.y, a.scale) },
        { transform: placed(a.x + (b.x - a.x) * 0.55, Math.min(a.y, b.y) + Math.abs(b.y - a.y) * 0.35 - ARC_RISE, Math.max(a.scale, b.scale) * 1.05), offset: 0.5 },
        { transform: placed(b.x, b.y, b.scale) },
      ],
      { duration: FLIGHT_MS, delay: landings.length * FLIGHT_GAP_MS, easing: FLIGHT_EASE, fill: "both" },
    );
    const land = () => {
      target.style.visibility = "";
      flying.remove();
    };
    flight.onfinish = land;
    landings.push(() => {
      flight.onfinish = null;
      flight.cancel();
      land();
    });
  }
  return () => landings.forEach((land) => land());
}
