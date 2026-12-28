import { useEffect } from "react";

const PLATE_MIN_WIDTH = 30;
const PLATE_OVERHANG = 3;
const GAP_CROSSING_MS = 120;

function headButtonAt(target: EventTarget | null): { actions: HTMLElement; button: HTMLButtonElement } | null {
  if (!(target instanceof Element)) return null;
  const button = target.closest<HTMLButtonElement>(".window-actions button");
  const actions = button?.closest<HTMLElement>(".window-actions");
  if (!button || !actions || button.disabled || button.getAttribute("aria-disabled") === "true") return null;
  const popover = button.closest("[popover]");
  return popover && actions.contains(popover) ? null : { actions, button };
}

function placePlate(actions: HTMLElement, button: HTMLButtonElement): void {
  const frame = actions.getBoundingClientRect();
  const box = button.getBoundingClientRect();
  const width = Math.max(PLATE_MIN_WIDTH, box.width + 2 * PLATE_OVERHANG);
  actions.style.setProperty("--plate-end", `${frame.right - box.right + (box.width - width) / 2}px`);
  actions.style.setProperty("--plate-y", `${box.top - frame.top + box.height / 2}px`);
  actions.style.setProperty("--plate-w", `${width}px`);
}

export function useHeadPlate(): void {
  useEffect(() => {
    let lit: HTMLElement | null = null;
    let leaving = 0;
    const clear = () => {
      window.clearTimeout(leaving);
      leaving = 0;
      lit?.removeAttribute("data-plate");
      lit = null;
    };
    const follow = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const found = headButtonAt(event.target);
      if (!found) {
        if (lit && leaving === 0) leaving = window.setTimeout(clear, GAP_CROSSING_MS);
        return;
      }
      window.clearTimeout(leaving);
      leaving = 0;
      const gliding = lit === found.actions;
      if (!gliding) clear();
      placePlate(found.actions, found.button);
      found.actions.dataset.plate = gliding ? "gliding" : "still";
      lit = found.actions;
    };
    document.addEventListener("pointerover", follow);
    document.documentElement.addEventListener("pointerleave", clear);
    return () => {
      document.removeEventListener("pointerover", follow);
      document.documentElement.removeEventListener("pointerleave", clear);
      clear();
    };
  }, []);
}
