import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { fetchOpsChat, fetchOpsReports, fetchOpsSanctions } from "../../api/community";
import { useDocumentHidden } from "../../lib/documentHidden";

export const OPS_REPORTS_KEY = ["ops", "community-reports"] as const;

export const OPS_CHAT_KEY = ["ops", "community-chat"] as const;
export const OPS_SANCTIONS_KEY = ["ops", "community-sanctions"] as const;

const OPS_CHAT_REFRESH_MS = 15_000;
const OPS_REPORTS_REFRESH_MS = 30_000;
const OPS_SANCTIONS_REFRESH_MS = 30_000;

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

export function useOpsChat(text: string) {
  const hidden = useDocumentHidden();
  return useInfiniteQuery({
    queryKey: [...OPS_CHAT_KEY, "list", text],
    queryFn: ({ pageParam, signal }) => fetchOpsChat(text, pageParam, signal),
    initialPageParam: null as number | null,
    getNextPageParam: (page) => (page.hasMore ? page.messages.at(-1)?.id : undefined),
    refetchInterval: hidden ? false : OPS_CHAT_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}

export function useOpsSanctions() {
  const hidden = useDocumentHidden();
  return useQuery({
    queryKey: OPS_SANCTIONS_KEY,
    queryFn: ({ signal }) => fetchOpsSanctions(signal),
    staleTime: 10_000,
    refetchInterval: hidden ? false : OPS_SANCTIONS_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}
