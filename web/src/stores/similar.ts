import { create } from "zustand";
import type { KstDate } from "../api/generated/KstDate";
import type { Market } from "../api/generated/Market";
import type { PatternBarFeature } from "../api/generated/PatternBarFeature";
import type { PatternMatchItem } from "../api/generated/PatternMatchItem";
import type { PatternReferenceInput } from "../api/generated/PatternReferenceInput";
import type { PatternReferenceSummary } from "../api/generated/PatternReferenceSummary";
import type { PatternSearchStats } from "../api/generated/PatternSearchStats";
import type { PatternTrendFrame } from "../api/generated/PatternTrendFrame";
import type { SavedMiniBar } from "../api/generated/SavedMiniBar";
import type { SavedPatternSnapshotItem } from "../api/generated/SavedPatternSnapshotItem";
import type { SimilarLastRef } from "../api/generated/SimilarLastRef";
import type { SimilarPattern } from "../api/generated/SimilarPattern";
import type { SimilarWindowFilters } from "../api/generated/SimilarWindowFilters";
import { ApiRequestError } from "../api/http";
import { searchSimilarPatterns } from "../api/similarPatterns";
import { caseKeyOf, DEFAULT_SIMILAR_FILTERS, type CaseKey } from "../features/similar/explain";
import type { WindowId } from "../layout/kinds";
import { useLayoutStore } from "./layout";
import {
  clearSimilarMirror,
  flushPendingMirror,
  hydrateFromSessionStorage,
  MAX_SIMILAR_HISTORY,
  parsePersistedMirror,
  scheduleMirrorWrite,
  snapshotItemsFromSession,
  snapshotItemToMatch,
} from "./similarMirror";

export { clearSimilarMirror, parsePersistedMirror, snapshotItemToMatch };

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

const MAX_HISTORY = MAX_SIMILAR_HISTORY;

export const EMPTY_SIMILAR_ENTRY: SimilarWindowEntry = Object.freeze({
  session: null,
  history: [],
  nav: { kind: "ref" as const },
  status: "idle" as const,
  error: null,
});

const controllers = new Map<WindowId, AbortController>();
const requestSeq = new Map<WindowId, number>();
const filterRollbackBaseline = new Map<WindowId, { readonly sessionId: string; readonly filters: SimilarWindowFilters; readonly dirty: boolean }>();
let sessionCounter = 0;
let activeMirrorLayoutId: string = useLayoutStore.getState().layout.id;

function scheduleActiveMirror(windows: Record<WindowId, SimilarWindowEntry>): void {
  scheduleMirrorWrite(activeMirrorLayoutId, windows);
}

function nextSessionId(): string {
  sessionCounter += 1;
  return `sim-${Date.now().toString(36)}-${sessionCounter}`;
}

function sameRefIdentity(a: PatternReferenceSummary, b: PatternReferenceSummary): boolean {
  return a.code !== null && a.code === b.code && a.end !== null && a.end === b.end && a.barCount === b.barCount;
}

function pushHistory(history: readonly SearchSession[], prev: SearchSession | null): SearchSession[] {
  if (!prev) return [...history];
  const deduped = history.filter((item) => !sameRefIdentity(item.reference, prev.reference));
  return [prev, ...deduped].slice(0, MAX_HISTORY);
}

