import { useEffect, useRef } from "react";

export interface PendingDaysBackfillOptions {
  readonly scopeKey: string;
  readonly enabled: boolean;
  readonly pendingDays: number;
  readonly isFetching: boolean;
  readonly isError: boolean;
  readonly refetch: () => Promise<unknown>;
}

export function usePendingDaysBackfill({
  scopeKey,
  enabled,
  pendingDays,
  isFetching,
  isError,
  refetch,
}: PendingDaysBackfillOptions): void {
  const stateRef = useRef<{ key: string; pending: number | null }>({ key: "", pending: null });

  useEffect(() => {
    if (stateRef.current.key !== scopeKey) {
      stateRef.current = { key: scopeKey, pending: null };
    }
    if (!enabled || isError || pendingDays <= 0) {
      stateRef.current = { key: scopeKey, pending: null };
      return;
    }
    if (isFetching) return;
    if (stateRef.current.pending !== null && pendingDays >= stateRef.current.pending) return;
    stateRef.current = { key: scopeKey, pending: pendingDays };
    void refetch();
  }, [scopeKey, enabled, pendingDays, isFetching, isError, refetch]);
}
