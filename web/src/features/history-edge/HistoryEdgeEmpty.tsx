import { EmptyState } from "../overlay/State";
import type { HistoryEdge } from "../../lib/historyEdge";

export interface HistoryEdgeEmptyProps {
  readonly edge: HistoryEdge;
}

export function HistoryEdgeEmpty({ edge }: HistoryEdgeEmptyProps) {
  return (
    <EmptyState kind="none" title={edge.title}>
      {edge.detail}
    </EmptyState>
  );
}
