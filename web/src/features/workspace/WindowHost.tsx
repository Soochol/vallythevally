import { memo, type RefObject, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { WindowState } from "../../stores/layout";
import { PublicUnavailable, useIsPublicUnavailable } from "../../public-mode/PublicUnavailable";
import { WINDOW_CONTENT } from "./contents";
import { useWindowVisible, WindowVisibleProvider } from "./windowVisibility";

type WindowHostProps = { window: WindowState; panel: string | null; parking: RefObject<HTMLDivElement | null> };

export const WindowHost = memo(
  function WindowHost({ window, panel, parking }: WindowHostProps) {
    const [host] = useState(() => {
      const element = document.createElement("div");
      element.className = "dock-window-host";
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
    const unavailable = useIsPublicUnavailable(window.kind);
    const { Content } = unavailable ? { Content: PublicUnavailable } : WINDOW_CONTENT[window.kind];
    return createPortal(
      window.kind === "chart" || active ? (
        <WindowVisibleProvider value={visible}>
          <Content id={window.id} />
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
