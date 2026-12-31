import type { Watchlist } from "../../api/generated/Watchlist";
import type { WatchRowRef } from "../../lib/watchlist";

export type WatchMenuMark = "symbol" | "memo" | "top" | "removeHere" | "remove" | `group:${string}`;

export type WatchSpotMark = "symbol" | "memo" | "groupTop" | "erase";

export type WatchRowHint = "leaving" | { readonly gap: string };

export interface WatchMenuPreview {
  readonly list: Watchlist;
  readonly row: WatchRowRef;
  readonly name: string;
  readonly mark: WatchMenuMark;
}

const SYMBOL_GAP: WatchRowHint = { gap: "여기에 종목" };
const MEMO_GAP: WatchRowHint = { gap: "여기에 메모" };

export function gapHintOf({ mark, name }: WatchMenuPreview): WatchRowHint {
  if (mark === "symbol") return SYMBOL_GAP;
  return mark === "memo" ? MEMO_GAP : { gap: name };
}

export const spotGapText = (mark: WatchSpotMark): string | null => (mark === "symbol" ? "여기에 종목" : mark === "memo" ? "여기에 메모" : null);

export function rowHintOf(preview: WatchMenuPreview | null, gap: WatchRowHint | null, listId: string, { code, groupId }: WatchRowRef): WatchRowHint | null {
  if (preview === null || preview.list.id !== listId) return null;
  const { list, row, mark } = preview;
  const picked = row.code === code && row.groupId === groupId;
  if (mark === "symbol" || mark === "memo") return picked ? gap : null;
  if (mark === "remove") return row.code === code ? "leaving" : null;
  if (picked) return "leaving";
  const first = list.groups[0];
  return mark === "top" && first?.id === groupId && first.symbols[0] === code ? gap : null;
}
