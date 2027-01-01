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
import { popupChart } from "./popupChart";
import { mayPopUp, popupRelease } from "./releaseModel";
import { useNewBuildWatch } from "./useNewBuildWatch";
import { useReleaseNotes } from "./useReleaseNotes";

const TRY_MS = 2_000;
const TRIES_FOR_CHART = 4;

interface Shown {
  readonly release: ReleaseNote;
  readonly chart: HTMLElement | null;
}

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
  const [shown, setShown] = useState<Shown | null>(null);
  useEffect(() => {
    if (waiting === null || shown !== null || !onWorkspace) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      if (!isRightTime()) return;
      tries += 1;
      const chart = popupChart();
      if (chart !== null || tries >= TRIES_FOR_CHART) setShown({ release: waiting, chart });
    }, TRY_MS);
    return () => window.clearInterval(timer);
  }, [waiting, shown, onWorkspace]);
  useEffect(() => {
    if (shown === null || shown.chart === null) return;
    const { chart } = shown;
    const timer = window.setInterval(() => {
      if (!chart.isConnected) setShown(null);
    }, TRY_MS);
    return () => window.clearInterval(timer);
  }, [shown]);
  if (shown === null || !desktop) return null;
  return (
    <ScreenPartBoundary fallback={null}>
      <Suspense fallback={null}>
        <ReleasePopup release={shown.release} chart={shown.chart} onDone={() => setShown(null)} />
      </Suspense>
    </ScreenPartBoundary>
  );
}
