import { useQuery } from "@tanstack/react-query";
import { fetchOpsReports } from "../../api/community";

export const OPS_REPORTS_KEY = ["ops", "community-reports"] as const;

export function useOpsReports() {
  return useQuery({ queryKey: OPS_REPORTS_KEY, queryFn: ({ signal }) => fetchOpsReports(signal), staleTime: 10_000 });
}
