import { AllFillsButton, type FillRequest } from "./AllFillsRequest";
import { useJournalStore } from "./journalStore";

export interface HistoryStatusProps {
  readonly fillRequest: FillRequest | null;
  readonly isSyncingHistory: boolean;
  readonly pendingDays: number;
  readonly historyError: string | null;
  readonly onRetryHistory: () => void;
}

export function HistoryStatus({ fillRequest, isSyncingHistory, pendingDays, historyError, onRetryHistory }: HistoryStatusProps) {
  const demoMode = useJournalStore((s) => s.demoMode);
  const setDemoMode = useJournalStore((s) => s.setDemoMode);
  return (
    <>
      {isSyncingHistory && (
        <span className="jrn-mute jrn-fs-xs" data-testid="journal-sync-status">
          {pendingDays > 0 ? `동기화 중 (${pendingDays}일)` : "불러오는 중…"}
        </span>
      )}
      {fillRequest !== null && <AllFillsButton request={fillRequest} />}
      {historyError !== null && (
        <button type="button" className="jrn-txt-btn" data-testid="journal-retry-history" onClick={onRetryHistory}>
          {`${historyError} · 다시 시도`}
        </button>
      )}
      {demoMode && (
        <button type="button" className="jrn-txt-btn" onClick={() => setDemoMode(false)}>예시 닫기</button>
      )}
    </>
  );
}
