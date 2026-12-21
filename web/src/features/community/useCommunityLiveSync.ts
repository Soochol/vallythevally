import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { ChatListResponse } from "../../api/community";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { syncInboxToCommPanel, useCommPanelStore } from "../../stores/commPanel";

export function useCommunityLiveSync() {
  const queryClient = useQueryClient();
  const publicMode = usePublicMode();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const isOperator = useIsOperator();

  useEffect(() => {
    if (!publicMode || !signedIn) {
      const store = useCommPanelStore.getState();
      if (store.importantBanner !== null) store.setImportantBanner(null);
      if (store.unreadNews !== 0) store.setUnreadNews(0);
      if (store.mutedAccountIds.size !== 0) store.setMutedAccountIds([]);
      if (store.onlineCount !== null) store.setOnlineCount(null);
      return;
    }

    let cancelled = false;
    let stopLive: (() => void) | null = null;
    let unsubscribe: (() => void) | null = null;
    const controller = new AbortController();

    void Promise.all([
      import("../../api/community"),
      import("./liveClient"),
      import("./chatCache"),
    ])
      .then(([{ fetchInbox, fetchMutedAccounts }, { liveClient }, { patchChatVote, removeChatMessage, upsertChatMessage }]) => {
        if (cancelled) return;
        const syncInbox = () =>
          queryClient
            .fetchQuery({
              queryKey: ["community", "inbox"],
              queryFn: ({ signal }) => fetchInbox(signal),
              staleTime: 0,
            })
            .then((data) => {
              if (cancelled) return;
              syncInboxToCommPanel(data);
            })
            .catch(() => {});

        unsubscribe = liveClient.subscribe((event) => {
          switch (event.type) {
            case "broadcast":
            case "broadcast_retracted":
            case "broadcast_dismissed":
            case "inbox":
              void queryClient.invalidateQueries({ queryKey: ["community", "inbox"] });
              if (event.type === "inbox") {
                void queryClient.invalidateQueries({ queryKey: ["requests"] });
              }
              if (event.type === "broadcast_retracted") {
                void syncInbox();
              }
              break;
            case "chat": {
              const muted = useCommPanelStore.getState().mutedAccountIds;
              if (event.message.accountId !== null && muted.has(event.message.accountId)) {
                break;
              }
              queryClient.setQueryData<ChatListResponse>(["community", "chat"], (prev) =>
                upsertChatMessage(prev, event.message),
              );
              break;
            }
            case "chat_deleted":
              queryClient.setQueryData<ChatListResponse>(["community", "chat"], (prev) =>
                removeChatMessage(prev, event.id),
              );
              break;
            case "chat_voted":
              queryClient.setQueryData<ChatListResponse>(["community", "chat"], (prev) =>
                patchChatVote(prev, event.id, event.voteCount),
              );
              break;
            case "symbol_note":
              void queryClient.invalidateQueries({ queryKey: ["community", "symbol-notes"] });
              break;
            default:
              break;
          }
        });

        stopLive = () => liveClient.stop();
        liveClient.start();
        void fetchInbox(controller.signal)
          .then((data) => {
            if (cancelled) return;
            queryClient.setQueryData(["community", "inbox"], data);
            syncInboxToCommPanel(data);
          })
          .catch(() => {});
        if (!isOperator) {
          void fetchMutedAccounts(controller.signal)
            .then((data) => {
              if (cancelled) return;
              queryClient.setQueryData(["community", "mutes"], data);
              useCommPanelStore
                .getState()
                .setMutedAccountIds(data.mutes.map((item) => item.accountId));
            })
            .catch(() => {});
        } else {
          useCommPanelStore.getState().setMutedAccountIds([]);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      controller.abort();
      unsubscribe?.();
      stopLive?.();
    };
  }, [isOperator, publicMode, queryClient, signedIn]);
}
