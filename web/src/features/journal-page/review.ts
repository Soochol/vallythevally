import type { JournalNote, JournalQuickFilter, JournalTrade } from "./journalTypes";

export function isReviewed(trade: JournalTrade, saved: JournalNote | undefined): boolean {
  if (saved === undefined) return false;
  return saved.memo.trim() !== "" || saved.tags.some((tag) => !trade.defaultTags.includes(tag));
}

export function matchesQuick(trade: JournalTrade, quick: JournalQuickFilter, reviewed: (trade: JournalTrade) => boolean): boolean {
  if (trade.held !== undefined && (quick === "intraday" || quick === "swing")) return false;
  if (quick === "intraday") return !trade.swing;
  if (quick === "swing") return trade.swing;
  if (quick === "scaled") return trade.styleIdx !== 0;
  if (quick === "unreviewed") return !reviewed(trade);
  return true;
}

export function nextUnreviewed(
  ordered: readonly JournalTrade[],
  currentId: string,
  reviewed: (trade: JournalTrade) => boolean,
): JournalTrade | null {
  const at = ordered.findIndex((trade) => trade.id === currentId);
  const rotated = [...ordered.slice(at + 1), ...ordered.slice(0, Math.max(0, at))];
  return rotated.find((trade) => trade.id !== currentId && !reviewed(trade)) ?? null;
}
