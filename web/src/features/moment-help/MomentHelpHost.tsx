import { lazy, Suspense } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useUiStore } from "../../stores/ui";
import { loadScreenPart, ScreenPartBoundary } from "../shell/screenPart";

const MomentHelp = lazy(async () => ({ default: (await loadScreenPart(() => import("./MomentHelp"))).MomentHelp }));

export function MomentHelpHost() {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const on = useUiStore((s) => s.prefs.helpTips);
  if (!desktop || !on) return null;
  return (
    <ScreenPartBoundary fallback={null}>
      <Suspense fallback={null}>
        <MomentHelp />
      </Suspense>
    </ScreenPartBoundary>
  );
}
