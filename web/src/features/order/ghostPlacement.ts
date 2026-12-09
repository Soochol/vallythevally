export interface Viewport {
  readonly width: number;
  readonly height: number;
}

export const GHOST_OFFSET_PX = 10;
export const GHOST_MAX_WIDTH_PX = 320;
export const GHOST_MAX_HEIGHT_PX = 64;

const beside = (pointer: number, extent: number, room: number): string => {
  const overflows = pointer + GHOST_OFFSET_PX + room > extent;
  return overflows && pointer > extent / 2 ? `calc(-100% - ${GHOST_OFFSET_PX}px)` : `${GHOST_OFFSET_PX}px`;
};

export const ghostTransform = (x: number, y: number, viewport: Viewport): string =>
  `translate3d(${x}px, ${y}px, 0) translate(${beside(x, viewport.width, GHOST_MAX_WIDTH_PX)}, ${beside(y, viewport.height, GHOST_MAX_HEIGHT_PX)})`;
