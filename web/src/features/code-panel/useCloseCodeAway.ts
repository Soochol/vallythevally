import { useEffect, useRef } from "react";
import { useCodePanel } from "../../stores/codePanel";
import { useLayoutMenuPresentation } from "../layouts/presentation";
import type { PageId } from "../page-rail/pages";
import { pageOf } from "./pageOf";

export function useCloseCodeAway(page: PageId): void {
  const target = useCodePanel((s) => s.target);
  const overviewOpen = useLayoutMenuPresentation((s) => s.surface.kind === "menu");
  const wasOverviewOpen = useRef(overviewOpen);
  useEffect(() => {
    const overviewJustOpened = overviewOpen && !wasOverviewOpen.current;
    wasOverviewOpen.current = overviewOpen;
    if (target !== null && (pageOf(target) !== page || overviewJustOpened)) useCodePanel.getState().close();
  }, [target, page, overviewOpen]);
}
