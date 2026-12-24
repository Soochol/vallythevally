import { lazy, memo, Suspense, type RefObject, useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useServerModeStore } from "../../api/serverMode";
import type { WindowState } from "../../stores/layout";
import { useIsVisitor } from "../../stores/persist";
import { isRealtimeWindow } from "../../stores/visitorGate";
import { ScreenPartBoundary, ScreenPartFailure } from "../shell/screenPart";
import { WINDOW_KIND_VIEWS } from "./windowKindViews";
import { useWindowVisible, WindowVisibleProvider } from "./windowVisibility";

const VisitorRealtimeNotice = lazy(() => import("../visitor/VisitorRealtimeNotice").then((module) => ({ default: module.VisitorRealtimeNotice })));

type WindowHostProps = { window: WindowState; panel: string | null; parking: RefObject<HTMLDivElement | null> };

export const WindowHost = memo(
  function WindowHost({ window, panel, parking }: WindowHostProps) {
    const [host] = useState(() => {
      const element = document.createElement("div");
      element.className = "dock-window-host";
      element.dataset.windowKind = window.kind;
      return element;
    });
    const workspaceVisible = useWindowVisible();
    const active = panel !== null;
    const visible = workspaceVisible && active;
    useLayoutEffect(() => {
      const destination = (panel && document.getElementById(panel)) || parking.current;
      if (destination && host.parentElement !== destination) destination.appendChild(host);
    });
    useLayoutEffect(() => () => host.remove(), [host]);
    useEffect(() => WINDOW_KIND_VIEWS[window.kind].content.preload(), [window.kind]);
    const { Content } = WINDOW_KIND_VIEWS[window.kind].content;
    const visitor = useIsVisitor();
    const chartsOnly = useServerModeStore((s) => s.visitorAccess === "charts");
    const loginOnly = visitor && chartsOnly && isRealtimeWindow(window.kind);
    return createPortal(
      window.kind === "chart" || active ? (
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
    && prev.parking === next.parking,
);
