import { formatCommunityTime } from "../../api/community";
import type { RequestSummaryItem } from "../../api/requests";
import { opsRequestStatusBadge, requestKindLabel, userRequestStatusBadge } from "./requestView";

export interface RequestListRowProps {
  readonly item: RequestSummaryItem;
  readonly selected: boolean;
  readonly forOps: boolean;
  readonly onSelect: (item: RequestSummaryItem) => void;
}

export function RequestListRow({ item, selected, forOps, onSelect }: RequestListRowProps) {
  const status = forOps ? opsRequestStatusBadge(item.status) : userRequestStatusBadge(item.status);
  const metaParts = [requestKindLabel(item.kind)];
  if (forOps) metaParts.push(item.authorName);
  metaParts.push(formatCommunityTime(item.lastMessageAtMs));

  return (
    <button
      type="button"
      className="rq-row"
      data-request-id={item.id}
      data-selected={selected ? "true" : undefined}
      data-unread={!forOps && item.hasUnreadReply ? "true" : undefined}
      aria-current={selected ? "true" : undefined}
      onClick={() => onSelect(item)}
    >
      <span className="rq-row-title">{item.firstLine}</span>
      <span className="rq-row-meta num">
        <span>{metaParts.join(" · ")}</span>
        <span className="rq-status" data-tone={status.tone}>
          {status.label}
        </span>
      </span>
    </button>
  );
}
