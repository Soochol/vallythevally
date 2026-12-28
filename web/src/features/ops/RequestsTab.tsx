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
import { ErrorState, Skeleton } from "../overlay/State";
import { RequestListRow } from "../requests/RequestListRow";
import { RequestThread } from "../requests/RequestThread";
import "../requests/requests.css";
import { SlidingPlate } from "../overlay/PagePlate";
import { Segmented } from "../ui/Segmented";
import { SplitView } from "./SplitView";

export function RequestsTab() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<OpsRequestFilter>("todo");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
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
  const firstId = items[0]?.id;
  if (selectedId === null && firstId !== undefined) setSelectedId(firstId);

  const detailQuery = useQuery({
    queryKey: ["ops", "requests", "detail", selectedId] as const,
    queryFn: ({ signal }) => fetchOpsRequestDetail(selectedId!, signal),
    enabled: selectedId !== null,
    staleTime: 15_000,
  });

  const handleReply = async (body: string): Promise<boolean> => {
    if (selectedId === null) return false;
    setBusy(true);
    setActionError(null);
    try {
      const updated = await createOpsRequestReply(selectedId, body);
      queryClient.setQueryData(["ops", "requests", "detail", selectedId], updated);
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
    if (selectedId === null) return;
    setBusy(true);
    setActionError(null);
    try {
      const updated = await updateOpsRequestStatus(selectedId, action);
      queryClient.setQueryData(["ops", "requests", "detail", selectedId], updated);
      void queryClient.invalidateQueries({ queryKey: ["ops", "requests"] });
    } catch (error) {
      setActionError(error instanceof ApiRequestError ? error.message : "상태를 바꾸지 못했습니다");
    } finally {
      setBusy(false);
    }
  };

  const list = (
    <>
      <div className="ops-filter">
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
        <p className="ops-none">{filter === "todo" ? "답할 요청이 없습니다" : "요청이 없습니다"}</p>
      ) : (
        <ul className="ops-rows ops-requests" aria-label="운영 요청사항 목록">
          <SlidingPlate as="li" soft />
          {items.map((item) => (
            <li key={item.id}>
              <RequestListRow
                item={item}
                selected={selectedId === item.id}
                forOps
                onSelect={(picked) => {
                  setSelectedId(picked.id);
                  setOpened(true);
                  setActionError(null);
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );

  const detail =
    selectedId === null ? (
      <p className="ops-none">고른 요청이 없습니다</p>
    ) : detailQuery.isPending ? (
      <Skeleton label="요청 내용을 불러오는 중" shape="card" rows={3} />
    ) : detailQuery.isError || !detailQuery.data ? (
      <ErrorState message="요청 내용을 불러오지 못했습니다" retry={() => void detailQuery.refetch()} />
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
    );

  return <SplitView opened={opened} onBack={() => setOpened(false)} list={list} detail={detail} />;
}
