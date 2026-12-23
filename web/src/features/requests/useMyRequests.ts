import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchInbox } from "../../api/community";
import { ApiRequestError } from "../../api/http";
import {
  createRequestMessage,
  deleteMyRequest,
  fetchMyRequestDetail,
  fetchMyRequests,
  markRequestRead,
  type MyRequestListResponse,
  type RequestDetailItem,
} from "../../api/requests";
import { syncInboxToCommPanel } from "../../stores/commPanel";

export interface MyRequestsOptions {
  readonly selectedId: string | null;
  readonly onCreated: (requestId: string) => void;
  readonly onDeleted: () => void;
}

export function useMyRequests({ selectedId, onCreated, onDeleted }: MyRequestsOptions) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const readingIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setActionError(null);
  }, [selectedId]);

  const listQuery = useQuery({
    queryKey: ["requests", "list"] as const,
    queryFn: ({ signal }) => fetchMyRequests(signal),
    staleTime: 15_000,
  });

  const detailQuery = useQuery({
    queryKey: ["requests", "detail", selectedId] as const,
    queryFn: ({ signal }) => fetchMyRequestDetail(selectedId!, signal),
    enabled: selectedId !== null,
    staleTime: 15_000,
  });

  const items = listQuery.data?.items ?? [];
  const unreadCount = listQuery.data?.unreadCount ?? 0;
  const selectedSummary = selectedId !== null ? items.find((item) => item.id === selectedId) ?? null : null;
  const shouldMarkRead =
    selectedId !== null &&
    (detailQuery.data?.hasUnreadReply === true || selectedSummary?.hasUnreadReply === true);

  const refreshInbox = () =>
    queryClient
      .fetchQuery({
        queryKey: ["community", "inbox"],
        queryFn: ({ signal }) => fetchInbox(signal),
        staleTime: 0,
      })
      .then((data) => syncInboxToCommPanel(data))
      .catch(() => {});

  useEffect(() => {
    if (!shouldMarkRead || selectedId === null) return;
    if (readingIdsRef.current.has(selectedId)) return;
    readingIdsRef.current.add(selectedId);
    const targetId = selectedId;
    void markRequestRead(targetId)
      .then(() => {
        queryClient.setQueryData<RequestDetailItem>(["requests", "detail", targetId], (prev) =>
          prev ? { ...prev, hasUnreadReply: false } : prev,
        );
        queryClient.setQueryData<MyRequestListResponse>(["requests", "list"], (prev) => {
          if (!prev) return prev;
          const items = prev.items.map((item) =>
            item.id === targetId ? { ...item, hasUnreadReply: false } : item,
          );
          return { items, unreadCount: items.filter((item) => item.hasUnreadReply).length };
        });
        void queryClient.invalidateQueries({ queryKey: ["requests"] });
        void refreshInbox();
      })
      .catch(() => {})
      .finally(() => {
        readingIdsRef.current.delete(targetId);
      });
  }, [queryClient, selectedId, shouldMarkRead]);

  const handleCreated = (created: RequestDetailItem) => {
    queryClient.setQueryData(["requests", "detail", created.id], created);
    void queryClient.invalidateQueries({ queryKey: ["requests", "list"] });
    onCreated(created.id);
  };

  const sendReply = async (body: string): Promise<boolean> => {
    if (selectedId === null) return false;
    setBusy(true);
    setActionError(null);
    try {
      const updated = await createRequestMessage(selectedId, body);
      queryClient.setQueryData(["requests", "detail", selectedId], updated);
      void queryClient.invalidateQueries({ queryKey: ["requests", "list"] });
      return true;
    } catch (error) {
      setActionError(error instanceof ApiRequestError ? error.message : "답글을 보내지 못했습니다");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const removeSelected = async () => {
    if (selectedId === null) return;
    setBusy(true);
    setActionError(null);
    try {
      await deleteMyRequest(selectedId);
      queryClient.removeQueries({ queryKey: ["requests", "detail", selectedId] });
      void queryClient.invalidateQueries({ queryKey: ["requests", "list"] });
      void refreshInbox();
      onDeleted();
    } catch (error) {
      setActionError(error instanceof ApiRequestError ? error.message : "요청을 삭제하지 못했습니다");
    } finally {
      setBusy(false);
    }
  };

  return {
    listQuery,
    detailQuery,
    items,
    unreadCount,
    busy,
    actionError,
    handleCreated,
    sendReply,
    removeSelected,
  };
}

export type MyRequests = ReturnType<typeof useMyRequests>;
