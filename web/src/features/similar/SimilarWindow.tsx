import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { fetchBarsPage } from "../../api/bars";
import type { KstDate } from "../../api/generated/KstDate";
import type { WindowId } from "../../layout/kinds";
import { kstIsoDate } from "../../lib/kst";
import { useLayoutStore } from "../../stores/layout";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { useSetupChangeStore } from "../../stores/setupChange";
import { useSimilarEntry, useSimilarStore, visibleMatchesOf, type VisibleMatchRow } from "../../stores/similar";
import { DEFAULT_SIMILAR_FILTERS } from "../../stores/similarExplain";
import { buildSavedSnapshotFromSession, useSimilarLibraryStore } from "./libraryStore";
import { findTargetChartForSimilar } from "./linkedSimilar";
import { navigateStepCase, navigateToCase, navigateToRef, restoreHydratedCaseNav } from "./navigate";
import { SimilarFilters } from "./SimilarFilters";
import { SimilarLibraryPopover } from "./SimilarLibraryPopover";
import { SimilarMatchList } from "./SimilarMatchList";
import { SimilarRefCard } from "./SimilarRefCard";
import { SimilarSaveModal } from "./SimilarSaveModal";
import { SimilarShortcutHelp } from "./SimilarShortcutHelp";
import "./similar.css";

const RECENT_BAR_COUNT = 5;

export async function runRecentFiveSearch(winId: WindowId, preferredCellId?: WindowId): Promise<void> {
  const chart = findTargetChartForSimilar(winId, preferredCellId);
  if (!chart) {
    useSelectionStore.getState().showToast("연동된 차트 창이 없습니다");
    return;
  }
  if (chart.symbol.startsWith("IDX:")) {
    useSelectionStore.getState().showToast("지수는 유사 패턴 기준 종목으로 쓸 수 없어요");
    return;
  }
  try {
    const page = await fetchBarsPage({ symbol: chart.symbol, venue: "combined", period: "D", limit: 15 });
    const bars = page.bars;
    if (bars.length < RECENT_BAR_COUNT) {
      useSelectionStore.getState().showToast("최근 5봉 일봉 데이터가 부족해요");
      return;
    }
    const startBar = bars[bars.length - RECENT_BAR_COUNT]!;
    const endBar = bars[bars.length - 1]!;
    const start = kstIsoDate(startBar.t) as KstDate;
    const end = kstIsoDate(endBar.t) as KstDate;
    await useSimilarStore.getState().searchByBars(winId, { code: chart.symbol, start, end });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "최근 5봉을 불러오지 못했습니다";
    useSelectionStore.getState().showToast(msg);
  }
}

