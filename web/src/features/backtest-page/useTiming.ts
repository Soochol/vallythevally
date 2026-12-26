import { useEffect, useMemo, useState } from "react";
import { fetchBacktestTiming } from "../../api/backtest";
import type { BacktestTiming } from "../../api/generated/BacktestTiming";
import { newId } from "./drawer";
import { failureText } from "./failureText";

export type TimingState =
  | { status: "loading"; data: BacktestTiming | null }
  | { status: "ready"; data: BacktestTiming }
  | { status: "error"; data: null; message: string };

export function useTiming(source: string | null, generation: number | null): TimingState | null {
  const [session] = useState(newId);
  const [fetched, setFetched] = useState<{ source: string; generation: number; state: TimingState } | null>(null);
  useEffect(() => {
    if (source === null || generation === null) return;
    const controller = new AbortController();
    fetchBacktestTiming({ source, params: [], session }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setFetched({ source, generation, state: { status: "ready", data } });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setFetched({ source, generation, state: { status: "error", data: null, message: failureText(error, "사고파는 때를 비교하지 못했습니다") } });
      });
    return () => controller.abort();
  }, [source, generation, session]);
  return useMemo(() => {
    if (source === null || generation === null) return null;
    if (fetched && fetched.source === source && fetched.generation === generation) return fetched.state;
    return { status: "loading", data: fetched?.state.data ?? null };
  }, [source, generation, fetched]);
}
