import { useEffect, useMemo } from "react";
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
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Badge } from "../ui/Badge";
import type { SheetPaneLayout } from "./sheetLayout";
import { SheetSplitPanes } from "./SheetSplitPanes";

type NewsTimelineEntry =
  | { readonly entryKind: "broadcast"; readonly id: string; readonly createdAtMs: number; readonly read: boolean; readonly item: BroadcastItem }
  | { readonly entryKind: "notification"; readonly id: string; readonly createdAtMs: number; readonly read: boolean; readonly item: InboxNotificationItem };

export interface NewsTabProps {
  readonly layout: SheetPaneLayout;
  readonly selectedId: string | null;
  readonly onSelectId: (id: string) => void;
  readonly onOpenBoardPost: (postId: string) => void;
  readonly onOpenRequest: (requestId: string) => void;
  readonly onUnreadChange: (hasUnread: boolean) => void;
}

export function NewsTab({
  layout,
  selectedId,
  onSelectId,
  onOpenBoardPost,
  onOpenRequest,
  onUnreadChange,
}: NewsTabProps) {
  const queryClient = useQueryClient();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");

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

  const selectedEntry =
    (selectedId !== null ? timeline.find((entry) => entry.id === selectedId) : undefined) ??
    (layout === "split" ? (timeline[0] ?? null) : null);
  const effectiveSelectedId = selectedEntry?.id ?? null;

  const handleEntryClick = async (entry: NewsTimelineEntry) => {
    onSelectId(entry.id);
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
  };

  const linkedRequestId =
    selectedEntry !== null &&
    selectedEntry.entryKind === "notification" &&
    selectedEntry.item.kind === "request_reply" &&
    selectedEntry.item.refId
      ? selectedEntry.item.refId
      : null;

  const linkedPostId =
    linkedRequestId !== null || selectedEntry === null
      ? null
      : selectedEntry.entryKind === "notification"
        ? selectedEntry.item.refId
        : (selectedEntry.item.noticePostId ?? null);

  if (!signedIn) {
    return (
      <SheetSplitPanes
        layout={layout}
        list={<EmptyState title="로그인 후 소식을 확인할 수 있습니다" />}
        detail={<EmptyState title="선택된 소식이 없습니다" />}
      />
    );
  }

  const listPane = (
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
          const isSelected = effectiveSelectedId === entry.id;
          return (
            <button
              key={entry.id}
              type="button"
              className="comm-news-item"
              data-news-id={entry.id}
              data-unread={entry.read ? undefined : "true"}
              data-selected={isSelected ? "true" : undefined}
              aria-current={isSelected ? "true" : undefined}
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
  );

  const detailPane = inboxQuery.isPending ? (
    <div className="comm-news-detail">
      <Skeleton label="소식을 불러오는 중" shape="card" rows={2} />
    </div>
  ) : selectedEntry === null ? (
    <EmptyState title="선택된 소식이 없습니다" />
  ) : (
    <article className="comm-news-detail" data-news-detail-id={selectedEntry.id}>
      <div className="comm-news-detail-meta">
        {selectedEntry.entryKind === "broadcast" ? (
          <Badge tone={selectedEntry.item.severity === "important" ? "warning" : "neutral"}>
            {selectedEntry.item.severity === "important" ? "중요 공지" : "전체 메시지"}
          </Badge>
        ) : (
          <Badge tone="neutral">알림</Badge>
        )}
        <time className="comm-time num">{formatFullDateTime(selectedEntry.createdAtMs)}</time>
      </div>
      <h4 className="comm-news-detail-title">{selectedEntry.item.title}</h4>
      {selectedEntry.item.body && (
        <p className="comm-news-detail-body">{selectedEntry.item.body}</p>
      )}
      {linkedRequestId !== null ? (
        <div className="comm-news-detail-actions">
          <button type="button" className="btn btn-sm" onClick={() => onOpenRequest(linkedRequestId)}>
            요청 보기
          </button>
        </div>
      ) : linkedPostId ? (
        <div className="comm-news-detail-actions">
          <button type="button" className="btn btn-sm" onClick={() => onOpenBoardPost(linkedPostId)}>
            관련 글 보기
          </button>
        </div>
      ) : null}
    </article>
  );

  return <SheetSplitPanes layout={layout} list={listPane} detail={detailPane} />;
}
