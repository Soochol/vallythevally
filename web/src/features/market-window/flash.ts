import { BAR_SLIDE_MS, FLASH, reducesMotion, shouldReplay } from "../../lib/motion";

const CHANGE_FADE_MS = FLASH.note * 0.3;
const CHANGE_HOLD_MS = FLASH.note - CHANGE_FADE_MS;
const CHANGE_FADE: Keyframe[] = [{ opacity: 1, easing: "ease-out" }, { opacity: 0 }];
const GLOW_FADE_MS = FLASH.tick;
const GLOW_FADE: Keyframe[] = [
  { backgroundColor: "color-mix(in srgb, var(--text) 15%, transparent)", easing: "ease-out" },
  { backgroundColor: "transparent" },
];

const lastSlideAt = new WeakMap<Element, number>();
const lastReplayAt = new WeakMap<Element, number>();
const running = new WeakMap<Element, Animation>();
const pendingFade = new WeakMap<Element, ReturnType<typeof setTimeout>>();

function restarts(element: Element): boolean {
  const now = performance.now();
  if (!shouldReplay(lastReplayAt.get(element) ?? null, now)) return false;
  lastReplayAt.set(element, now);
  running.get(element)?.cancel();
  return true;
}

export function replayChangeFade(element: HTMLElement | null): void {
  if (element === null || typeof element.animate !== "function" || !restarts(element)) return;
  clearTimeout(pendingFade.get(element));
  element.style.opacity = "";
  pendingFade.set(element, setTimeout(() => {
    if (!element.isConnected) return;
    const animation = element.animate(CHANGE_FADE, { duration: CHANGE_FADE_MS });
    running.set(element, animation);
    animation.onfinish = () => {
      element.style.opacity = "0";
    };
  }, CHANGE_HOLD_MS));
}

export function replayGlow(element: Element | null): void {
  if (element === null || typeof element.animate !== "function" || reducesMotion() || !restarts(element)) return;
  running.set(element, element.animate(GLOW_FADE, { duration: GLOW_FADE_MS }));
}

export function markRapidSlide(bar: HTMLElement | null): void {
  if (bar === null) return;
  const now = performance.now();
  bar.toggleAttribute("data-rapid", now - (lastSlideAt.get(bar) ?? -Infinity) < BAR_SLIDE_MS);
  lastSlideAt.set(bar, now);
}