export function visibleMatchesOf(session: SearchSession): { rows: VisibleMatchRow[]; cursorIndex: number } {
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

function cancelInFlight(winId: WindowId): number {
  controllers.get(winId)?.abort();
  controllers.delete(winId);
  const next = (requestSeq.get(winId) ?? 0) + 1;
  requestSeq.set(winId, next);
  return next;
}

export interface SearchBarsOptions {
  filters?: SimilarWindowFilters;
  refine?: boolean;
  keepBookmarks?: boolean;
}

export interface SearchFeaturesOptions {
  filters?: SimilarWindowFilters;
  libId?: string | null;
  libName?: string | null;
  newAfterDay?: KstDate | null;
  savedBookmarks?: readonly CaseKey[];
  savedSnapshot?: readonly SavedPatternSnapshotItem[];
  refine?: boolean;
}

interface SimilarStoreState {
  windows: Record<WindowId, SimilarWindowEntry>;
  selectModeByCell: Record<WindowId, boolean>;
  searchByBars(winId: WindowId, ref: { code: string; start: KstDate; end: KstDate }, opts?: SearchBarsOptions): Promise<SearchSession | null>;
  searchByFeatures(
    winId: WindowId,
    input: {
      code?: string | null;
      name?: string | null;
      start?: KstDate | null;
      end?: KstDate | null;
      market?: Market | null;
      bars: PatternBarFeature[];
      frame: PatternTrendFrame;
      previewBars?: PatternReferenceSummary["bars"];
      coreStartIndex?: number;
    },
    opts?: SearchFeaturesOptions,
  ): Promise<SearchSession | null>;
  loadSavedPattern(winId: WindowId, pattern: SimilarPattern): SearchSession;
  markSaved(winId: WindowId, expectedSessionId: string, libId: string, libName: string, savedLastDay: KstDate | null, savedAt?: number): void;
  detachDeletedLibraryPattern(libId: string): void;
  updateFilters(winId: WindowId, patch: Partial<SimilarWindowFilters>): Promise<SearchSession | null>;
  selectCase(winId: WindowId, key: CaseKey | null, cellId?: WindowId): void;
  stepCase(winId: WindowId, delta: 1 | -1, cellId?: WindowId): VisibleMatchRow | null;
  setScrollTop(winId: WindowId, scrollTop: number): void;
  toggleBookmark(winId: WindowId, key: CaseKey): boolean;
  setSort(winId: WindowId, sort: SimilarSort): void;
  toggleStarredOnly(winId: WindowId): void;
  swapWithPreviousHistory(winId: WindowId): SearchSession | null;
  restoreHistoryAt(winId: WindowId, index: number): SearchSession | null;
  setNav(winId: WindowId, nav: SimilarNav): void;
  markCellFree(cellId: WindowId, prevSymbol?: string, exceptWinId?: WindowId): void;
  dismissFreeBar(winId: WindowId): void;
  setSelectMode(cellId: WindowId, active: boolean): void;
  toggleSelectMode(cellId: WindowId): boolean;
  clearWindow(winId: WindowId): void;
  switchLayout(layoutId: string): void;
  reconcileWithLayout(): void;
}

function entryOf(windows: Record<WindowId, SimilarWindowEntry>, winId: WindowId): SimilarWindowEntry {
  return windows[winId] ?? EMPTY_SIMILAR_ENTRY;
}

function persistLayoutWindowState(
  winId: WindowId,
  expectedLayoutId: string,
  ref: SimilarLastRef | null,
  filters: SimilarWindowFilters,
): void {
  const layoutState = useLayoutStore.getState();
  if (layoutState.layout.id !== expectedLayoutId) return;
  const win = layoutState.layout.windows.find((w) => w.id === winId);
  if (!win || win.kind !== "similar") return;
  layoutState.setWindowSimilar(winId, { ...(ref ? { lastRef: ref } : {}), filters });
}

function resolveRefinedNav(
  prevNav: SimilarNav,
  matches: readonly PatternMatchItem[],
  savedExtras: readonly PatternMatchItem[],
): { readonly nav: SimilarNav; readonly cursorKey: CaseKey | null } {
  if (prevNav.kind !== "case") return { nav: { kind: "ref" }, cursorKey: null };
  const stillPresent =
    matches.some((m) => caseKeyOf(m.code, m.end) === prevNav.key) ||
    savedExtras.some((m) => caseKeyOf(m.code, m.end) === prevNav.key);
  if (stillPresent) {
    return { nav: prevNav, cursorKey: prevNav.key };
  }
  return {
    nav: { kind: "free", resume: { kind: "ref" }, cellId: prevNav.cellId },
    cursorKey: null,
  };
}

export const useSimilarStore = create<SimilarStoreState>((set, get) => {
  const commit = (winId: WindowId, updater: (prev: SimilarWindowEntry) => SimilarWindowEntry) => {
    set((s) => {
      const prev = entryOf(s.windows, winId);
      const next = updater(prev);
      if (next === prev) return s;
      const windows = { ...s.windows, [winId]: next };
      scheduleActiveMirror(windows);
      return { windows };
    });
  };

  const runSearch = async (
    winId: WindowId,
    referenceInput: PatternReferenceInput,
    filters: SimilarWindowFilters,
    onResult: (
      prev: SimilarWindowEntry,
      res: Awaited<ReturnType<typeof searchSimilarPatterns>>,
    ) => { session: SearchSession; history: readonly SearchSession[]; nav?: SimilarNav },
  ): Promise<SearchSession | null> => {
    const startedLayoutId = useLayoutStore.getState().layout.id;
    const seq = cancelInFlight(winId);
    const controller = new AbortController();
    controllers.set(winId, controller);

    commit(winId, (prev) => ({ ...prev, status: "loading", error: null }));

    const rollbackOptimisticFilters = (prev: SimilarWindowEntry): SimilarWindowEntry => {
      const baseline = filterRollbackBaseline.get(winId);
      if (!baseline) return prev;
      filterRollbackBaseline.delete(winId);
      if (!prev.session || prev.session.id !== baseline.sessionId) return prev;
      return {
        ...prev,
        session: {
          ...prev.session,
          filters: baseline.filters,
          dirty: baseline.dirty,
        },
      };
    };

    try {
      const res = await searchSimilarPatterns(
        { ref: referenceInput, filters, session: winId },
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        requestSeq.get(winId) !== seq ||
        useLayoutStore.getState().layout.id !== startedLayoutId
      ) {
        return null;
      }
      filterRollbackBaseline.delete(winId);
      let created: SearchSession | null = null;
      commit(winId, (prev) => {
        const { session, history, nav } = onResult(prev, res);
        created = session;
        return {
          session,
          history,
          nav: nav ?? { kind: "ref" },
          status: "idle",
          error: null,
        };
      });
      const lastRef: SimilarLastRef | null =
        res.reference.code && res.reference.start && res.reference.end
          ? { code: res.reference.code, start: res.reference.start, end: res.reference.end }
          : null;
      persistLayoutWindowState(winId, startedLayoutId, lastRef, filters);
      return created;
    } catch (err) {
      if (
        controller.signal.aborted ||
        requestSeq.get(winId) !== seq ||
        useLayoutStore.getState().layout.id !== startedLayoutId
      ) {
        return null;
      }
      if (err instanceof ApiRequestError && err.code === "conflict") {
        commit(winId, (prev) => ({ ...rollbackOptimisticFilters(prev), status: "idle" }));
        return null;
      }
      const message = err instanceof Error ? err.message : "유사 패턴을 찾지 못했습니다";
      commit(winId, (prev) => ({ ...rollbackOptimisticFilters(prev), status: "error", error: message }));
      return null;
    } finally {
      if (controllers.get(winId) === controller) controllers.delete(winId);
    }
  };

  return {
    windows: hydrateFromSessionStorage(activeMirrorLayoutId),
    selectModeByCell: {},

    searchByBars: async (winId, ref, opts = {}) => {
      const prevEntry = entryOf(get().windows, winId);
      const filters = opts.filters ?? prevEntry.session?.filters ?? DEFAULT_SIMILAR_FILTERS;
      const refine = opts.refine ?? false;
      const keepBookmarks = opts.keepBookmarks ?? refine;
      return runSearch(
        winId,
        { kind: "bars", code: ref.code, start: ref.start, end: ref.end },
        filters,
        (prev, res) => {
          const prior = prev.session;
          const history = refine ? prev.history : pushHistory(prev.history, prior);
          const refined = refine ? resolveRefinedNav(prev.nav, res.matches, []) : { nav: { kind: "ref" } as SimilarNav, cursorKey: null };
          const session: SearchSession = {
            id: refine && prior ? prior.id : nextSessionId(),
            reference: res.reference,
            market: refine && prior && prior.reference.code === res.reference.code ? prior.market : null,
            filters,
            matches: res.matches,
            scanned: res.scanned,
            generation: res.generation,
            lastDay: res.lastDay,
            elapsedMs: res.elapsedMs,
            cached: res.cached,
            cursorKey: refined.cursorKey,
            scrollTop: 0,
            bookmarks: keepBookmarks && prior ? [...prior.bookmarks] : [],
            sort: prior?.sort ?? "score",
            starredOnly: false,
            libId: refine && prior ? prior.libId : null,
            libName: refine && prior ? prior.libName : null,
            dirty: refine && prior ? prior.libId !== null : false,
            snapshotOf: null,
            newAfterDay: null,
            savedExtras: [],
            extraMeta: {},
          };
          return { session, history, nav: refined.nav };
        },
      );
    },

    searchByFeatures: async (winId, input, opts = {}) => {
      const prevEntry = entryOf(get().windows, winId);
      const filters = opts.filters ?? prevEntry.session?.filters ?? DEFAULT_SIMILAR_FILTERS;
      const refine = opts.refine ?? false;
      const refPayload: PatternReferenceInput = {
        kind: "features",
        ...(input.code ? { code: input.code } : {}),
        ...(input.name ? { name: input.name } : {}),
        ...(input.start ? { start: input.start } : {}),
        ...(input.end ? { end: input.end } : {}),
        ...(input.market ? { market: input.market } : {}),
        bars: input.bars,
        frame: input.frame,
      };
      return runSearch(winId, refPayload, filters, (prev, res) => {
        const prior = prev.session;
        const history = refine ? prev.history : pushHistory(prev.history, prior);
        const reference: PatternReferenceSummary =
          res.reference.bars.length === 0 && input.previewBars && input.previewBars.length > 0
            ? { ...res.reference, bars: input.previewBars, coreStartIndex: input.coreStartIndex ?? 0 }
            : res.reference;
        const bookmarks = opts.savedBookmarks
          ? [...opts.savedBookmarks]
          : refine && prior
            ? [...prior.bookmarks]
            : [];
        const newKeys = new Set<CaseKey>(res.matches.map((m) => caseKeyOf(m.code, m.end)));
        const bookmarkSet = new Set<CaseKey>(bookmarks);
        const extraMeta: Record<CaseKey, SavedExtraMeta> = {};
        const savedExtras: PatternMatchItem[] = [];
        if (opts.savedSnapshot) {
          for (const item of opts.savedSnapshot) {
            const key = caseKeyOf(item.code, item.end);
            if (bookmarkSet.has(key) && !newKeys.has(key)) {
              savedExtras.push(snapshotItemToMatch(item));
              extraMeta[key] = { lastBarLabel: item.lastBarLabel, miniBars: item.miniBars };
            }
          }
        } else if (refine && prior) {
          for (const item of prior.savedExtras) {
            const key = caseKeyOf(item.code, item.end);
            if (bookmarkSet.has(key) && !newKeys.has(key)) {
              savedExtras.push(item);
              const meta = prior.extraMeta[key];
              if (meta) extraMeta[key] = meta;
            }
          }
        }
        const libId = opts.libId !== undefined ? opts.libId : refine && prior ? prior.libId : null;
        const libName = opts.libName !== undefined ? opts.libName : refine && prior ? prior.libName : null;
        const newAfterDay = opts.newAfterDay !== undefined ? opts.newAfterDay : refine && prior ? prior.newAfterDay : null;
        const refined = refine
          ? resolveRefinedNav(prev.nav, res.matches, savedExtras)
          : { nav: { kind: "ref" } as SimilarNav, cursorKey: null };
        const session: SearchSession = {
          id: refine && prior ? prior.id : nextSessionId(),
          reference,
          market: input.market ?? prior?.market ?? null,
          filters,
          matches: res.matches,
          scanned: res.scanned,
          generation: res.generation,
          lastDay: res.lastDay,
          elapsedMs: res.elapsedMs,
          cached: res.cached,
          cursorKey: refined.cursorKey,
          scrollTop: 0,
          bookmarks,
          sort: prior?.sort ?? "score",
          starredOnly: false,
          libId,
          libName,
          dirty: refine && prior ? prior.libId !== null : false,
          snapshotOf: null,
          newAfterDay,
          savedExtras,
          extraMeta,
        };
        return { session, history, nav: refined.nav };
      });
    },

    loadSavedPattern: (winId, pattern) => {
      cancelInFlight(winId);
      const extraMeta: Record<CaseKey, SavedExtraMeta> = {};
      const matches: PatternMatchItem[] = pattern.snapshot.map((item) => {
        const key = caseKeyOf(item.code, item.end);
        extraMeta[key] = { lastBarLabel: item.lastBarLabel, miniBars: item.miniBars };
        return snapshotItemToMatch(item);
      });
      const session: SearchSession = {
        id: nextSessionId(),
        reference: {
          code: pattern.ref.code,
          name: pattern.ref.name,
          start: pattern.ref.start,
          end: pattern.ref.end,
          barCount: pattern.ref.barCount,
          frame: pattern.ref.frame,
          features: pattern.ref.features,
          bars: pattern.ref.bars,
          coreStartIndex: pattern.ref.coreStartIndex,
        },
        market: pattern.ref.market,
        filters: pattern.filters,
        matches,
        scanned: { total: 0, passedFrame: 0, aboveMinScore: matches.length },
        generation: 0,
        lastDay: pattern.savedLastDay,
        elapsedMs: 0,
        cached: false,
        cursorKey: null,
        scrollTop: 0,
        bookmarks: pattern.bookmarks.map((b) => caseKeyOf(b.code, b.end)),
        sort: "score",
        starredOnly: false,
        libId: pattern.id,
        libName: pattern.name,
        dirty: false,
        snapshotOf: { id: pattern.id, savedLastDay: pattern.savedLastDay, savedAt: pattern.updatedAt },
        newAfterDay: null,
        savedExtras: [],
        extraMeta,
      };
      commit(winId, (prev) => ({
        session,
        history: pushHistory(prev.history, prev.session),
        nav: { kind: "ref" },
        status: "idle",
        error: null,
      }));
      const lastRef: SimilarLastRef | null =
        pattern.ref.code && pattern.ref.start && pattern.ref.end
          ? { code: pattern.ref.code, start: pattern.ref.start, end: pattern.ref.end }
          : null;
      persistLayoutWindowState(winId, useLayoutStore.getState().layout.id, lastRef, pattern.filters);
      return session;
    },

    markSaved: (winId, expectedSessionId, libId, libName, savedLastDay, savedAt) => {
      commit(winId, (prev) => {
        if (!prev.session || prev.session.id !== expectedSessionId) return prev;
        const nextSnapshotOf = prev.session.snapshotOf
          ? {
              id: libId,
              savedLastDay: savedLastDay ?? prev.session.snapshotOf.savedLastDay,
              savedAt: savedAt ?? prev.session.snapshotOf.savedAt,
            }
          : null;
        return {
          ...prev,
          session: {
            ...prev.session,
            libId,
            libName,
            dirty: false,
            lastDay: savedLastDay ?? prev.session.lastDay,
            snapshotOf: nextSnapshotOf,
            newAfterDay: null,
          },
        };
      });
    },

    detachDeletedLibraryPattern: (libId) => {
      set((s) => {
        let changed = false;
        const nextWindows: Record<WindowId, SimilarWindowEntry> = { ...s.windows };
        for (const [id, entry] of Object.entries(s.windows) as [WindowId, SimilarWindowEntry][]) {
          if (!entry.session || entry.session.libId !== libId) continue;
          nextWindows[id] = {
            ...entry,
            session: {
              ...entry.session,
              libId: null,
              libName: null,
              dirty: false,
            },
          };
          changed = true;
        }
        if (!changed) return s;
        scheduleActiveMirror(nextWindows);
        return { windows: nextWindows };
      });
    },

    updateFilters: async (winId, patch) => {
      const entry = entryOf(get().windows, winId);
      const session = entry.session;
      if (!session) return null;
      const existingBaseline = filterRollbackBaseline.get(winId);
      if (!existingBaseline || existingBaseline.sessionId !== session.id) {
        filterRollbackBaseline.set(winId, {
          sessionId: session.id,
          filters: session.filters,
          dirty: session.dirty,
        });
      }
      const nextFilters: SimilarWindowFilters = { ...session.filters, ...patch };
      commit(winId, (prev) => {
        if (!prev.session) return prev;
        return {
          ...prev,
          session: {
            ...prev.session,
            filters: nextFilters,
            dirty: prev.session.libId !== null ? true : prev.session.dirty,
          },
        };
      });
      const ref = session.reference;
      if (session.libId !== null || session.snapshotOf !== null || !ref.code || !ref.start || !ref.end) {
        const preservedSnapshot =
          session.snapshotOf !== null || session.savedExtras.length > 0 || session.bookmarks.length > 0
            ? snapshotItemsFromSession(session)
            : undefined;
        return get().searchByFeatures(
          winId,
          {
            code: ref.code,
            name: ref.name,
            start: ref.start,
            end: ref.end,
            market: session.market,
            bars: ref.features,
            frame: ref.frame,
            previewBars: ref.bars,
            coreStartIndex: ref.coreStartIndex,
          },
          {
            filters: nextFilters,
            refine: true,
            savedBookmarks: session.bookmarks,
            savedSnapshot: preservedSnapshot,
          },
        );
      }
      return get().searchByBars(winId, { code: ref.code, start: ref.start, end: ref.end }, { filters: nextFilters, refine: true, keepBookmarks: true });
    },

    selectCase: (winId, key, cellId) => {
      set((s) => {
        const prev = entryOf(s.windows, winId);
        if (!prev.session) return s;
        const nav: SimilarNav = key === null ? { kind: "ref" } : cellId ? { kind: "case", key, cellId } : prev.nav;
        const nextWindows: Record<WindowId, SimilarWindowEntry> = {
          ...s.windows,
          [winId]: {
            ...prev,
            session: { ...prev.session, cursorKey: key },
            nav,
          },
        };
        if (cellId) {
          for (const [otherId, otherEntry] of Object.entries(s.windows) as [WindowId, SimilarWindowEntry][]) {
            if (otherId === winId || !otherEntry.session) continue;
            if (otherEntry.nav.kind === "case" && otherEntry.nav.cellId === cellId) {
              nextWindows[otherId] = {
                ...otherEntry,
                nav: { kind: "free", resume: { kind: "case", key: otherEntry.nav.key }, cellId },
              };
            }
          }
        }
        scheduleActiveMirror(nextWindows);
        return { windows: nextWindows };
      });
    },

    stepCase: (winId, delta, cellId) => {
      const entry = entryOf(get().windows, winId);
      if (!entry.session) return null;
      const { rows, cursorIndex } = visibleMatchesOf(entry.session);
      if (rows.length === 0) return null;
      const nextIndex = cursorIndex === -1 ? (delta > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, cursorIndex + delta));
      const target = rows[nextIndex];
      if (!target) return null;
      get().selectCase(winId, target.key, cellId);
      return target;
    },

    setScrollTop: (winId, scrollTop) => {
      commit(winId, (prev) => {
        if (!prev.session || prev.session.scrollTop === scrollTop) return prev;
        return { ...prev, session: { ...prev.session, scrollTop } };
      });
    },

    toggleBookmark: (winId, key) => {
      let added = false;
      commit(winId, (prev) => {
        if (!prev.session) return prev;
        const exists = prev.session.bookmarks.includes(key);
        if (!exists && prev.session.bookmarks.length >= 30) {
          return prev;
        }
        added = !exists;
        const bookmarks = exists
          ? prev.session.bookmarks.filter((k) => k !== key)
          : [...prev.session.bookmarks, key];
        return {
          ...prev,
          session: {
            ...prev.session,
            bookmarks,
            dirty: prev.session.libId !== null ? true : prev.session.dirty,
          },
        };
      });
      return added;
    },

    setSort: (winId, sort) => {
      commit(winId, (prev) => {
        if (!prev.session || prev.session.sort === sort) return prev;
        return { ...prev, session: { ...prev.session, sort } };
      });
    },

    toggleStarredOnly: (winId) => {
      commit(winId, (prev) => {
        if (!prev.session) return prev;
        return { ...prev, session: { ...prev.session, starredOnly: !prev.session.starredOnly } };
      });
    },

    swapWithPreviousHistory: (winId) => {
      let restored: SearchSession | null = null;
      cancelInFlight(winId);
      commit(winId, (prev) => {
        if (prev.history.length === 0) return prev;
        const [first, ...rest] = prev.history;
        if (!first) return prev;
        restored = first;
        const nextHistory = prev.session ? [prev.session, ...rest].slice(0, MAX_HISTORY) : rest;
        return {
          ...prev,
          session: first,
          history: nextHistory,
          nav: { kind: "ref" },
          status: "idle",
          error: null,
        };
      });
      return restored;
    },

    restoreHistoryAt: (winId, index) => {
      let restored: SearchSession | null = null;
      cancelInFlight(winId);
      commit(winId, (prev) => {
        const picked = prev.history[index];
        if (!picked) return prev;
        restored = picked;
        const remaining = prev.history.filter((_, i) => i !== index);
        const nextHistory = prev.session ? [prev.session, ...remaining].slice(0, MAX_HISTORY) : remaining;
        return {
          ...prev,
          session: picked,
          history: nextHistory,
          nav: { kind: "ref" },
          status: "idle",
          error: null,
        };
      });
      return restored;
    },

    setNav: (winId, nav) => {
      commit(winId, (prev) => ({ ...prev, nav }));
    },

    markCellFree: (cellId, prevSymbol, exceptWinId) => {
      set((s) => {
        let changed = false;
        const nextWindows: Record<WindowId, SimilarWindowEntry> = { ...s.windows };
        for (const [id, entry] of Object.entries(s.windows) as [WindowId, SimilarWindowEntry][]) {
          if (id === exceptWinId || !entry.session) continue;
          if (entry.nav.kind === "case" && entry.nav.cellId === cellId) {
            nextWindows[id] = {
              ...entry,
              nav: { kind: "free", resume: { kind: "case", key: entry.nav.key }, cellId },
            };
            changed = true;
          } else if (entry.nav.kind === "ref") {
            const layout = useLayoutStore.getState().layout;
            const simWin = layout.windows.find((w) => w.id === id);
            const chartWin = layout.windows.find((w) => w.id === cellId);
            if (!simWin || !chartWin) continue;
            const sameLink = chartWin.link !== null && simWin.link === chartWin.link;
            const unlinkedRefChart =
              simWin.link === null &&
              (prevSymbol === undefined
                ? chartWin.link === null
                : prevSymbol === entry.session.reference.code);
            if (sameLink || unlinkedRefChart) {
              nextWindows[id] = {
                ...entry,
                nav: { kind: "free", resume: { kind: "ref" }, cellId },
              };
              changed = true;
            }
          }
        }
        if (!changed) return s;
        scheduleActiveMirror(nextWindows);
        return { windows: nextWindows };
      });
    },

    dismissFreeBar: (winId) => {
      commit(winId, (prev) => {
        if (prev.nav.kind !== "free") return prev;
        return { ...prev, nav: { ...prev.nav, dismissed: true } };
      });
    },

    setSelectMode: (cellId, active) => {
      set((s) => {
        if ((s.selectModeByCell[cellId] ?? false) === active) return s;
        return { selectModeByCell: { ...s.selectModeByCell, [cellId]: active } };
      });
    },

    toggleSelectMode: (cellId) => {
      const next = !(get().selectModeByCell[cellId] ?? false);
      get().setSelectMode(cellId, next);
      return next;
    },

    clearWindow: (winId) => {
      cancelInFlight(winId);
      filterRollbackBaseline.delete(winId);
      set((s) => {
        const hadWindow = winId in s.windows;
        const windows = hadWindow ? { ...s.windows } : s.windows;
        if (hadWindow) {
          delete windows[winId];
          scheduleActiveMirror(windows);
        }
        const layout = useLayoutStore.getState().layout;
        const remainingSimilars = layout.windows.filter((w) => w.kind === "similar" && w.id !== winId);
        let selectChanged = false;
        const nextSelect = { ...s.selectModeByCell };
        for (const [cellId, active] of Object.entries(nextSelect) as [WindowId, boolean][]) {
          if (!active) continue;
          const chart = layout.windows.find((w) => w.id === cellId && w.kind === "chart");
          const hasLink =
            chart !== undefined &&
            remainingSimilars.some((sim) => (chart.link !== null && sim.link === chart.link) || sim.link === null);
          if (!hasLink) {
            nextSelect[cellId] = false;
            selectChanged = true;
          }
        }
        if (!hadWindow && !selectChanged) return s;
        return {
          ...(hadWindow ? { windows } : {}),
          ...(selectChanged ? { selectModeByCell: nextSelect } : {}),
        };
      });
    },

    switchLayout: (layoutId) => {
      flushPendingMirror();
      for (const id of [...controllers.keys()]) {
        cancelInFlight(id);
      }
      for (const id of Object.keys(get().windows) as WindowId[]) {
        cancelInFlight(id);
      }
      filterRollbackBaseline.clear();
      activeMirrorLayoutId = layoutId;
      const hydrated = hydrateFromSessionStorage(layoutId);
      const validIds = new Set(
        useLayoutStore.getState().layout.windows.filter((w) => w.kind === "similar").map((w) => w.id),
      );
      const filtered: Record<WindowId, SimilarWindowEntry> = {};
      for (const [id, entry] of Object.entries(hydrated) as [WindowId, SimilarWindowEntry][]) {
        if (validIds.size === 0 || validIds.has(id)) {
          filtered[id] = entry;
        }
      }
      set({ windows: filtered, selectModeByCell: {} });
    },

    reconcileWithLayout: () => {
      const layout = useLayoutStore.getState().layout;
      const liveSimilars = layout.windows.filter((w) => w.kind === "similar");
      set((s) => {
        let selectChanged = false;
        const nextSelect: Record<WindowId, boolean> = { ...s.selectModeByCell };
        for (const [cellId, active] of Object.entries(nextSelect) as [WindowId, boolean][]) {
          if (!active) continue;
          const chart = layout.windows.find((w) => w.id === cellId && w.kind === "chart");
          const hasLink =
            chart !== undefined &&
            liveSimilars.some((sim) => (chart.link !== null && sim.link === chart.link) || sim.link === null);
          if (!hasLink) {
            nextSelect[cellId] = false;
            selectChanged = true;
          }
        }
        if (!selectChanged) return s;
        return { selectModeByCell: nextSelect };
      });
    },
  };
});

let lastObservedLayoutId = useLayoutStore.getState().layout.id;
let lastObservedSimilarIds = new Set(
  useLayoutStore.getState().layout.windows.filter((w) => w.kind === "similar").map((w) => w.id),
);
useLayoutStore.subscribe((state) => {
  if (state.layout.id !== lastObservedLayoutId) {
    lastObservedLayoutId = state.layout.id;
    lastObservedSimilarIds = new Set(
      state.layout.windows.filter((w) => w.kind === "similar").map((w) => w.id),
    );
    useSimilarStore.getState().switchLayout(state.layout.id);
    return;
  }
  const nextSimilarIds = new Set(
    state.layout.windows.filter((w) => w.kind === "similar").map((w) => w.id),
  );
  for (const prevId of lastObservedSimilarIds) {
    if (!nextSimilarIds.has(prevId)) {
      useSimilarStore.getState().clearWindow(prevId);
    }
  }
  lastObservedSimilarIds = nextSimilarIds;
  useSimilarStore.getState().reconcileWithLayout();
});

export function useSimilarEntry(winId: WindowId): SimilarWindowEntry {
  return useSimilarStore((s) => s.windows[winId] ?? EMPTY_SIMILAR_ENTRY);
}
