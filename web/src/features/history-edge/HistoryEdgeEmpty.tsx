import { EmptyState } from "../overlay/State";
import { formatDayShortLabel, type HistoryEdge } from "./historyEdge";

export interface HistoryEdgeEmptyProps {
  readonly edge: HistoryEdge;
  readonly onJumpToDay?: (day: string) => void;
  readonly referenceDate?: string | null;
}

export function HistoryEdgeEmpty({ edge, onJumpToDay, referenceDate }: HistoryEdgeEmptyProps) {
  const jumpTarget = edge.kind === "missing_day" ? edge.nearestDay : null;
  const canJump = jumpTarget !== null && onJumpToDay !== undefined;
  return (
    <EmptyState
      kind="none"
      title={edge.title}
      action={canJump ? `${formatDayShortLabel(jumpTarget, referenceDate)}로 이동` : undefined}
      onAction={canJump ? () => onJumpToDay(jumpTarget) : undefined}
    >
      {edge.detail}
    </EmptyState>
  );
}
