import { ErrorState, Skeleton } from "../overlay/State";

export type HistoryGap = "receiving" | "failed";

interface Props {
  readonly gap: HistoryGap;
  readonly errorText: string | null;
  readonly onRetry: () => void;
}

export function HistoryGapState({ gap, errorText, onRetry }: Props) {
  return gap === "receiving" ? (
    <Skeleton label="체결 내역을 불러오는 중" rows={8} />
  ) : (
    <ErrorState message={errorText ?? ""} retry={onRetry} />
  );
}
