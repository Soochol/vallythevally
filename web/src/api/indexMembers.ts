import { useQuery } from "@tanstack/react-query";
import type { IndexMembers } from "./generated/IndexMembers";
import { getJson } from "./http";

const HALF_DAY_MS = 12 * 3_600_000;

export function useIndexMembers() {
  return useQuery({
    queryKey: ["index-members"],
    queryFn: ({ signal }) => getJson<IndexMembers>("/api/index-members", signal),
    staleTime: HALF_DAY_MS,
    gcTime: Infinity,
    retry: false,
  });
}
