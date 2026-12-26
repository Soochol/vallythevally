import { type QueryClient, useQuery } from "@tanstack/react-query";
import type { ChatCalls } from "../../api/community";
import { usePublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";

export const CHAT_CALLS_KEY = ["community", "chat-calls"] as const;

const NO_CALLS: readonly number[] = [];

export function useUnseenCallIds(): readonly number[] {
  const publicMode = usePublicMode();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const enabled = publicMode && signedIn;
  const { data } = useQuery({
    queryKey: CHAT_CALLS_KEY,
    queryFn: ({ signal }) => import("../../api/community").then((api) => api.fetchChatCalls(signal)),
    enabled,
    staleTime: 30_000,
  });
  return enabled ? (data?.unseenIds ?? NO_CALLS) : NO_CALLS;
}

function writeCalls(queryClient: QueryClient, edit: (ids: readonly number[]) => readonly number[]): void {
  queryClient.setQueryData<ChatCalls>(CHAT_CALLS_KEY, (prev) => prev && { unseenIds: edit(prev.unseenIds) });
}

function applyLiveCalls(queryClient: QueryClient, edit: (ids: readonly number[]) => readonly number[]): void {
  const state = queryClient.getQueryState(CHAT_CALLS_KEY);
  if (state === undefined) return;
  writeCalls(queryClient, edit);
  const reread = () => queryClient.invalidateQueries({ queryKey: CHAT_CALLS_KEY });
  if (state.data === undefined) void queryClient.cancelQueries({ queryKey: CHAT_CALLS_KEY }).then(reread);
  else if (state.fetchStatus === "fetching") void reread();
}

export function addUnseenCall(queryClient: QueryClient, id: number): void {
  applyLiveCalls(queryClient, (ids) => (ids.includes(id) ? ids : [...ids, id].sort((a, b) => a - b)));
}

export function dropUnseenCalls(queryClient: QueryClient, gone: readonly number[]): void {
  applyLiveCalls(queryClient, (ids) => ids.filter((id) => !gone.includes(id)));
}

export function markCallsSeen(queryClient: QueryClient, seen: readonly number[]): void {
  writeCalls(queryClient, (ids) => ids.filter((id) => !seen.includes(id)));
  void import("../../api/community")
    .then((api) => api.postChatCallsSeen(seen))
    .then(
      () => queryClient.invalidateQueries({ queryKey: CHAT_CALLS_KEY }),
      () => undefined,
    );
}
