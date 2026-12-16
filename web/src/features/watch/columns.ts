import { WATCH_EXTRA_COLUMNS, type WatchExtraColumn } from "../../lib/watchlist";
import { fitByPriority } from "../list/fitByPriority";
import { LIST_COLUMN_GAP, LIST_EDGE, LIST_MARK_WIDTH, LIST_NAME_COMFORT, LIST_NAME_MIN, LIST_PRICE_WIDTH, LIST_QUOTE_WIDTH } from "../list/listRow";

export type WatchVariant = "desktop" | "phone";

const EXTRA_WIDTH = 64;
const AUTO_NAME_WIDTH = 130;
const BASE_ROW_FONT_PX = 13;

const scaled = (px: number, rowFontPx: number) => Math.ceil((px * Math.max(rowFontPx, BASE_ROW_FONT_PX)) / BASE_ROW_FONT_PX);
const quoteWidth = (withChange: boolean, rowFontPx: number) => scaled(withChange ? LIST_QUOTE_WIDTH : LIST_PRICE_WIDTH, rowFontPx);

export interface WatchFit {
  readonly shown: readonly WatchExtraColumn[];
  readonly withChange: boolean;
}

export const columnTemplate = ({ shown, withChange }: WatchFit, rowFontPx: number) =>
  [`${LIST_MARK_WIDTH}px`, "minmax(0,1fr)", ...shown.map(() => `${scaled(EXTRA_WIDTH, rowFontPx)}px`), `${quoteWidth(withChange, rowFontPx)}px`].join(" ");

const widthWithName = (nameWidth: number, { shown, withChange }: WatchFit, rowFontPx: number, edgePx: number) =>
  edgePx * 2
  + LIST_MARK_WIDTH
  + LIST_COLUMN_GAP + scaled(nameWidth, rowFontPx)
  + shown.length * (LIST_COLUMN_GAP + scaled(EXTRA_WIDTH, rowFontPx))
  + LIST_COLUMN_GAP + quoteWidth(withChange, rowFontPx);

export const fittedWidth = (shown: readonly WatchExtraColumn[], rowFontPx: number, edgePx = LIST_EDGE) =>
  widthWithName(LIST_NAME_MIN, { shown, withChange: false }, rowFontPx, edgePx);

export const changeFittedWidth = (shown: readonly WatchExtraColumn[], rowFontPx: number, edgePx = LIST_EDGE) =>
  widthWithName(LIST_NAME_COMFORT, { shown, withChange: true }, rowFontPx, edgePx);

export const watchMinColumnWidth = (rowFontPx: number, edgePx = LIST_EDGE) => fittedWidth([], rowFontPx, edgePx);

export const watchAutoColumnWidth = (rowFontPx: number, edgePx = LIST_EDGE) =>
  widthWithName(AUTO_NAME_WIDTH, { shown: [], withChange: false }, rowFontPx, edgePx);

export const WATCH_MIN_COLUMN_WIDTH = watchMinColumnWidth(BASE_ROW_FONT_PX);
export const WATCH_AUTO_COLUMN_WIDTH = watchAutoColumnWidth(BASE_ROW_FONT_PX);

export function fitWatchRow(chosen: readonly WatchExtraColumn[], width: number, rowFontPx: number, edgePx = LIST_EDGE): WatchFit {
  const shown = fitByPriority(chosen, { keepOrder: WATCH_EXTRA_COLUMNS, fits: (kept) => fittedWidth(kept, rowFontPx, edgePx) <= width });
  return { shown, withChange: changeFittedWidth(shown, rowFontPx, edgePx) <= width };
}
