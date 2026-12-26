export interface SheetParts {
  readonly sheet: HTMLElement;
  readonly stage: HTMLElement;
  readonly dim: HTMLElement;
}

export interface SheetTiming {
  readonly duration: number;
  readonly easing: string;
}

export const SHEET_OPEN: SheetTiming = { duration: 380, easing: "cubic-bezier(.25,1,.5,1)" };
export const SHEET_CLOSE: SheetTiming = { duration: 280, easing: "cubic-bezier(.32,.72,0,1)" };
export const SHEET_SNAP: SheetTiming = { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" };

const STAGE_SHRINK = 0.06;
const STAGE_RADIUS_PX = 30;
const DIM_OPACITY = 0.55;

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function framesAt(offset: number, height: number): Record<keyof SheetParts, Keyframe> {
  const progress = height > 0 ? Math.min(1, Math.max(0, 1 - offset / height)) : 1;
  return {
    sheet: { transform: `translateY(${offset}px)` },
    stage: { transform: `scale(${1 - STAGE_SHRINK * progress})`, borderRadius: `${STAGE_RADIUS_PX * progress}px` },
    dim: { opacity: DIM_OPACITY * progress },
  };
}

export function placeSheet(parts: SheetParts, offset: number): void {
  const frames = framesAt(offset, parts.sheet.offsetHeight);
  parts.sheet.style.transform = String(frames.sheet.transform);
  parts.stage.style.transform = String(frames.stage.transform);
  parts.stage.style.borderRadius = String(frames.stage.borderRadius);
  parts.dim.style.opacity = String(frames.dim.opacity);
}

export function restSheet(parts: SheetParts): void {
  parts.sheet.style.transform = "";
  parts.stage.style.transform = "";
  parts.stage.style.borderRadius = "";
  parts.dim.style.opacity = "";
}

export function shownOffset(sheet: HTMLElement): number {
  const transform = getComputedStyle(sheet).transform;
  if (!transform || transform === "none" || typeof DOMMatrixReadOnly === "undefined") return 0;
  return new DOMMatrixReadOnly(transform).m42;
}

export function moveSheet(parts: SheetParts, from: number, to: number, timing: SheetTiming, done: () => void): () => void {
  const finish = () => {
    if (to === 0) restSheet(parts);
    else placeSheet(parts, to);
  };
  if (prefersReducedMotion() || typeof parts.sheet.animate !== "function") {
    finish();
    done();
    return () => {};
  }
  const height = parts.sheet.offsetHeight;
  const start = framesAt(from, height);
  const end = framesAt(to, height);
  const options: KeyframeAnimationOptions = { duration: timing.duration, easing: timing.easing, fill: "both" };
  const animations = (["sheet", "stage", "dim"] as const).map((part) => parts[part].animate([start[part], end[part]], options));
  const stop = () => {
    for (const animation of animations) {
      animation.onfinish = null;
      animation.finished.catch(() => {});
      animation.cancel();
    }
  };
  animations[0]!.onfinish = () => {
    finish();
    stop();
    done();
  };
  return stop;
}
