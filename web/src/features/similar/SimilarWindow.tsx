import { useCallback, useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { fetchBarsPage } from "../../api/bars";
import type { KstDate } from "../../api/generated/KstDate";
import type { WindowId } from "../../layout/kinds";
import { kstIsoDate } from "../../lib/kst";
import { chartWindows, useLayoutStore, type ChartWindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarEntry, useSimilarStore, visibleMatchesOf, type VisibleMatchRow } from "../../stores/similar";
import { DEFAULT_SIMILAR_FILTERS } from "./explain";
import { SimilarFilters } from "./SimilarFilters";
import { SimilarMatchList } from "./SimilarMatchList";
import { SimilarRefCard } from "./SimilarRefCard";
import "./similar.css";

const RECENT_BAR_COUNT = 5;

export function findLinkedChart(winId: WindowId): ChartWindowState | null {
  const layout = useLayoutStore.getState().layout;
  const activeCell = useSelectionStore.getState().activeCell;
  const selfWin = layout.windows.find((w) => w.id === winId);
  const charts = chartWindows(layout);
  if (charts.length === 0) return null;
  if (selfWin && selfWin.link !== null) {
    const linked = charts.find((c) => c.link === selfWin.link);
    if (linked) return linked;
  }
  const active = charts.find((c) => c.id === activeCell);
  return active ?? charts[0] ?? null;
}

export async function runRecentFiveSearch(winId: WindowId, preferredCellId?: WindowId): Promise<void> {
  const layout = useLayoutStore.getState().layout;
  const chart =
    (preferredCellId ? chartWindows(layout).find((c) => c.id === preferredCellId) : undefined) ??
    findLinkedChart(winId);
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
  const selectCase = useSimilarStore((s) => s.selectCase);
  const stepCase = useSimilarStore((s) => s.stepCase);
  const setScrollTop = useSimilarStore((s) => s.setScrollTop);
  const toggleBookmark = useSimilarStore((s) => s.toggleBookmark);
  const setSort = useSimilarStore((s) => s.setSort);
  const toggleStarredOnly = useSimilarStore((s) => s.toggleStarredOnly);
  const swapWithPreviousHistory = useSimilarStore((s) => s.swapWithPreviousHistory);

  const restoredRefKey = useRef<string | null>(null);

  useEffect(() => {
    if (entry.session || entry.status === "loading") return;
    const lastRef = win?.lastRef;
    if (!lastRef) return;
    const key = `${lastRef.code}@${lastRef.start}:${lastRef.end}`;
    if (restoredRefKey.current === key) return;
    restoredRefKey.current = key;
    void searchByBars(id, lastRef, { filters: win?.filters ?? DEFAULT_SIMILAR_FILTERS });
  }, [entry.session, entry.status, id, searchByBars, win?.filters, win?.lastRef]);

  const view = useMemo(
    () => (entry.session ? visibleMatchesOf(entry.session) : { rows: [] as VisibleMatchRow[], cursorIndex: -1 }),
    [entry.session],
  );

  const handleSelectRow = useCallback(
    (row: VisibleMatchRow) => {
      const chart = findLinkedChart(id);
      selectCase(id, row.key, chart?.id);
    },
    [id, selectCase],
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const key = e.key;
    if (key === "ArrowDown" || key === "j") {
      e.preventDefault();
      const chart = findLinkedChart(id);
      stepCase(id, 1, chart?.id);
    } else if (key === "ArrowUp" || key === "k") {
      e.preventDefault();
      const chart = findLinkedChart(id);
      stepCase(id, -1, chart?.id);
    } else if (key === "b" || key === "B") {
      if (entry.session?.cursorKey) {
        e.preventDefault();
        toggleBookmark(id, entry.session.cursorKey);
      }
    } else if (key === "r" || key === "R") {
      e.preventDefault();
      void runRecentFiveSearch(id);
    }
  };

  const session = entry.session;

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
                swapWithPreviousHistory(id);
              }}
              onOpenSave={() => {
                useSelectionStore.getState().showToast("패턴 저장은 다음 단계에서 열립니다");
              }}
              onFocusRef={() => selectCase(id, null)}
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
          />

          <div className="sim-footer">
            <span>↑↓ 훑기 · B ★ · R 최근 5봉</span>
            <span className="sim-footer-pos" data-testid="similar-footer-pos">
              {view.cursorIndex >= 0 ? `${view.cursorIndex + 1} / ${view.rows.length}` : `${view.rows.length}건`}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
