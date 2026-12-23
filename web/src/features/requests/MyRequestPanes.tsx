import type { RequestSummaryItem } from "../../api/requests";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { RequestListRow } from "./RequestListRow";
import { RequestThread } from "./RequestThread";
import type { MyRequests } from "./useMyRequests";

export interface MyRequestListProps {
  readonly requests: MyRequests;
  readonly selectedId: string | null;
  readonly onSelect: (item: RequestSummaryItem) => void;
}

export function MyRequestList({ requests, selectedId, onSelect }: MyRequestListProps) {
  const { listQuery, items } = requests;
  if (listQuery.isPending) {
    return <Skeleton label="내 요청을 불러오는 중" shape="card" rows={3} />;
  }
  if (listQuery.isError) {
    return <ErrorState message="요청 목록을 불러오지 못했습니다" retry={() => void listQuery.refetch()} />;
  }
  if (items.length === 0) {
    return <EmptyState kind="none" title="보낸 요청이 없습니다" />;
  }
  return items.map((item) => (
    <RequestListRow
      key={item.id}
      item={item}
      selected={selectedId === item.id}
      forOps={false}
      onSelect={onSelect}
    />
  ));
}

export interface MyRequestThreadProps {
  readonly requests: MyRequests;
  readonly withReply: boolean;
}

export function MyRequestThread({ requests, withReply }: MyRequestThreadProps) {
  const { detailQuery, busy, actionError, sendReply, removeSelected } = requests;
  if (detailQuery.isPending) {
    return <Skeleton label="요청 내용을 불러오는 중" shape="card" rows={3} />;
  }
  if (detailQuery.isError) {
    return (
      <ErrorState message="요청 내용을 불러오지 못했습니다" retry={() => void detailQuery.refetch()} />
    );
  }
  return (
    <RequestThread
      detail={detailQuery.data}
      forOps={false}
      withReply={withReply}
      busy={busy}
      error={actionError}
      onSendReply={withReply ? sendReply : undefined}
      onDelete={removeSelected}
    />
  );
}
