import type { KstDate } from "../api/generated/KstDate";
import type { Market } from "../api/generated/Market";
import type { PatternMatchItem } from "../api/generated/PatternMatchItem";
import type { PatternReferenceSummary } from "../api/generated/PatternReferenceSummary";
import type { PatternSearchStats } from "../api/generated/PatternSearchStats";
import type { SavedMiniBar } from "../api/generated/SavedMiniBar";
import type { SavedPatternSnapshotItem } from "../api/generated/SavedPatternSnapshotItem";
import type { SimilarWindowFilters } from "../api/generated/SimilarWindowFilters";
import { caseKeyOf, lastBarLabelOf, toMiniBars, type CaseKey } from "./similarExplain";
import type { WindowId } from "../layout/kinds";
import type { ChartWindowState, SimilarWindowState } from "./layout";

export const MAX_SIMILAR_HISTORY = 5;
export const MAX_SIMILAR_BOOKMARKS = 30;
export const MAX_SIMILAR_SNAPSHOT_ITEMS = 30;

export type SimilarSort = "score" | "recent";

export interface SavedExtraMeta {
  readonly lastBarLabel: string | null;
  readonly miniBars: readonly SavedMiniBar[];
}

export interface SnapshotContext {
  readonly id: string;
  readonly savedLastDay: KstDate | null;
  readonly savedAt: number;
}

export interface SearchSession {
  readonly id: string;
  readonly reference: PatternReferenceSummary;
  readonly market: Market | null;
  readonly filters: SimilarWindowFilters;
  readonly matches: readonly PatternMatchItem[];
  readonly scanned: PatternSearchStats;
  readonly generation: number;
  readonly lastDay: KstDate | null;
  readonly elapsedMs: number;
  readonly cached: boolean;
  readonly cursorKey: CaseKey | null;
  readonly scrollTop: number;
  readonly bookmarks: readonly CaseKey[];
  readonly sort: SimilarSort;
  readonly starredOnly: boolean;
  readonly libId: string | null;
  readonly libName: string | null;
  readonly dirty: boolean;
  readonly snapshotOf: SnapshotContext | null;
  readonly newAfterDay: KstDate | null;
  readonly savedExtras: readonly PatternMatchItem[];
  readonly extraMeta: Readonly<Record<CaseKey, SavedExtraMeta>>;
}

export type SimilarResume = { readonly kind: "ref" } | { readonly kind: "case"; readonly key: CaseKey };

export type SimilarNav =
  | { readonly kind: "ref" }
  | { readonly kind: "case"; readonly key: CaseKey; readonly cellId: WindowId }
  | { readonly kind: "free"; readonly resume: SimilarResume | null; readonly cellId: WindowId; readonly dismissed?: boolean };

export interface SimilarWindowEntry {
  readonly session: SearchSession | null;
  readonly history: readonly SearchSession[];
  readonly nav: SimilarNav;
  readonly status: "idle" | "loading" | "error";
  readonly error: string | null;
}

export interface VisibleMatchRow {
  readonly match: PatternMatchItem;
  readonly key: CaseKey;
  readonly rank: number;
  readonly bookmarked: boolean;
  readonly isNew: boolean;
  readonly isSavedOnly: boolean;
  readonly extraMeta: SavedExtraMeta | null;
}

export const EMPTY_SIMILAR_ENTRY: SimilarWindowEntry = Object.freeze({
  session: null,
  history: [],
  nav: { kind: "ref" as const },
  status: "idle" as const,
  error: null,
});

export function isChartLinkedToSimilar(chart: ChartWindowState, sim: SimilarWindowState): boolean {
  return chart.link !== null && sim.link === chart.link;
}

export function snapshotItemToMatch(item: SavedPatternSnapshotItem): PatternMatchItem {
  return {
    code: item.code,
    name: item.name,
    start: item.start,
    end: item.end,
    score: item.score,
    components: item.components,
    dtwShift: item.dtwShift,
    dirMismatches: item.dirMismatches,
    frame: item.frame,
    bars: [],
    coreStartIndex: item.coreStartIndex,
  };
}

