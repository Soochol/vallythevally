import { lazy, memo, Suspense, type RefObject, useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useCodeStage } from "../../stores/customIndicatorStage";
import type { WindowState } from "../../stores/layout";
import { isRealtimeWindow, useVisitorRealtimeClosed } from "../../stores/visitorGate";
import { useAnyIndicatorAlertOn } from "../price-alerts/indicatorAlertsOn";
import { ScreenPartBoundary, ScreenPartFailure } from "../shell/screenPart";
import { WINDOW_KIND_VIEWS } from "./windowKindViews";
import { useWindowVisible, WindowVisibleProvider } from "./windowVisibility";
import { useWorkspaceAwake } from "./workspaceAwake";

const VisitorRealtimeNotice = lazy(() => import("../visitor/VisitorRealtimeNotice").then((module) => ({ default: module.VisitorRealtimeNotice })));

type WindowHostProps = { window: WindowState; panel: string | null; tucked?: boolean; parking: RefObject<HTMLDivElement | null> };

export const WindowHost = memo(
  function WindowHost({ window, panel, tucked = false, parking }: WindowHostProps) {
    const [host] = useState(() => {
      const element = document.createElement("div");
      element.className = "dock-window-host";
      element.dataset.windowKind = window.kind;
      return element;
    });
    const workspaceVisible = useWindowVisible();
    const stage = useCodeStage((s) => (s.windowId === window.id ? s.element : null));
    const awake = useWorkspaceAwake();
    const alerting = useAnyIndicatorAlertOn();
    const needed = workspaceVisible || awake || (alerting && window.kind === "chart");
    const active = needed && (panel !== null || stage !== null);
    const visible = workspaceVisible && active;
    const [everPlaced, setEverPlaced] = useState(active);
    if (active && !everPlaced) setEverPlaced(true);
    useLayoutEffect(() => {
      const destination = stage ?? ((panel && document.getElementById(panel)) || parking.current);
      if (destination && host.parentElement !== destination) destination.appendChild(host);
    });
    useLayoutEffect(() => () => host.remove(), [host]);
    useEffect(() => {
      if (needed) WINDOW_KIND_VIEWS[window.kind].content.preload();
    }, [needed, window.kind]);
    const { Content } = WINDOW_KIND_VIEWS[window.kind].content;
    const loginOnly = useVisitorRealtimeClosed() && isRealtimeWindow(window.kind);
    const staysWhenHidden = tucked || window.kind === "chart";
    return createPortal(
      (staysWhenHidden ? everPlaced : active) ? (
        <WindowVisibleProvider value={visible}>
          <ScreenPartBoundary fallback={<ScreenPartFailure />}>
            <Suspense fallback={null}>
              {loginOnly ? <VisitorRealtimeNotice /> : <Content id={window.id} />}
            </Suspense>
          </ScreenPartBoundary>
        </WindowVisibleProvider>
      ) : null,
      host,
      window.id,
    );
  },
  (prev, next) =>
    prev.window.id === next.window.id
    && prev.window.kind === next.window.kind
    && prev.panel === next.panel
    && prev.tucked === next.tucked
    && prev.parking === next.parking,
);
