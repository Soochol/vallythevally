import type { WindowId } from "../../layout/kinds";
import { useSimilarStore } from "../../stores/similar";
import { useSimilarWindowForCell } from "./linkedSimilar";
import { runRecentFiveSearch } from "./SimilarWindow";
import "./similar.css";

interface SimilarChartHeadToolsProps {
  cellId: WindowId;
  variant: "dock" | "window";
}

export function SimilarChartHeadTools({ cellId, variant }: SimilarChartHeadToolsProps) {
  const simWin = useSimilarWindowForCell(cellId);
  const selectMode = useSimilarStore((s) => s.selectModeByCell[cellId] ?? false);
  const toggleSelectMode = useSimilarStore((s) => s.toggleSelectMode);

  if (!simWin) return null;

  const baseClass = variant === "dock" ? "sim-head-btn phone:hidden" : "sim-head-btn phone:hidden";

  return (
    <span className="sim-head-tools" data-chart-control="">
      <button
        type="button"
        className={baseClass}
        data-testid="chart-similar-select-toggle"
        aria-pressed={selectMode}
        title="켜진 동안 차트를 좌우로 끌어 3~15봉 선택 (꺼진 상태에서도 Shift+끌기 가능)"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => toggleSelectMode(cellId)}
      >
        구간 선택
      </button>
      <button
        type="button"
        className={baseClass}
        data-testid="chart-similar-recent-5"
        title="이 종목 최근 5봉으로 닮은 패턴 찾기 (R)"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => void runRecentFiveSearch(simWin.id)}
      >
        최근 5봉
      </button>
    </span>
  );
}
