import { type CSSProperties, useEffect } from "react";
import type { Rect } from "../../layout/placement";
import { useWindowName, type WindowState } from "../../stores/layout";
import { LinkDot } from "./LinkDot";
import { closePeek, reachPeek, TUCK_PEEK_PANEL_ID } from "./tuckPeek";
import { WindowBodyBadges, WindowHeadLeadTools, WindowHeadTools, WindowNameBadges } from "./windowHead";
import { WindowHeadSlotHost } from "./windowHeadSlot";
import { WindowHeadTitle } from "./WindowHeadTitle";
import { WINDOW_KIND_VIEWS } from "./windowKindViews";

export function TuckedPeek({ window, rect }: { window: WindowState; rect: Rect }) {
  const name = useWindowName(window);
  useEffect(() => {
    const reach = (event: Event) => reachPeek(event.target);
    const leave = () => reachPeek(null);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closePeek();
    };
    document.addEventListener("pointerover", reach, true);
    document.addEventListener("focusin", reach, true);
    document.documentElement.addEventListener("pointerleave", leave);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerover", reach, true);
      document.removeEventListener("focusin", reach, true);
      document.documentElement.removeEventListener("pointerleave", leave);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  return (
    <section data-tucked-peek={window.id} data-kind={window.kind} aria-label={`${name} 창`} className="window-frame tucked-peek" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h } as CSSProperties}>
      <div className="window-surface">
        <div className="window-head" data-chart-control="">
          <LinkDot window={window} selected />
          <WindowHeadTitle window={window} />
          <WindowNameBadges window={window} host="window" />
          <WindowBodyBadges window={window} host="window" />
          <WindowHeadSlotHost windowId={window.id} slot="info" />
          <WindowHeadLeadTools window={window} host="window" />
          <span className="window-actions" data-icon-tooltips=""><WindowHeadSlotHost windowId={window.id} slot="inline" /><WindowHeadTools window={window} host="window" /></span>
        </div>
        <div id={TUCK_PEEK_PANEL_ID} className={`window-panel overflow-${WINDOW_KIND_VIEWS[window.kind].content.overflow}`} />
      </div>
    </section>
  );
}
