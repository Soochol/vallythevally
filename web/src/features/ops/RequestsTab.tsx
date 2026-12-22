import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiRequestError } from "../../api/http";
import {
  createOpsRequestReply,
  fetchOpsRequestDetail,
  fetchOpsRequests,
  type OpsRequestFilter,
  type OpsRequestStatusAction,
  updateOpsRequestStatus,
} from "../../api/requests";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { RequestListRow } from "../requests/RequestListRow";
import { RequestThread } from "../requests/RequestThread";
import "../requests/requests.css";
import { Segmented } from "../ui/Segmented";

export function RequestsTab() {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<OpsRequestFilter>("todo");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: ["ops", "requests", "list", filter] as const,
    queryFn: ({ signal }) => fetchOpsRequests(filter, signal),
    staleTime: 15_000,
  });

  const items = listQuery.data?.items ?? [];
  const waitingCount = listQuery.data?.waitingCount ?? 0;
  const totalCount = listQuery.data?.totalCount ?? 0;
  const activeId =
    selectedId !== null && items.some((item) => item.id === selectedId)
      ? selectedId
      : (items[0]?.id ?? null);

  const detailQuery = useQuery({
    queryKey: ["ops", "requests", "detail", activeId] as const,
    queryFn: ({ signal }) => fetchOpsRequestDetail(activeId!, signal),
    enabled: activeId !== null,
    staleTime: 15_000,
  });

  const handleReply = async (body: string): Promise<boolean> => {
    if (activeId === null) return false;
    setBusy(true);
    setActionError(null);
    try {
      const updated = await createOpsRequestReply(activeId, body);
      queryClient.setQueryData(["ops", "requests", "detail", activeId], updated);
      void queryClient.invalidateQueries({ queryKey: ["ops", "requests"] });
      return true;
    } catch (error) {
      setActionError(error instanceof ApiRequestError ? error.message : "답변을 보내지 못했습니다");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleStatusChange = async (action: OpsRequestStatusAction) => {
    if (activeId === null) return;
    setBusy(true);
    setActionError(null);
    try {
      const updated = await updateOpsRequestStatus(activeId, action);
      queryClient.setQueryData(["ops", "requests", "detail", activeId], updated);
      void queryClient.invalidateQueries({ queryKey: ["ops", "requests"] });
    } catch (error) {
      setActionError(error instanceof ApiRequestError ? error.message : "상태를 바꾸지 못했습니다");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={desktop ? "rq-split page-split" : "rq-split ops-rq-split"}>
      <div className="rq-list" aria-label="운영 요청사항 목록">
        <div className="rq-list-top">
          <Segmented
            label="보기"
            variant="plain"
            size="sm"
            value={filter}
            options={[
              { value: "todo", label: `답할 것 ${waitingCount}` },
              { value: "all", label: `전체 ${totalCount}` },
            ]}
            onChange={(next) => {
              setFilter(next);
              setSelectedId(null);
              setActionError(null);
            }}
          />
        </div>

        {listQuery.isPending ? (
          <Skeleton label="요청사항을 불러오는 중" shape="card" rows={3} />
        ) : listQuery.isError ? (
          <ErrorState message="요청사항을 불러오지 못했습니다" retry={() => void listQuery.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState
            kind="none"
            title={filter === "todo" ? "답할 요청이 없습니다" : "요청이 없습니다"}
          />
        ) : (
          items.map((item) => (
            <RequestListRow
              key={item.id}
              item={item}
              selected={activeId === item.id}
              forOps
              onSelect={(picked) => {
                setSelectedId(picked.id);
                setActionError(null);
              }}
            />
          ))
        )}
      </div>

      <div className="rq-pane">
        {activeId === null ? (
          <EmptyState kind="none" title="고른 요청이 없습니다" />
        ) : detailQuery.isPending ? (
          <Skeleton label="요청 내용을 불러오는 중" shape="card" rows={3} />
        ) : detailQuery.isError || !detailQuery.data ? (
          <ErrorState
            message="요청 내용을 불러오지 못했습니다"
            retry={() => void detailQuery.refetch()}
          />
        ) : (
          <RequestThread
            detail={detailQuery.data}
            forOps
            withReply
            busy={busy}
            error={actionError}
            onSendReply={handleReply}
            onChangeStatus={handleStatusChange}
          />
        )}
      </div>
    </div>
  );
}
