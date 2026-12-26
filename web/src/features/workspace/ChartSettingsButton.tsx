import { keyTitle } from "../../lib/hotkeys";
import type { WindowId } from "../../layout/kinds";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { CogIcon } from "../../ui/icons";

export function ChartSettingsButton({ cellId, variant = "dock", onToggle }: { cellId: WindowId; variant?: "dock" | "window"; onToggle?: () => void }) {
  const open = useSelectionStore((s) => s.indicatorWindow?.cellId === cellId);
  const keys = useActionKeys();
  const className = variant === "dock" ? "dock-chart-settings phone:hidden" : "window-action window-chart-settings phone:hidden";

  return (
    <button
      type="button"
      className={className}
      data-chart-panel-toggle={cellId}
      aria-label="지표·설정"
      aria-pressed={open}
      title={open ? "지표와 차트 설정 닫기" : keyTitle("지표와 차트 설정", keys, "indicators")}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => {
        useSelectionStore.getState().toggleIndicatorWindow(cellId);
        onToggle?.();
      }}
    >
      <CogIcon size={14} />
    </button>
  );
}
