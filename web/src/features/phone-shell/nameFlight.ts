import { prefersReducedMotion, SHEET_OPEN } from "./sheetMotion";

const NAME = "[data-symbol-name]";
const ROW = "button, a, li, tr, [role='row'], [role='option'], [role='dialog']";
const TARGET_NAME = "[data-testid='phone-stock-name']";

export interface NameFlight {
  readonly source: HTMLElement;
  readonly text: string;
}

export function captureName(pressed: Element | null): NameFlight | null {
  for (let row = pressed?.closest(ROW) ?? null; row !== null; row = row.parentElement?.closest(ROW) ?? null) {
    const names = row.matches(NAME) ? [row] : row.querySelectorAll(NAME);
    if (names.length > 1) return null;
    const source = names[0];
    if (source instanceof HTMLElement) {
      const text = source.textContent?.trim() ?? "";
      return text !== "" && source.getBoundingClientRect().width > 0 ? { source, text } : null;
    }
    if (row.matches("[role='dialog']")) return null;
  }
  return null;
}

function remainingTime(sheet: HTMLElement): number {
  const elapsed = Number(sheet.getAnimations?.()[0]?.currentTime ?? 0);
  return Math.max(0, SHEET_OPEN.duration - elapsed);
}

export function flyName(flight: NameFlight, sheet: HTMLElement): () => void {
  const shell = sheet.parentElement;
  if (shell === null || prefersReducedMotion() || typeof sheet.animate !== "function" || !flight.source.isConnected) return () => {};

  const frame = shell.getBoundingClientRect();
  const from = flight.source.getBoundingClientRect();
  const look = getComputedStyle(flight.source);
  const ghost = document.createElement("span");
  ghost.className = "phone-stock-ghost";
  ghost.dataset.testid = "phone-stock-ghost";
  ghost.setAttribute("aria-hidden", "true");
  ghost.textContent = flight.text;
  Object.assign(ghost.style, {
    left: `${from.left - frame.left}px`,
    top: `${from.top - frame.top}px`,
    height: `${from.height}px`,
    fontFamily: look.fontFamily,
    fontSize: look.fontSize,
    fontWeight: look.fontWeight,
    letterSpacing: look.letterSpacing,
    lineHeight: `${from.height}px`,
    color: look.color,
  });

  let target: HTMLElement | null = null;
  let waiting = 0;
  let animation: Animation | null = null;
  flight.source.style.visibility = "hidden";
  shell.append(ghost);

  const end = () => {
    cancelAnimationFrame(waiting);
    animation?.finished.catch(() => {});
    animation?.cancel();
    ghost.remove();
    flight.source.style.visibility = "";
    if (target) target.style.visibility = "";
  };

  const launch = () => {
    target = sheet.querySelector<HTMLElement>(TARGET_NAME);
    if (target === null) {
      waiting = requestAnimationFrame(launch);
      return;
    }
    if (target.textContent?.trim() !== flight.text) {
      end();
      return;
    }
    const to = target.getBoundingClientRect();
    const risen = sheet.getBoundingClientRect().top - frame.top;
    const goal = getComputedStyle(target);
    const scale = Number.parseFloat(goal.fontSize) / Number.parseFloat(look.fontSize);
    const dx = to.left - from.left;
    const dy = to.top - risen + to.height / 2 - (from.top + from.height / 2);
    target.style.visibility = "hidden";
    animation = ghost.animate(
      [
        { transform: "translate(0px, 0px) scale(1)", color: look.color },
        { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, color: goal.color },
      ],
      { duration: remainingTime(sheet), easing: SHEET_OPEN.easing, fill: "both" },
    );
  };
  launch();
  return end;
}