export function SimilarWindow({ id }: { id: WindowId }) {
  const entry = useSimilarEntry(id);
  const win = useLayoutStore((s) => {
    const found = s.layout.windows.find((w) => w.id === id);
    return found?.kind === "similar" ? found : null;
  });
  const searchByBars = useSimilarStore((s) => s.searchByBars);
  const updateFilters = useSimilarStore((s) => s.updateFilters);
  const setScrollTop = useSimilarStore((s) => s.setScrollTop);
  const toggleBookmark = useSimilarStore((s) => s.toggleBookmark);
  const setSort = useSimilarStore((s) => s.setSort);
  const toggleStarredOnly = useSimilarStore((s) => s.toggleStarredOnly);
  const swapWithPreviousHistory = useSimilarStore((s) => s.swapWithPreviousHistory);
  const accountState = useAccountStore((s) => s.status?.state);
  const syncState = useAccountStore((s) => (s.status?.state === "signed_in" ? s.status.sync.state : null));
  const setupHasSimilarChange = useSetupChangeStore((s) => s.kinds.includes("similar_pattern"));
  const libraryCount = useSimilarLibraryStore((s) => s.accountItems.length + s.localItems.length);
  const refreshLibrary = useSimilarLibraryStore((s) => s.refresh);
  const loadFullPattern = useSimilarLibraryStore((s) => s.loadFull);
  const [helpOpen, setHelpOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const libraryTriggerRef = useRef<HTMLButtonElement>(null);

  const layoutId = useLayoutStore((s) => s.layout.id);
  const restoredRefKey = useRef<string | null>(null);
  const restoreRetriesRef = useRef<number>(0);
  const restoredNavRef = useRef<string | null>(null);

  useEffect(() => {
    void refreshLibrary();
  }, [refreshLibrary, accountState, syncState, setupHasSimilarChange]);

  useEffect(() => {
    if (restoredNavRef.current === layoutId) return;
    if (entry.session && entry.nav.kind === "case") {
      restoredNavRef.current = layoutId;
      restoreHydratedCaseNav(id);
    }
  }, [entry.session, entry.nav.kind, id, layoutId]);

  const hasSession = entry.session !== null;
  const lastRefCode = win?.lastRef?.code ?? null;
  const lastRefStart = win?.lastRef?.start ?? null;
  const lastRefEnd = win?.lastRef?.end ?? null;
  const lastRefFiltersRef = useRef(win?.filters);
  lastRefFiltersRef.current = win?.filters;

  useEffect(() => {
    if (hasSession || !lastRefCode || !lastRefStart || !lastRefEnd) return;
    const key = `${layoutId}:${lastRefCode}@${lastRefStart}:${lastRefEnd}`;
    if (restoredRefKey.current === key) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubPending: (() => void) | null = null;
    const refToRestore = { code: lastRefCode, start: lastRefStart, end: lastRefEnd };
    const filters = lastRefFiltersRef.current ?? DEFAULT_SIMILAR_FILTERS;

    const attempt = async () => {
      if (cancelled) return;
      const before = useSimilarStore.getState().windows[id];
      if (before?.session || before?.status === "loading" || before?.status === "error") return;
      const result = await searchByBars(id, refToRestore, { filters });
      if (cancelled || result !== null) return;
      const latest = useSimilarStore.getState().windows[id];
      if (latest?.session || latest?.status === "error" || latest?.status === "loading") return;
      if (restoreRetriesRef.current >= 2) {
        restoredRefKey.current = null;
        return;
      }
      restoreRetriesRef.current += 1;
      timer = setTimeout(() => {
        if (!cancelled) void attempt();
      }, 250 * restoreRetriesRef.current);
    };

    const currentEntry = useSimilarStore.getState().windows[id];
    if (currentEntry?.session || currentEntry?.status === "error") return;
    if (currentEntry?.status === "loading") {
      unsubPending = useSimilarStore.subscribe((s) => {
        const next = s.windows[id];
        if (!next || next.session || next.status === "error") {
          unsubPending?.();
          unsubPending = null;
          return;
        }
        if (next.status === "idle") {
          unsubPending?.();
          unsubPending = null;
          if (!cancelled && restoredRefKey.current !== key) {
            restoredRefKey.current = key;
            restoreRetriesRef.current = 0;
            void attempt();
          }
        }
      });
    } else {
      restoredRefKey.current = key;
      restoreRetriesRef.current = 0;
      void attempt();
    }

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      unsubPending?.();
      if (!useSimilarStore.getState().windows[id]?.session && restoredRefKey.current === key) {
        restoredRefKey.current = null;
      }
    };
  }, [hasSession, id, layoutId, lastRefCode, lastRefEnd, lastRefStart, searchByBars]);

  const view = useMemo(
    () => (entry.session ? visibleMatchesOf(entry.session) : { rows: [] as VisibleMatchRow[], cursorIndex: -1 }),
    [entry.session],
  );

  const handleSelectRow = useCallback(
    (row: VisibleMatchRow) => {
      navigateToCase(id, row.key);
    },
    [id],
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || saveOpen || libraryOpen || helpOpen) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("[popover]:popover-open, [role='dialog']")) return;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const key = e.key;
    if (key === "ArrowDown" || key === "j") {
      e.preventDefault();
      navigateStepCase(id, 1);
    } else if (key === "ArrowUp" || key === "k") {
      e.preventDefault();
      navigateStepCase(id, -1);
    } else if (key === "Enter") {
      if (target?.closest("button, a, select, [role='button']")) return;
      if (entry.session?.cursorKey) {
        e.preventDefault();
        navigateToCase(id, entry.session.cursorKey);
      } else if (view.rows.length > 0) {
        e.preventDefault();
        navigateToCase(id, view.rows[0]!.key);
      }
    } else if (key === "r" || key === "R") {
      e.preventDefault();
      void runRecentFiveSearch(id);
    } else if (key === "s" || key === "S") {
      if (entry.session) {
        e.preventDefault();
        setLibraryOpen(false);
        setSaveOpen(true);
      }
    } else if (key === "l" || key === "L") {
      e.preventDefault();
      setSaveOpen(false);
      void refreshLibrary();
      setLibraryOpen(true);
    } else if (key === "?") {
      e.preventDefault();
      e.stopPropagation();
      setHelpOpen(true);
    }
  };

  const session = entry.session;

  const handleResearchSnapshot = useCallback(async () => {
    if (!session?.snapshotOf) return;
    const libState = useSimilarLibraryStore.getState();
    const found =
      libState.accountItems.find((e) => e.id === session.snapshotOf?.id) ??
      libState.localItems.find((e) => e.id === session.snapshotOf?.id);
    let fullSnapshot = null;
    if (found) {
      try {
        fullSnapshot = await loadFullPattern(found.id, found.source);
      } catch {
        fullSnapshot = null;
      }
    }
    if (fullSnapshot) {
      await useSimilarStore.getState().searchByFeatures(
        id,
        {
          code: fullSnapshot.ref.code,
          name: fullSnapshot.ref.name,
          start: fullSnapshot.ref.start,
          end: fullSnapshot.ref.end,
          market: fullSnapshot.ref.market,
          bars: fullSnapshot.ref.features,
          frame: fullSnapshot.ref.frame,
          previewBars: fullSnapshot.ref.bars,
          coreStartIndex: fullSnapshot.ref.coreStartIndex,
        },
        {
          filters: session.filters,
          libId: session.libId ?? fullSnapshot.id,
          libName: session.libName ?? fullSnapshot.name,
          newAfterDay: session.snapshotOf.savedLastDay,
          savedBookmarks: session.bookmarks,
          savedSnapshot: fullSnapshot.snapshot,
        },
      );
      navigateToRef(id);
      return;
    }
    const fallbackSnapshot = buildSavedSnapshotFromSession(session);
    await useSimilarStore.getState().searchByFeatures(
      id,
      {
        code: session.reference.code,
        name: session.reference.name,
        start: session.reference.start,
        end: session.reference.end,
        market: session.market,
        bars: session.reference.features,
        frame: session.reference.frame,
        previewBars: session.reference.bars,
        coreStartIndex: session.reference.coreStartIndex,
      },
      {
        filters: session.filters,
        libId: session.libId,
        libName: session.libName,
        newAfterDay: session.snapshotOf.savedLastDay,
        savedBookmarks: session.bookmarks,
        savedSnapshot: fallbackSnapshot,
      },
    );
    navigateToRef(id);
  }, [id, loadFullPattern, session]);

  return (
    <div
      className="sim-window"
      data-testid="similar-window"
      data-window-id={id}
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <div className="sim-topbar">
        <span className="sim-topbar-hint">
          {entry.status === "loading" ? "닮은 구간을 찾는 중..." : "차트 구간 선택 또는 최근 5봉"}
        </span>
        <div className="sim-topbar-right">
          <button
            type="button"
            className="sim-btn-ghost"
            data-testid="similar-recent-5"
            onClick={() => void runRecentFiveSearch(id)}
            title="연동 차트 종목의 최근 5봉으로 찾기 (R)"
          >
            최근 5봉
          </button>
          <button
            ref={libraryTriggerRef}
            type="button"
            className="sim-btn-ghost"
            data-testid="similar-library-trigger"
            aria-haspopup="dialog"
            aria-expanded={libraryOpen}
            onClick={() => {
              if (!libraryOpen) void refreshLibrary();
              setLibraryOpen((prev) => !prev);
            }}
            title="저장된 패턴 목록 열기 (L)"
          >
            저장된 패턴 {libraryCount} ▾
          </button>
        </div>
      </div>

      {entry.error && (
        <div className="sim-error-bar" role="alert" data-testid="similar-error">
          {entry.error}
        </div>
      )}

      {!session ? (
        <div className="sim-empty" data-testid="similar-empty">
          <p className="sim-empty-title">차트에서 3~15봉을 고르거나 최근 5봉으로 찾아보세요</p>
          <p className="sim-empty-desc">
            유사 패턴 창은 연동 차트를 자동으로 따라가지 않아요. 사례를 둘러봐도 검색 목록과 위치가 그대로 남습니다.
          </p>
          <button
            type="button"
            className="sim-btn-primary"
            data-testid="similar-empty-recent-5"
            onClick={() => void runRecentFiveSearch(id)}
          >
            최근 5봉으로 찾기 (R)
          </button>
        </div>
      ) : (
        <>
          <div className="sim-top-section">
            <SimilarRefCard
              session={session}
              hasHistory={entry.history.length > 0}
              onSwapHistory={() => {
                const restored = swapWithPreviousHistory(id);
                if (restored) {
                  if (restored.cursorKey) {
                    navigateToCase(id, restored.cursorKey);
                  } else {
                    navigateToRef(id);
                  }
                }
              }}
              onOpenSave={() => {
                setLibraryOpen(false);
                setSaveOpen(true);
              }}
              onFocusRef={() => navigateToRef(id)}
            />
            <SimilarFilters
              filters={session.filters}
              disabled={entry.status === "loading"}
              onChange={(patch) => {
                void updateFilters(id, patch);
              }}
            />
          </div>

          <SimilarMatchList
            session={session}
            rows={view.rows}
            cursorIndex={view.cursorIndex}
            loading={entry.status === "loading"}
            onSelect={handleSelectRow}
            onToggleBookmark={(key) => {
              toggleBookmark(id, key);
            }}
            onSortChange={(sort) => setSort(id, sort)}
            onToggleStarredOnly={() => toggleStarredOnly(id)}
            onRelaxFilter={(patch) => {
              void updateFilters(id, patch);
            }}
            onScrollChange={(top) => setScrollTop(id, top)}
            onResearchToday={() => {
              void handleResearchSnapshot();
            }}
          />

          <div className="sim-footer">
            <span>↑↓ 훑기 · [ ] 사례 · B ★ · S 저장 · L 목록</span>
            <div className="sim-footer-right">
              <button
                type="button"
                className="sim-footer-help-btn"
                data-testid="similar-help-btn"
                onClick={() => setHelpOpen(true)}
                title="유사 패턴 단축키 (?)"
              >
                ?
              </button>
              <span className="sim-footer-pos" data-testid="similar-footer-pos">
                {view.cursorIndex >= 0 ? `${view.cursorIndex + 1} / ${view.rows.length}` : `${view.rows.length}건`}
              </span>
            </div>
          </div>
        </>
      )}

      {session && (
        <SimilarSaveModal
          open={saveOpen}
          winId={id}
          session={session}
          onClose={() => setSaveOpen(false)}
        />
      )}

      <SimilarLibraryPopover
        open={libraryOpen}
        anchorRef={libraryTriggerRef}
        winId={id}
        session={session}
        history={entry.history}
        onClose={() => setLibraryOpen(false)}
        onOpenSave={() => setSaveOpen(true)}
      />

      <SimilarShortcutHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
}
