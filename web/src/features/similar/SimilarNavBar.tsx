import { useShallow } from "zustand/react/shallow";
import type { WindowId } from "../../layout/kinds";
import { useDrawingSession } from "../../stores/drawingSession";
import { useLayoutStore } from "../../stores/layout";
import { isChartLinkedToSimilar, useSimilarStore, visibleMatchesOf, type SimilarWindowEntry } from "../../stores/similar";
import { useUiStore } from "../../stores/ui";
import type { CaseKey } from "../../stores/similarExplain";
import { findMatchByKey, navigateStepCase, navigateToRef, resumeFromFree } from "./navigate";
import "./similar.css";
import "./similarChart.css";

type LayoutWindows = ReturnType<typeof useLayoutStore.getState>["layout"]["windows"];

interface CaseBarView {
  readonly kind: "case";
  readonly winId: WindowId;
  readonly pos: number;
  readonly total: number;
  readonly score: number;
  readonly bookmarked: boolean;
  readonly canPrev: boolean;
  readonly canNext: boolean;
  readonly key: CaseKey;
}

interface FreeBarView {
  readonly kind: "free";
  readonly winId: WindowId;
  readonly resumeKind: "ref" | "case";
  readonly resumeLabel: string;
}

type NavBarView = CaseBarView | FreeBarView;

function describeBar(winId: WindowId, entry: SimilarWindowEntry): NavBarView | null {
  const session = entry.session;
  if (!session) return null;
  const nav = entry.nav;
  const { rows } = visibleMatchesOf(session);
  if (nav.kind === "case") {
    const rowIdx = rows.findIndex((r) => r.key === nav.key);
    const match = rowIdx >= 0 ? rows[rowIdx]!.match : findMatchByKey(session, nav.key);
    if (!match) return null;
    const total = rows.length;
    return {
      kind: "case",
      winId,
      pos: rowIdx >= 0 ? rowIdx + 1 : 0,
      total,
      score: Math.round(match.score),
      bookmarked: session.bookmarks.includes(nav.key),
      canPrev: rowIdx > 0 || (rowIdx === -1 && total > 0),
      canNext: (rowIdx >= 0 && rowIdx < total - 1) || (rowIdx === -1 && total > 0),
      key: nav.key,
    };
  }
  if (nav.kind === "free" && nav.resume !== null && !nav.dismissed) {
    if (nav.resume.kind !== "case") return { kind: "free", winId, resumeKind: "ref", resumeLabel: "↶ 기준" };
    const resumeKey = nav.resume.key;
    const rowIdx = rows.findIndex((r) => r.key === resumeKey);
    return {
      kind: "free",
      winId,
      resumeKind: "case",
      resumeLabel: rowIdx >= 0 ? `↶ 사례 ${rowIdx + 1}/${rows.length}` : "↶ 사례",
    };
  }
  return null;
}

function findBarForCell(
  windows: Record<WindowId, SimilarWindowEntry>,
  layoutWindows: LayoutWindows,
  cellId: WindowId,
): NavBarView | null {
  const chart = layoutWindows.find((w) => w.id === cellId && w.kind === "chart");
  if (!chart || chart.kind !== "chart") return null;
  let freeFallback: { winId: WindowId; entry: SimilarWindowEntry } | null = null;
  for (const [id, entry] of Object.entries(windows) as [WindowId, SimilarWindowEntry][]) {
    if (!entry.session) continue;
    const simWin = layoutWindows.find((w) => w.id === id && w.kind === "similar");
    if (!simWin || simWin.kind !== "similar" || !isChartLinkedToSimilar(chart, simWin)) continue;
    if (entry.nav.kind === "case" && entry.nav.cellId === cellId) return describeBar(id, entry);
    if (
      entry.nav.kind === "free" &&
      entry.nav.cellId === cellId &&
      entry.nav.resume !== null &&
      !entry.nav.dismissed &&
      freeFallback === null
    ) {
      freeFallback = { winId: id, entry };
    }
  }
  return freeFallback ? describeBar(freeFallback.winId, freeFallback.entry) : null;
}

