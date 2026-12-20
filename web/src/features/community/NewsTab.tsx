import { useEffect, useMemo } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type BroadcastItem,
  fetchInbox,
  formatCommunityTime,
  type InboxNotificationItem,
  markInboxRead,
} from "../../api/community";
import { useAccountStore } from "../../stores/account";
import { useCommPanelStore } from "../../stores/commPanel";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Badge } from "../ui/Badge";
import { liveClient } from "./liveClient";

type NewsTimelineEntry =
  | { readonly entryKind: "broadcast"; readonly id: string; readonly createdAtMs: number; readonly read: boolean; readonly item: BroadcastItem }
  | { readonly entryKind: "notification"; readonly id: string; readonly createdAtMs: number; readonly read: boolean; readonly item: InboxNotificationItem };

export function NewsTab() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const setUnreadNews = useCommPanelStore((s) => s.setUnreadNews);
  const setImportantBanner = useCommPanelStore((s) => s.setImportantBanner);

  const inboxQuery = useQuery({
    queryKey: ["community", "inbox"],
    queryFn: ({ signal }) => fetchInbox(signal),
    enabled: signedIn,
    staleTime: 15_000,
  });

  useEffect(() => {
    const data = inboxQuery.data;
    if (!data) return;
    setUnreadNews(data.unreadCount);
    if (data.importantBanner === null) {
      const current = useCommPanelStore.getState().importantBanner;
      if (current && !data.broadcasts.some((b) => b.id === current.id && b.retractedAtMs == null)) {
        setImportantBanner(null);
      }
    }
  }, [inboxQuery.data, setImportantBanner, setUnreadNews]);

  useEffect(() => {
    return liveClient.subscribe((event) => {
      if (
        event.type === "broadcast" ||
        event.type === "broadcast_retracted" ||
        event.type === "broadcast_dismissed" ||
        event.type === "inbox"
      ) {
        void queryClient.invalidateQueries({ queryKey: ["community", "inbox"] });
      }
    });
  }, [queryClient]);

  const timeline = useMemo<readonly NewsTimelineEntry[]>(() => {
    const data = inboxQuery.data;
    if (!data) return [];
    const broadcasts: NewsTimelineEntry[] = data.broadcasts
      .filter((b) => b.retractedAtMs == null)
      .map((item) => ({
        entryKind: "broadcast",
        id: `b:${item.id}`,
        createdAtMs: item.createdAtMs,
        read: item.read === true,
        item,
      }));
    const notifications: NewsTimelineEntry[] = data.notifications.map((item) => ({
      entryKind: "notification",
      id: `n:${item.id}`,
      createdAtMs: item.createdAtMs,
      read: item.readAtMs !== null,
      item,
    }));
    return [...broadcasts, ...notifications].sort((a, b) => b.createdAtMs - a.createdAtMs);
  }, [inboxQuery.data]);

  const handleMarkAllRead = async () => {
    try {
      await markInboxRead({ all: true });
      setUnreadNews(0);
      void queryClient.invalidateQueries({ queryKey: ["community", "inbox"] });
    } catch {
      return;
    }
  };

  const handleEntryClick = async (entry: NewsTimelineEntry) => {
    if (!entry.read) {
      try {
        if (entry.entryKind === "broadcast") {
          await markInboxRead({ broadcastIds: [entry.item.id] });
        } else {
          await markInboxRead({ ids: [entry.item.id] });
        }
        void queryClient.invalidateQueries({ queryKey: ["community", "inbox"] });
      } catch {
        return;
      }
    }
    if (entry.entryKind === "notification" && entry.item.refId) {
      navigate(`/board/${encodeURIComponent(entry.item.refId)}`);
    } else if (entry.entryKind === "broadcast" && entry.item.noticePostId) {
      navigate(`/board/${encodeURIComponent(entry.item.noticePostId)}`);
    }
  };

  if (!signedIn) {
    return (
      <div className="comm-tab-body">
        <EmptyState title="로그인 후 소식을 확인할 수 있습니다" />
      </div>
    );
  }

  return (
    <div className="comm-tab-body">
      <div className="comm-news-subbar">
        <span className="comm-news-summary">공지 · 메시지 · 내 글 소식</span>
        {(inboxQuery.data?.unreadCount ?? 0) > 0 && (
          <button type="button" className="btn-ghost btn-sm" onClick={() => void handleMarkAllRead()}>
            모두 읽음
          </button>
        )}
      </div>

      <div className="comm-news-list">
        {inboxQuery.isPending ? (
          <Skeleton label="소식을 불러오는 중" shape="card" rows={3} />
        ) : inboxQuery.isError ? (
          <ErrorState message="소식을 불러오지 못했습니다" retry={() => void inboxQuery.refetch()} />
        ) : timeline.length === 0 ? (
          <EmptyState title="새 소식이 없습니다" />
        ) : (
          timeline.map((entry) => {
            const isImportant = entry.entryKind === "broadcast" && entry.item.severity === "important";
            return (
              <button
                key={entry.id}
                type="button"
                className="comm-news-item"
                data-unread={entry.read ? undefined : "true"}
                onClick={() => void handleEntryClick(entry)}
              >
                <div className="comm-news-item-top">
                  {!entry.read && <span className="comm-unread-dot" aria-label="읽지 않음" />}
                  {entry.entryKind === "broadcast" ? (
                    <Badge tone={isImportant ? "warning" : "neutral"}>
                      {isImportant ? "중요 공지" : "전체 메시지"}
                    </Badge>
                  ) : (
                    <Badge tone="neutral">알림</Badge>
                  )}
                  <span className="comm-time num">{formatCommunityTime(entry.createdAtMs)}</span>
                </div>
                <strong className="comm-news-item-title">{entry.item.title}</strong>
                {entry.item.body && <p className="comm-news-item-body">{entry.item.body}</p>}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
