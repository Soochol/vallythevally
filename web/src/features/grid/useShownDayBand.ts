import { type RefObject, useEffect } from "react";
import type { ChartController } from "../../chart/ChartController";
import { jumpTargets } from "../../chart/barJump";
import { shownDayBandExtension } from "../../chart/shownDayBand";
import type { WindowId } from "../../layout/kinds";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { chartWindows, useLayoutStore } from "../../stores/layout";

export function useShownDayBand(ctl: RefObject<ChartController | null>, cellId: WindowId, daily: boolean): void {
  const layout = useLayoutStore((s) => s.layout);
  const day = useJumpBadgeStore((s) => {
    if (!daily) return null;
    const badge = jumpTargets(chartWindows(layout), cellId, "D").map((id) => s.byCell[id]).find((state) => state !== undefined);
    return badge === undefined ? null : badge.viewingDate ?? badge.date;
  });
  useEffect(() => {
    if (day === null) return;
    return ctl.current?.attach(shownDayBandExtension(day));
  }, [ctl, day]);
}
