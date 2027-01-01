import { RELEASE_ITEM_KINDS, type ReleaseItem, type ReleaseNote, type ReleaseNotes } from "../../api/releaseNotes";
import { formatKstClock } from "../../lib/time";

export const SHOWN_ITEMS = 3;
const POPUP_FROM = "20:00";

export const unreadReleases = ({ releases, readThroughMs }: ReleaseNotes): readonly ReleaseNote[] =>
  releases.filter((release) => (release.publishedAtMs ?? 0) > readThroughMs);

export const popupRelease = ({ releases, readThroughMs, popupThroughMs }: ReleaseNotes): ReleaseNote | null =>
  releases.find((release) => release.big && (release.publishedAtMs ?? 0) > Math.max(readThroughMs, popupThroughMs)) ?? null;

export const newestPublishedAt = (releases: readonly ReleaseNote[]): number =>
  releases.reduce((latest, release) => Math.max(latest, release.publishedAtMs ?? 0), 0);

export const itemsOf = (releases: readonly ReleaseNote[]): readonly ReleaseItem[] => releases.flatMap((release) => release.items);

export const itemsByKind = (items: readonly ReleaseItem[]): readonly { readonly label: string; readonly items: readonly ReleaseItem[] }[] =>
  RELEASE_ITEM_KINDS.map(({ id, label }) => ({ label, items: items.filter((item) => item.kind === id) })).filter((group) => group.items.length > 0);

export function releaseSummary({ items }: ReleaseNote): string {
  const [first] = items;
  if (first === undefined) return "";
  return items.length === 1 ? first.title : `${first.title} 외 ${items.length - 1}개`;
}

export const mayPopUp = (nowSec: number, closedToday: boolean): boolean => closedToday || formatKstClock(nowSec) >= POPUP_FROM;
