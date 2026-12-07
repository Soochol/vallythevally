import type { WatchColumn } from "../../lib/watchlist";
import { fitByPriority } from "../list/fitByPriority";
import { LIST_COLUMN_GAP, LIST_EDGE, LIST_PRICE_WIDTH, LIST_RATE_WIDTH } from "../list/listRow";

export type WatchVariant = "desktop" | "phone";

const WIDTH: Record<WatchVariant, Record<WatchColumn, number>> = {
  desktop: { price: LIST_PRICE_WIDTH, change: 60, changeRate: LIST_RATE_WIDTH, tradedValue: 62, volume: 54, program: 64, whale: 64 },
  phone: { price: 76, change: 60, changeRate: LIST_RATE_WIDTH, tradedValue: 58, volume: 52, program: 60, whale: 60 },
};
const NAME_MIN = 96;
const NAME_MAX = 220;
const BASE_ROW_FONT_PX = 13;

const scaled = (px: number, rowFontPx: number) => Math.ceil((px * Math.max(rowFontPx, BASE_ROW_FONT_PX)) / BASE_ROW_FONT_PX);
const columnWidth = (variant: WatchVariant, column: WatchColumn, rowFontPx: number) =>
  variant === "desktop" ? scaled(WIDTH.desktop[column], rowFontPx) : WIDTH.phone[column];

const KEEP_ORDER: readonly WatchColumn[] = ["price", "changeRate", "tradedValue", "program", "whale", "change", "volume"];

export const columnTemplate = (variant: WatchVariant, columns: readonly WatchColumn[], rowFontPx: number) =>
  [variant === "desktop" ? `minmax(${scaled(NAME_MIN, rowFontPx)}px, ${scaled(NAME_MAX, rowFontPx)}px)` : "minmax(0,1fr)", ...columns.map((c) => `${columnWidth(variant, c, rowFontPx)}px`)].join(" ");

export const WATCH_GROUPED_LEFT_PX = 20;

const rowEdgeTotal = (edgePx: number, grouped: boolean) => (grouped ? WATCH_GROUPED_LEFT_PX : edgePx) + edgePx;

export const fittedWidth = (columns: readonly WatchColumn[], rowFontPx: number, edgePx = LIST_EDGE, grouped = false) =>
  rowEdgeTotal(edgePx, grouped) + scaled(NAME_MIN, rowFontPx) + columns.reduce((w, c) => w + LIST_COLUMN_GAP + columnWidth("desktop", c, rowFontPx), 0);

export const watchMinColumnWidth = (rowFontPx: number, edgePx = LIST_EDGE, grouped = false) =>
  fittedWidth(["price"], rowFontPx, edgePx, grouped);

export const watchAutoColumnWidth = (rowFontPx: number, edgePx = LIST_EDGE, grouped = false) =>
  fittedWidth(["price", "changeRate"], rowFontPx, edgePx, grouped);

export const WATCH_MIN_COLUMN_WIDTH = watchMinColumnWidth(BASE_ROW_FONT_PX);
export const WATCH_AUTO_COLUMN_WIDTH = watchAutoColumnWidth(BASE_ROW_FONT_PX);

export const fitColumnsAt = (rowFontPx: number, edgePx = LIST_EDGE, grouped = false) => (columns: readonly WatchColumn[], width: number): readonly WatchColumn[] =>
  fitByPriority(columns, { keepOrder: KEEP_ORDER, fits: (kept) => fittedWidth(kept, rowFontPx, edgePx, grouped) <= width, minKept: 1 });