export function SimilarNavBar({ cellId }: { cellId: WindowId }) {
  const layoutWindows = useLayoutStore((s) => s.layout.windows);
  const bar = useSimilarStore(useShallow((s) => findBarForCell(s.windows, layoutWindows, cellId)));
  const toggleBookmark = useSimilarStore((s) => s.toggleBookmark);
  const dismissFreeBar = useSimilarStore((s) => s.dismissFreeBar);
  const keepDrawing = useUiStore((s) => s.prefs.drawing.keepDrawing);
  const drawingActive = useDrawingSession(
    (s) => s.pinnedTool !== null || (keepDrawing && (s.tool !== null || s.mode !== null)),
  );

  if (bar === null) return null;
  const belowHud = drawingActive ? "true" : undefined;

  if (bar.kind === "case") {
    const { winId } = bar;
    return (
      <div className="sim-nav-bar-host">
        <div
          className="sim-nav-bar sim-nav-bar-case"
          data-testid="similar-nav-bar"
          data-nav-kind="case"
          data-below-hud={belowHud}
          data-chart-control=""
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="sim-nav-stepper">
            <button
              type="button"
              className="sim-nav-icon-btn"
              data-testid="similar-nav-prev"
              disabled={!bar.canPrev}
              aria-label="이전 사례 ([)"
              title="이전 사례 ([)"
              onClick={() => navigateStepCase(winId, -1, cellId)}
            >
              ‹
            </button>
            <span className="sim-nav-pos" data-testid="similar-nav-pos">
              {bar.pos > 0 ? `${bar.pos} / ${bar.total}` : `${bar.total}건`}
            </span>
            <button
              type="button"
              className="sim-nav-icon-btn"
              data-testid="similar-nav-next"
              disabled={!bar.canNext}
              aria-label="다음 사례 (])"
              title="다음 사례 (])"
              onClick={() => navigateStepCase(winId, 1, cellId)}
            >
              ›
            </button>
          </div>

          <span className="sim-nav-score" data-testid="similar-nav-score" title="일치도" aria-label={`일치도 ${bar.score}`}>
            {bar.score}
          </span>

          <button
            type="button"
            className="sim-nav-icon-btn sim-nav-star"
            data-testid="similar-nav-star"
            aria-pressed={bar.bookmarked}
            aria-label={bar.bookmarked ? "사례 북마크 해제 (B)" : "사례 북마크 추가 (B)"}
            title="북마크 (B)"
            onClick={() => toggleBookmark(winId, bar.key)}
          >
            {bar.bookmarked ? "★" : "☆"}
          </button>

          <button
            type="button"
            className="sim-nav-icon-btn"
            data-testid="similar-nav-ref"
            aria-label="기준 패턴으로 돌아가기 (Esc)"
            title="기준 패턴으로 돌아가기 (Esc)"
            onClick={() => navigateToRef(winId, cellId)}
          >
            ↶
          </button>
        </div>
      </div>
    );
  }

  const { winId } = bar;
  return (
    <div className="sim-nav-bar-host">
      <div
        className="sim-nav-bar sim-nav-bar-free"
        data-testid="similar-nav-bar"
        data-nav-kind="free"
        data-below-hud={belowHud}
        data-chart-control=""
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="sim-nav-btn sim-nav-btn-primary"
          data-testid="similar-nav-resume"
          aria-label="보던 위치로 돌아가기 (Esc)"
          title="보던 위치로 돌아가기 (Esc)"
          onClick={() => resumeFromFree(winId)}
        >
          {bar.resumeLabel}
        </button>

        {bar.resumeKind === "case" && (
          <button
            type="button"
            className="sim-nav-btn"
            data-testid="similar-nav-ref"
            title="기준 패턴으로 돌아가기"
            onClick={() => navigateToRef(winId, cellId)}
          >
            기준
          </button>
        )}

        <button
          type="button"
          className="sim-nav-icon-btn"
          data-testid="similar-nav-dismiss"
          aria-label="돌아가기 막대 닫기"
          onClick={() => dismissFreeBar(winId)}
        >
          ×
        </button>
      </div>
    </div>
  );
}
