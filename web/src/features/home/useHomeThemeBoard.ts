import { useQuery } from "@tanstack/react-query";
import type { HeatmapSource } from "../../api/generated/HeatmapSource";
import { usePublicMode } from "../../api/serverMode";
import { heatmapBoardQuery } from "../../session/heatmapBoard";
import { useAccountStore } from "../../stores/account";
import { useVenue } from "../../stores/ui";

export function useHomeThemeBoard(connected: boolean) {
  const venue = useVenue();
  const publicMode = usePublicMode();
  const accountStatus = useAccountStore((s) => s.status);
  const source: HeatmapSource | null =
    accountStatus?.state === "signed_out" ? "recommended" : publicMode && accountStatus === null ? null : "mine";
  return useQuery({
    ...heatmapBoardQuery(venue, "rate", publicMode, source ?? "mine"),
    ...(publicMode && { refetchInterval: false, refetchOnWindowFocus: false }),
    enabled: connected && source !== null,
  });
}

export type HomeThemeBoard = ReturnType<typeof useHomeThemeBoard>;
