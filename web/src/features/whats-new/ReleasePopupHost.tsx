import { lazy, Suspense, useEffect, useState } from "react";
import { useLocation } from "react-router";
import type { ReleaseNote } from "../../api/releaseNotes";
import { serverNow, useServerClock } from "../../api/serverClock";
import { isWeekendKst } from "../../lib/marketSession";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { serverMarketClosedNow } from "../../stores/marketClosed";
import { useUiStore } from "../../stores/ui";
import { pathOfPage } from "../page-rail/pages";
import { isScreenBusy } from "../shell/screenBusy";
import { loadScreenPart, ScreenPartBoundary } from "../shell/screenPart";
import { mayPopUp, popupRelease } from "./releaseModel";
import { useNewBuildWatch } from "./useNewBuildWatch";
import { useReleaseNotes } from "./useReleaseNotes";

const TRY_MS = 2_000;

const ReleasePopup = lazy(async () => ({ default: (await loadScreenPart(() => import("./ReleasePopup"))).ReleasePopup }));

function isRightTime(): boolean {
  const now = serverNow(useServerClock.getState().serverTimeOrigin) / 1000;
  return mayPopUp(now, serverMarketClosedNow() ?? isWeekendKst(now)) && !isScreenBusy();
}

export function ReleasePopupHost() {
  useNewBuildWatch();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const on = useUiStore((s) => s.prefs.releaseNews);
  const { data } = useReleaseNotes();
  const waiting = desktop && on && data !== undefined ? popupRelease(data) : null;
  const onWorkspace = useLocation().pathname === pathOfPage("workspace");
  const [shown, setShown] = useState<ReleaseNote | null>(null);
  useEffect(() => {
    if (waiting === null || shown !== null || !onWorkspace) return;
    const timer = window.setInterval(() => {
      if (isRightTime()) setShown(waiting);
    }, TRY_MS);
    return () => window.clearInterval(timer);
  }, [waiting, shown, onWorkspace]);
  if (shown === null || !desktop) return null;
  return (
    <ScreenPartBoundary fallback={null}>
      <Suspense fallback={null}>
        <ReleasePopup release={shown} onDone={() => setShown(null)} />
      </Suspense>
    </ScreenPartBoundary>
  );
}
