export const SWIPE_MS = 260;
export const SWIPE_EASING = "cubic-bezier(.2, .8, .2, 1)";
export const SWIPE_LOCK_PX = 8;
export const SWIPE_DISTANCE_PX = 90;
export const SWIPE_VELOCITY_PX_MS = 0.45;
export const SWIPE_EDGE_RESISTANCE = 0.28;

export const swipeOffset = (dx: number, hasNeighbor: boolean): number => (hasNeighbor ? dx : dx * SWIPE_EDGE_RESISTANCE);

export const settleSwipe = (dx: number, velocity: number): boolean =>
  Math.abs(dx) > SWIPE_DISTANCE_PX || (Math.abs(velocity) > SWIPE_VELOCITY_PX_MS && Math.sign(velocity) === Math.sign(dx));
