import { useQuery } from "@tanstack/react-query";
import { fetchOpsReports } from "../../api/community";
import { useDocumentHidden } from "../../lib/documentHidden";

export const OPS_REPORTS_KEY = ["ops", "community-reports"] as const;

const OPS_REPORTS_REFRESH_MS = 30_000;

export function useOpsReports() {
  const hidden = useDocumentHidden();
  return useQuery({
    queryKey: OPS_REPORTS_KEY,
    queryFn: ({ signal }) => fetchOpsReports(signal),
    staleTime: 10_000,
    refetchInterval: hidden ? false : OPS_REPORTS_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}
