import {
  CHAT_WINDOW_DEFAULT_HEIGHT,
  CHAT_WINDOW_DEFAULT_WIDTH,
  CHAT_WINDOW_MIN_HEIGHT,
  CHAT_WINDOW_MIN_WIDTH,
  type ChatWindowRect,
} from "../../stores/commPanel";

export const CHAT_WINDOW_GAP = 8;

export interface ChatBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export type ChatResizeCorner = "nw" | "ne" | "sw" | "se";

function normalizeBounds(bounds: ChatBounds): {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly availW: number;
  readonly availH: number;
  readonly minW: number;
  readonly minH: number;
} {
  const left = Number.isFinite(bounds.left) ? Math.round(bounds.left) : CHAT_WINDOW_GAP;
  const top = Number.isFinite(bounds.top) ? Math.round(bounds.top) : CHAT_WINDOW_GAP;
  const right = Number.isFinite(bounds.right) ? Math.max(left, Math.round(bounds.right)) : left;
  const bottom = Number.isFinite(bounds.bottom) ? Math.max(top, Math.round(bounds.bottom)) : top;
  const availW = Math.max(0, right - left);
  const availH = Math.max(0, bottom - top);
  return {
    left,
    top,
    right,
    bottom,
    availW,
    availH,
    minW: Math.min(CHAT_WINDOW_MIN_WIDTH, availW),
    minH: Math.min(CHAT_WINDOW_MIN_HEIGHT, availH),
  };
}

export function defaultChatWindowRect(bounds: ChatBounds): ChatWindowRect {
  const area = normalizeBounds(bounds);
  const width = Math.min(area.availW, Math.max(area.minW, CHAT_WINDOW_DEFAULT_WIDTH));
  const height = Math.min(area.availH, Math.max(area.minH, CHAT_WINDOW_DEFAULT_HEIGHT));
  return {
    x: area.right - width,
    y: area.top,
    width,
    height,
  };
}

export function clampChatWindowRect(rect: ChatWindowRect, bounds: ChatBounds): ChatWindowRect {
  const area = normalizeBounds(bounds);
  const fallback = defaultChatWindowRect(bounds);
  const rawW = Number.isFinite(rect.width) ? Math.round(rect.width) : fallback.width;
  const rawH = Number.isFinite(rect.height) ? Math.round(rect.height) : fallback.height;
  const width = Math.min(area.availW, Math.max(area.minW, rawW));
  const height = Math.min(area.availH, Math.max(area.minH, rawH));
  const maxX = Math.max(area.left, area.right - width);
  const maxY = Math.max(area.top, area.bottom - height);
  const rawX = Number.isFinite(rect.x) ? Math.round(rect.x) : fallback.x;
  const rawY = Number.isFinite(rect.y) ? Math.round(rect.y) : fallback.y;
  return {
    x: Math.min(maxX, Math.max(area.left, rawX)),
    y: Math.min(maxY, Math.max(area.top, rawY)),
    width,
    height,
  };
}

export function moveChatWindowRect(
  start: ChatWindowRect,
  dx: number,
  dy: number,
  bounds: ChatBounds,
): ChatWindowRect {
  const deltaX = Number.isFinite(dx) ? dx : 0;
  const deltaY = Number.isFinite(dy) ? dy : 0;
  return clampChatWindowRect(
    {
      x: start.x + deltaX,
      y: start.y + deltaY,
      width: start.width,
      height: start.height,
    },
    bounds,
  );
}

export function resizeChatWindowRect(
  start: ChatWindowRect,
  corner: ChatResizeCorner,
  dx: number,
  dy: number,
  bounds: ChatBounds,
): ChatWindowRect {
  const area = normalizeBounds(bounds);
  const base = clampChatWindowRect(start, bounds);
  const deltaX = Number.isFinite(dx) ? dx : 0;
  const deltaY = Number.isFinite(dy) ? dy : 0;
  const baseRight = base.x + base.width;
  const baseBottom = base.y + base.height;

  let x = base.x;
  let width = base.width;
  if (corner === "nw" || corner === "sw") {
    const desiredLeft = Math.round(base.x + deltaX);
    x = Math.min(baseRight - area.minW, Math.max(area.left, desiredLeft));
    width = baseRight - x;
  } else {
    const desiredRight = Math.round(baseRight + deltaX);
    const nextRight = Math.max(base.x + area.minW, Math.min(area.right, desiredRight));
    width = nextRight - base.x;
  }

  let y = base.y;
  let height = base.height;
  if (corner === "nw" || corner === "ne") {
    const desiredTop = Math.round(base.y + deltaY);
    y = Math.min(baseBottom - area.minH, Math.max(area.top, desiredTop));
    height = baseBottom - y;
  } else {
    const desiredBottom = Math.round(baseBottom + deltaY);
    const nextBottom = Math.max(base.y + area.minH, Math.min(area.bottom, desiredBottom));
    height = nextBottom - base.y;
  }

  return { x, y, width, height };
}
