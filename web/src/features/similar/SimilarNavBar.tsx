import { useMemo } from "react";
import type { WindowId } from "../../layout/kinds";
import { useDrawingSession } from "../../stores/drawingSession";
import { useLayoutStore } from "../../stores/layout";
import { isChartLinkedToSimilar, useSimilarStore, visibleMatchesOf, type SimilarWindowEntry } from "../../stores/similar";
import { useUiStore } from "../../stores/ui";
import { Kbd } from "../ui/Kbd";
import { formatCompactRange } from "../../stores/similarExplain";
import { findMatchByKey, navigateStepCase, navigateToRef, resumeFromFree } from "./navigate";
import "./similar.css";
import "./similarChart.css";

interface ActiveBarTarget {
  readonly winId: WindowId;
  readonly entry: SimilarWindowEntry;
}

type LayoutWindows = ReturnType<typeof useLayoutStore.getState>["layout"]["windows"];

function findBarTargetForCell(
  windows: Record<WindowId, SimilarWindowEntry>,
  layoutWindows: LayoutWindows,
  cellId: WindowId,
): ActiveBarTarget | null {
  const chart = layoutWindows.find((w) => w.id === cellId && w.kind === "chart");
  if (!chart || chart.kind !== "chart") return null;
  let freeFallback: ActiveBarTarget | null = null;
  for (const [id, entry] of Object.entries(windows) as [WindowId, SimilarWindowEntry][]) {
    if (!entry.session) continue;
    const simWin = layoutWindows.find((w) => w.id === id && w.kind === "similar");
    if (!simWin || simWin.kind !== "similar" || !isChartLinkedToSimilar(chart, simWin)) continue;
    if (entry.nav.kind === "case" && entry.nav.cellId === cellId) {
      return { winId: id, entry };
    }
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
  return freeFallback;
}

export function SimilarNavBar({ cellId }: { cellId: WindowId }) {
  const layoutWindows = useLayoutStore((s) => s.layout.windows);
  const similarWindows = useSimilarStore((s) => s.windows);
  const toggleBookmark = useSimilarStore((s) => s.toggleBookmark);
  const dismissFreeBar = useSimilarStore((s) => s.dismissFreeBar);
  const keepDrawing = useUiStore((s) => s.prefs.drawing.keepDrawing);
  const drawingActive = useDrawingSession(
    (s) => s.pinnedTool !== null || (keepDrawing && (s.tool !== null || s.mode !== null)),
  );

  const target = useMemo(
    () => findBarTargetForCell(similarWindows, layoutWindows, cellId),
    [similarWindows, layoutWindows, cellId],
  );

  if (!target) return null;
  const session = target.entry.session;
  if (!session) return null;

  const { winId, entry } = target;
  const nav = entry.nav;
  const { rows } = visibleMatchesOf(session);

  if (nav.kind === "case") {
    const rowIdx = rows.findIndex((r) => r.key === nav.key);
    const match = rowIdx >= 0 ? rows[rowIdx]!.match : findMatchByKey(session, nav.key);
    if (!match) return null;
    const total = rows.length;
    const pos = rowIdx >= 0 ? rowIdx + 1 : 0;
    const bookmarked = session.bookmarks.includes(nav.key);
    const canPrev = rowIdx > 0 || (rowIdx === -1 && total > 0);
    const canNext = (rowIdx >= 0 && rowIdx < total - 1) || (rowIdx === -1 && total > 0);

    return (
      <div className="sim-nav-bar-host">
        <div
          className="sim-nav-bar sim-nav-bar-case"
          data-testid="similar-nav-bar"
          data-nav-kind="case"
          data-below-hud={drawingActive ? "true" : undefined}
          data-chart-control=""
          onPointerDown={(e) => e.stopPropagation()}
        >
        <div className="sim-nav-stepper">
          <button
            type="button"
            className="sim-nav-icon-btn"
            data-testid="similar-nav-prev"
            disabled={!canPrev}
            aria-label="이전 사례 ([)"
            title="이전 사례 ([)"
            onClick={() => navigateStepCase(winId, -1, cellId)}
          >
            ‹
          </button>
          <span className="sim-nav-pos" data-testid="similar-nav-pos">
            {pos > 0 ? `${pos} / ${total}` : `${total}건`}
          </span>
          <button
            type="button"
            className="sim-nav-icon-btn"
            data-testid="similar-nav-next"
            disabled={!canNext}
            aria-label="다음 사례 (])"
            title="다음 사례 (])"
            onClick={() => navigateStepCase(winId, 1, cellId)}
          >
            ›
          </button>
        </div>

        <span className="sim-nav-info" data-testid="similar-nav-info">
          <span className="sim-nav-swatch" aria-hidden="true" />
          <span className="sim-nav-name">{match.name}</span>
          <span className="sim-nav-dates">{formatCompactRange(match.start, match.end)}</span>
          <span className="sim-nav-score">일치 {Math.round(match.score)}</span>
        </span>

        <button
          type="button"
          className="sim-nav-icon-btn sim-nav-star"
          data-testid="similar-nav-star"
          aria-pressed={bookmarked}
          aria-label={bookmarked ? "사례 북마크 해제 (B)" : "사례 북마크 추가 (B)"}
          title="북마크 (B)"
          onClick={() => toggleBookmark(winId, nav.key)}
        >
          {bookmarked ? "★" : "☆"}
        </button>

        <button
          type="button"
          className="sim-nav-btn"
          data-testid="similar-nav-ref"
          onClick={() => navigateToRef(winId, cellId)}
          title="기준 패턴으로 돌아가기 (Esc)"
        >
          <span>↶ 기준 패턴</span>
          <Kbd variant="box">Esc</Kbd>
        </button>
        </div>
      </div>
    );
  }

  if (nav.kind === "free" && nav.resume !== null && !nav.dismissed) {
    const resume = nav.resume;
    let resumeDesc = "기준 패턴";
    let resumeBtnLabel = "↶ 기준 패턴으로 돌아가기";
    if (resume.kind === "case") {
      const rowIdx = rows.findIndex((r) => r.key === resume.key);
      const match = rowIdx >= 0 ? rows[rowIdx]!.match : findMatchByKey(session, resume.key);
      const posLabel = rowIdx >= 0 ? `${rowIdx + 1}/${rows.length}` : "사례";
      resumeDesc = match ? `사례 ${posLabel} ${match.name}` : `사례 ${posLabel}`;
      resumeBtnLabel = rowIdx >= 0 ? `↶ ${posLabel}로 돌아가기` : "↶ 사례로 돌아가기";
    }

    return (
      <div className="sim-nav-bar-host">
        <div
          className="sim-nav-bar sim-nav-bar-free"
          data-testid="similar-nav-bar"
          data-nav-kind="free"
          data-below-hud={drawingActive ? "true" : undefined}
          data-chart-control=""
          onPointerDown={(e) => e.stopPropagation()}
        >
        <span className="sim-nav-free-msg">
          <span className="sim-nav-dot" aria-hidden="true" />
          <span className="sim-nav-free-text">유사 패턴 검색이 그대로 있어요 · {resumeDesc}</span>
        </span>

        <button
          type="button"
          className="sim-nav-btn sim-nav-btn-primary"
          data-testid="similar-nav-resume"
          onClick={() => resumeFromFree(winId)}
          title="보던 위치로 돌아가기 (Esc)"
        >
          <span>{resumeBtnLabel}</span>
          <Kbd variant="box">Esc</Kbd>
        </button>

        {resume.kind === "case" && (
          <button
            type="button"
            className="sim-nav-btn"
            data-testid="similar-nav-ref"
            onClick={() => navigateToRef(winId, cellId)}
          >
            기준 패턴
          </button>
        )}

        <button
          type="button"
          className="sim-nav-icon-btn"
          data-testid="similar-nav-dismiss"
          aria-label="돌아가기 막대 닫기"
          title="막대 닫기 (검색은 창에 그대로 남아요)"
          onClick={() => dismissFreeBar(winId)}
        >
          ×
        </button>
        </div>
      </div>
    );
  }

  return null;
}
