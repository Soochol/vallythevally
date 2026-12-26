import { keyTitle } from "../../lib/hotkeys";
import type { WindowId } from "../../layout/kinds";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { CogIcon } from "../../ui/icons";

export function ChartSettingsButton({ cellId, variant = "dock", text = true, onToggle }: { cellId: WindowId; variant?: "dock" | "window"; text?: boolean; onToggle?: () => void }) {
  const open = useSelectionStore((s) => s.indicatorWindow?.cellId === cellId);
  const keys = useActionKeys();
  const className = variant === "dock" ? "dock-chart-settings phone:hidden" : "window-action window-chart-settings phone:hidden";

  return (
    <button
      type="button"
      className={text ? `${className} chart-panel-text` : className}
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
      {text ? "지표·설정" : <CogIcon size={14} />}
    </button>
  );
}
