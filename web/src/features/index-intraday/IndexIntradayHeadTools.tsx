import { lazy, Suspense, useEffect, useRef } from "react";
import type { WindowId } from "../../layout/kinds";
import { useIndexSettingsOpen, useIndexSettingsPanel } from "../../stores/indexSettingsPanel";
import { CogIcon } from "../../ui/icons";

const IndexIntradaySettingsPopover = lazy(() => import("./IndexIntradaySettingsPopover").then((module) => ({ default: module.IndexIntradaySettingsPopover })));

export function IndexIntradayHeadTools({ windowId, variant }: { windowId: WindowId; variant: "dock" | "window" }) {
  const button = useRef<HTMLButtonElement>(null);
  const open = useIndexSettingsOpen(windowId);
  useEffect(() => () => useIndexSettingsPanel.getState().close(windowId), [windowId]);
  return (
    <>
      <button
        ref={button}
        type="button"
        className={variant === "dock" ? "dock-chart-settings" : "window-action window-chart-settings"}
        data-testid="index-intraday-settings-button"
        aria-label="지수 당일 설정"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="지수 당일 설정"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => useIndexSettingsPanel.getState().toggle(windowId)}
      >
        <CogIcon size={14} />
      </button>
      {open && (
        <Suspense fallback={null}>
          <IndexIntradaySettingsPopover windowId={windowId} anchor={button} />
        </Suspense>
      )}
    </>
  );
}
