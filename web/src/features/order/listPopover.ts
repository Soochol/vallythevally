import type { Rect } from "../../ui/position";

const LIST_MAX_WIDTH = 360;
export const ACCOUNT_LIST_MAX_WIDTH = 400;
const COMPACT_LIST_WIDTH = 372;
const LIST_MARGIN = 8;

const WINDOW_BOX = ".od, .no-win, .window-frame, [data-dock-group]";

export const listWindowOf = (opener: HTMLElement | null) => opener?.closest(WINDOW_BOX)?.getBoundingClientRect();

export const listWidthIn = (window: DOMRect, maxWidth = LIST_MAX_WIDTH) => Math.min(window.width - 2 * LIST_MARGIN, maxWidth);

export const isCompactList = (width: number) => width < COMPACT_LIST_WIDTH;

export function listAnchorRect(opener: HTMLElement | null, maxWidth = LIST_MAX_WIDTH): Rect | undefined {
  const button = opener?.getBoundingClientRect();
  const window = listWindowOf(opener);
  if (!button || !window) return undefined;
  const left = Math.max(window.left + LIST_MARGIN, Math.min(button.left, window.right - LIST_MARGIN - listWidthIn(window, maxWidth)));
  return { left, right: left, top: button.top, bottom: button.bottom };
}
