import type { WindowId } from "../../layout/kinds";
import { useSelectionStore } from "../../stores/selection";
import { CogIcon } from "../../ui/icons";

export function ChartSettingsButton({ cellId, variant = "dock", onToggle }: { cellId: WindowId; variant?: "dock" | "window"; onToggle?: () => void }) {
  const open = useSelectionStore((s) => s.chartRightPanels[cellId] !== undefined);
  const className = variant === "dock" ? "dock-chart-settings phone:hidden" : "window-action window-chart-settings phone:hidden";

  return (
    <button
      type="button"
      className={className}
      data-chart-panel-toggle={cellId}
      aria-label="차트 설정 패널"
      aria-pressed={open}
      title={open ? "차트 설정 패널 닫기" : "차트 설정 패널 열기"}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => {
        useSelectionStore.getState().toggleChartRightPanel(cellId, "indicators");
        onToggle?.();
      }}
    >
      <CogIcon size={14} />
    </button>
  );
}
