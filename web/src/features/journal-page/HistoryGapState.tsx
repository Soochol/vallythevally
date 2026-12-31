import { EmptyState, ErrorState, Skeleton } from "../overlay/State";

export type HistoryGap = "receiving" | "failed" | "unavailable";

interface Props {
  readonly gap: HistoryGap;
  readonly errorText: string | null;
  readonly onRetry: () => void;
}

export function HistoryGapState({ gap, errorText, onRetry }: Props) {
  if (gap === "unavailable") return <EmptyState title="이 기간의 체결은 받을 수 없습니다" />;
  return gap === "receiving" ? (
    <Skeleton label="체결 내역을 불러오는 중" rows={8} />
  ) : (
    <ErrorState message={errorText ?? ""} retry={onRetry} />
  );
}
