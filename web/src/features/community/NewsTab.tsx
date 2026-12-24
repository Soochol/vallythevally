import { useEffect, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type BroadcastItem,
  fetchInbox,
  formatCommunityTime,
  formatFullDateTime,
  type InboxNotificationItem,
  markInboxRead,
} from "../../api/community";
import { useAccountStore } from "../../stores/account";
import { syncInboxToCommPanel } from "../../stores/commPanel";
import { ChatIcon, MailIcon, MegaphoneIcon, StarIcon } from "../../ui/icons";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";

type NewsTimelineEntry =
  | { readonly entryKind: "broadcast"; readonly id: string; readonly createdAtMs: number; readonly read: boolean; readonly item: BroadcastItem }
  | { readonly entryKind: "notification"; readonly id: string; readonly createdAtMs: number; readonly read: boolean; readonly item: InboxNotificationItem };

type NewsTarget =
  | { readonly kind: "post"; readonly id: string }
  | { readonly kind: "request"; readonly id: string };

const NEWS_ICONS = {
  broadcast: MegaphoneIcon,
  request_reply: MailIcon,
  editor_pick: StarIcon,
  comment: ChatIcon,
} as const;

interface NewsRow {
  readonly icon: keyof typeof NEWS_ICONS;
  readonly important: boolean;
  readonly lead: string;
  readonly detail: string;
  readonly target: NewsTarget | null;
  readonly noticePostId: string | null;
}

function newsRow(entry: NewsTimelineEntry): NewsRow {
  if (entry.entryKind === "broadcast") {
    return {
      icon: "broadcast",
      important: entry.item.severity === "important",
      lead: entry.item.title,
      detail: entry.item.body,
      target: null,
      noticePostId: entry.item.noticePostId ?? null,
    };
  }
  const { kind, title, body, refId } = entry.item;
  const isRequest = kind === "request_reply";
  return {
    icon: isRequest ? "request_reply" : kind === "editor_pick" ? "editor_pick" : "comment",
    important: false,
    lead: body || title,
    detail: body ? title : "",
    target: refId ? { kind: isRequest ? "request" : "post", id: refId } : null,
    noticePostId: null,
  };
}

export interface NewsTabProps {
  readonly expandedId: string | null;
  readonly onExpand: (id: string | null) => void;
  readonly onOpenBoardPost: (postId: string) => void;
  readonly onOpenRequest: (requestId: string) => void;
  readonly onUnreadChange: (hasUnread: boolean) => void;
}

export function NewsTab({
  expandedId,
  onExpand,
  onOpenBoardPost,
  onOpenRequest,
  onUnreadChange,
}: NewsTabProps) {
  const queryClient = useQueryClient();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const listRef = useRef<HTMLDivElement>(null);

  const inboxQuery = useQuery({
    queryKey: ["community", "inbox"],
    queryFn: ({ signal }) => fetchInbox(signal),
    enabled: signedIn,
    staleTime: 15_000,
  });

  useEffect(() => {
    const data = inboxQuery.data;
    if (!data) return;
    syncInboxToCommPanel(data);
    onUnreadChange(data.unreadCount > 0);
  }, [inboxQuery.data, onUnreadChange]);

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

  const hasEntries = timeline.length > 0;
  useEffect(() => {
    if (expandedId === null || !hasEntries) return;
    listRef.current
      ?.querySelector(`[data-news-id="${CSS.escape(expandedId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [expandedId, hasEntries]);

  const markRead = async (entry: NewsTimelineEntry) => {
    if (entry.read) return;
    try {
      await markInboxRead(
        entry.entryKind === "broadcast" ? { broadcastIds: [entry.item.id] } : { ids: [entry.item.id] },
      );
      void queryClient.invalidateQueries({ queryKey: ["community", "inbox"] });
    } catch {
      return;
    }
  };

  const handleEntryClick = (entry: NewsTimelineEntry, target: NewsTarget | null) => {
    void markRead(entry);
    if (target === null) {
      onExpand(expandedId === entry.id ? null : entry.id);
    } else if (target.kind === "request") {
      onOpenRequest(target.id);
    } else {
      onOpenBoardPost(target.id);
    }
  };

  if (!signedIn) return <EmptyState title="로그인 후 소식을 확인할 수 있습니다" />;

  return (
    <div ref={listRef} className="comm-news-list">
      {inboxQuery.isPending ? (
        <Skeleton label="소식을 불러오는 중" shape="row" rows={5} />
      ) : inboxQuery.isLoadingError ? (
        <ErrorState message="소식을 불러오지 못했습니다" retry={() => void inboxQuery.refetch()} />
      ) : !hasEntries ? (
        <EmptyState title="새 소식이 없습니다" />
      ) : (
        timeline.map((entry) => {
          const row = newsRow(entry);
          const RowIcon = NEWS_ICONS[row.icon];
          const expanded = row.target === null && expandedId === entry.id;
          const { noticePostId } = row;
          return (
            <div key={entry.id} className="comm-news-row" data-news-id={entry.id}>
              <button
                type="button"
                className="comm-news-item"
                data-unread={entry.read ? undefined : "true"}
                aria-expanded={row.target === null ? expanded : undefined}
                onClick={() => handleEntryClick(entry, row.target)}
              >
                <span className="comm-news-icon">
                  <RowIcon size={17} />
                </span>
                <span className="comm-news-text">
                  <span className="comm-news-lead">
                    {!entry.read && <span className="sr-only">읽지 않음 </span>}
                    {row.important && <span className="comm-news-important">중요 </span>}
                    {row.lead}
                  </span>
                  {row.detail && <span className="comm-news-detail">{row.detail}</span>}
                </span>
                <time
                  className="comm-news-time num"
                  dateTime={new Date(entry.createdAtMs).toISOString()}
                  title={formatFullDateTime(entry.createdAtMs)}
                >
                  {formatCommunityTime(entry.createdAtMs)}
                </time>
              </button>
              {expanded && noticePostId !== null && (
                <button
                  type="button"
                  className="btn-ghost btn-sm comm-news-link"
                  onClick={() => onOpenBoardPost(noticePostId)}
                >
                  공지 글 보기
                </button>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
