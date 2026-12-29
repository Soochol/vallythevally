import type { WindowId } from "../../layout/kinds";
import { reducesMotion } from "../../lib/motion";

function placeEnds(drop: HTMLElement, from: DOMRect, to: DOMRect): void {
  drop.style.setProperty("--from-x", `${from.left}px`);
  drop.style.setProperty("--from-y", `${from.top}px`);
  drop.style.setProperty("--from-w", `${from.width}px`);
  drop.style.setProperty("--from-h", `${from.height}px`);
  drop.style.setProperty("--to-x", `${to.left}px`);
  drop.style.setProperty("--to-y", `${to.top}px`);
  drop.style.setProperty("--to-w", `${to.width}px`);
  drop.style.setProperty("--to-h", `${to.height}px`);
}

export function pourIntoTab(from: DOMRect, window: WindowId): void {
  if (reducesMotion()) return;
  requestAnimationFrame(() => {
    const tab = document.getElementById(`window-tab-${window}`);
    if (!tab) return;
    const drop = document.createElement("span");
    drop.className = "window-pour";
    drop.setAttribute("aria-hidden", "true");
    placeEnds(drop, from, tab.getBoundingClientRect());
    drop.addEventListener("animationend", () => drop.remove());
    document.body.append(drop);
  });
}