export function buildSavedSnapshotFromSession(session: SearchSession): SavedPatternSnapshotItem[] {
  const bookmarkSet = new Set<CaseKey>(session.bookmarks.slice(0, MAX_SIMILAR_BOOKMARKS));
  const snapshot: SavedPatternSnapshotItem[] = [];
  const included = new Set<CaseKey>();

  const pushIfNew = (match: PatternMatchItem) => {
    if (snapshot.length >= MAX_SIMILAR_SNAPSHOT_ITEMS) return;
    const key = caseKeyOf(match.code, match.end);
    if (included.has(key)) return;
    included.add(key);
    const extra = session.extraMeta[key];
    snapshot.push({
      code: match.code,
      name: match.name,
      start: match.start,
      end: match.end,
      score: match.score,
      components: match.components,
      dtwShift: match.dtwShift,
      dirMismatches: match.dirMismatches,
      frame: match.frame,
      coreStartIndex: match.coreStartIndex,
      lastBarLabel: match.bars.length > 0 ? lastBarLabelOf(match.bars) : (extra?.lastBarLabel ?? null),
      miniBars:
        match.bars.length > 0
          ? toMiniBars(match.bars, match.coreStartIndex)
          : extra?.miniBars
            ? [...extra.miniBars]
            : [],
    });
  };

  for (const m of session.matches) {
    if (bookmarkSet.has(caseKeyOf(m.code, m.end))) pushIfNew(m);
  }
  for (const m of session.savedExtras) {
    if (bookmarkSet.has(caseKeyOf(m.code, m.end))) pushIfNew(m);
  }
  for (const m of session.matches) pushIfNew(m);
  for (const m of session.savedExtras) pushIfNew(m);
  return snapshot;
}

interface VisibleMatches {
  rows: VisibleMatchRow[];
  cursorIndex: number;
}

interface VisibleMatchesMemo {
  readonly savedExtras: SearchSession["savedExtras"];
  readonly bookmarks: SearchSession["bookmarks"];
  readonly extraMeta: SearchSession["extraMeta"];
  readonly sort: SearchSession["sort"];
  readonly starredOnly: boolean;
  readonly newAfterDay: SearchSession["newAfterDay"];
  readonly cursorKey: SearchSession["cursorKey"];
  readonly result: VisibleMatches;
}

const visibleMatchesMemo = new WeakMap<SearchSession["matches"], VisibleMatchesMemo>();

export function visibleMatchesOf(session: SearchSession): VisibleMatches {
  const memo = visibleMatchesMemo.get(session.matches);
  if (
    memo !== undefined &&
    memo.savedExtras === session.savedExtras &&
    memo.bookmarks === session.bookmarks &&
    memo.extraMeta === session.extraMeta &&
    memo.sort === session.sort &&
    memo.starredOnly === session.starredOnly &&
    memo.newAfterDay === session.newAfterDay &&
    memo.cursorKey === session.cursorKey
  ) {
    return memo.result;
  }
  const result = computeVisibleMatches(session);
  visibleMatchesMemo.set(session.matches, {
    savedExtras: session.savedExtras,
    bookmarks: session.bookmarks,
    extraMeta: session.extraMeta,
    sort: session.sort,
    starredOnly: session.starredOnly,
    newAfterDay: session.newAfterDay,
    cursorKey: session.cursorKey,
    result,
  });
  return result;
}

function computeVisibleMatches(session: SearchSession): VisibleMatches {
  const bookmarkSet = new Set<CaseKey>(session.bookmarks);
  const sortList = (list: readonly PatternMatchItem[]): PatternMatchItem[] => {
    const copy = [...list];
    if (session.sort === "recent") {
      copy.sort((a, b) => (b.end > a.end ? 1 : b.end < a.end ? -1 : b.score - a.score));
    } else {
      copy.sort((a, b) => b.score - a.score || (b.end > a.end ? 1 : b.end < a.end ? -1 : 0));
    }
    return copy;
  };

  const primary = sortList(session.matches).filter((m) => !session.starredOnly || bookmarkSet.has(caseKeyOf(m.code, m.end)));
  const seen = new Set<CaseKey>(primary.map((m) => caseKeyOf(m.code, m.end)));
  const extras = sortList(session.savedExtras).filter((m) => {
    const k = caseKeyOf(m.code, m.end);
    if (seen.has(k)) return false;
    return !session.starredOnly || bookmarkSet.has(k);
  });

  const rows: VisibleMatchRow[] = [];
  for (const m of primary) {
    const key = caseKeyOf(m.code, m.end);
    rows.push({
      match: m,
      key,
      rank: rows.length + 1,
      bookmarked: bookmarkSet.has(key),
      isNew: session.newAfterDay !== null && m.end > session.newAfterDay,
      isSavedOnly: false,
      extraMeta: session.extraMeta[key] ?? null,
    });
  }
  for (const m of extras) {
    const key = caseKeyOf(m.code, m.end);
    rows.push({
      match: m,
      key,
      rank: rows.length + 1,
      bookmarked: bookmarkSet.has(key),
      isNew: false,
      isSavedOnly: true,
      extraMeta: session.extraMeta[key] ?? null,
    });
  }

  const cursorIndex = session.cursorKey ? rows.findIndex((r) => r.key === session.cursorKey) : -1;
  return { rows, cursorIndex };
}
