import { reducesMotion } from "../../lib/motion";
import { planeTransform, type PlaneGeometry } from "./geometry";

const ARRIVAL_MS = 300;

let pending: PlaneGeometry | null = null;

export async function arriveFrom(plane: PlaneGeometry, open: () => Promise<void>): Promise<void> {
  pending = plane;
  try { await open(); }
  finally { pending = null; }
}

export function playArrival(element: HTMLElement | null): void {
  if (!pending || !element || reducesMotion()) return;
  element.animate([{ transform: planeTransform(pending) }, { transform: "none" }], { duration: ARRIVAL_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" });
}
