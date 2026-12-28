import type { ReactNode } from "react";
import type { WindowState } from "../../stores/layout";
import { LinkDot } from "./LinkDot";
import { BODY_TITLED, WindowHeadTitle } from "./WindowHeadTitle";
import { WindowHeadSlotHost } from "./windowHeadSlot";
import { WindowBodyBadges, WindowHeadLeadTools, WindowHeadTools, WindowNameBadges } from "./windowHead";
import type { WindowHeadHost } from "./windowKindViews";

export function WindowHeadLine({ window, host, tabStrip, children }: {
  readonly window: WindowState;
  readonly host: WindowHeadHost;
  readonly tabStrip: ReactNode;
  readonly children?: ReactNode;
}) {
  const tabInActions = BODY_TITLED.has(window.kind);
  return (
    <div className="tabbed-head-line">
      <LinkDot window={window} selected />
      <WindowHeadTitle window={window} namedByTab />
      {!tabInActions && tabStrip}
      <WindowNameBadges window={window} host={host} />
      <WindowBodyBadges window={window} host={host} />
      <WindowHeadSlotHost windowId={window.id} slot="info" />
      <WindowHeadLeadTools window={window} host={host} />
      <span className="window-actions" data-icon-tooltips="">
        {tabInActions && tabStrip}
        <WindowHeadSlotHost windowId={window.id} slot="inline" />
        <WindowHeadTools window={window} host={host} />
        {children}
      </span>
    </div>
  );
}
