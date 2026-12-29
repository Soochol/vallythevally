import { queryOptions } from "@tanstack/react-query";
import type { LeadingSectors } from "../api/generated/LeadingSectors";
import type { Venue } from "../api/generated/Venue";
import { getJson } from "../api/http";
import { heatmapBoardRefreshMs } from "./heatmapBoard";
import { refetchWhileMarketOpen } from "./marketOverview";

export const leadingSectorsQuery = (venue: Venue, publicMode: boolean) =>
  queryOptions({
    queryKey: ["leading-sectors", venue],
    queryFn: ({ signal }) => getJson<LeadingSectors>(`/api/heatmap/leading-sectors?venue=${venue}`, signal),
    refetchInterval: refetchWhileMarketOpen(heatmapBoardRefreshMs(publicMode)),
  });
