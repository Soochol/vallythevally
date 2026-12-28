import type { BacktestCandidates } from "./generated/BacktestCandidates";
import type { BacktestFromScreen } from "./generated/BacktestFromScreen";
import type { BacktestRequest } from "./generated/BacktestRequest";
import type { BacktestResponse } from "./generated/BacktestResponse";
import type { BacktestTrace } from "./generated/BacktestTrace";
import type { BacktestTraceRequest } from "./generated/BacktestTraceRequest";
import type { BacktestTiming } from "./generated/BacktestTiming";
import type { BacktestVerdict } from "./generated/BacktestVerdict";
import type { BacktestVi } from "./generated/BacktestVi";
import type { Screen } from "./generated/Screen";
import type { SweepEvent } from "./generated/SweepEvent";
import type { SweepRequest } from "./generated/SweepRequest";
import { ApiRequestError, getJson, postStream, sendJson } from "./http";

export const runBacktest = (request: BacktestRequest, signal: AbortSignal): Promise<BacktestResponse> =>
  sendJson<BacktestResponse>("POST", "/api/backtest/run", JSON.stringify(request), { signal });

async function retryOnceWhenCancelled<T>(send: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try {
    return await send();
  } catch (error) {
    if (signal.aborted || !(error instanceof ApiRequestError) || error.code !== "conflict") throw error;
    return send();
  }
}

export const fetchBacktestTiming = (request: BacktestRequest, signal: AbortSignal): Promise<BacktestTiming> =>
  retryOnceWhenCancelled(() => sendJson<BacktestTiming>("POST", "/api/backtest/timing", JSON.stringify(request), { signal }), signal);

export const fetchBacktestVerdict = (request: BacktestRequest, signal: AbortSignal): Promise<BacktestVerdict> =>
  retryOnceWhenCancelled(() => sendJson<BacktestVerdict>("POST", "/api/backtest/verdict", JSON.stringify(request), { signal }), signal);

export const fetchBacktestCandidates = (request: BacktestRequest, signal: AbortSignal): Promise<BacktestCandidates> =>
  retryOnceWhenCancelled(() => sendJson<BacktestCandidates>("POST", "/api/backtest/candidates", JSON.stringify(request), { signal }), signal);

export const fetchBacktestFromScreen = (screen: Screen, signal?: AbortSignal): Promise<BacktestFromScreen> =>
  sendJson<BacktestFromScreen>("POST", "/api/backtest/from-screen", JSON.stringify(screen), { signal });

export const fetchBacktestTrace = (request: BacktestTraceRequest, signal: AbortSignal): Promise<BacktestTrace> =>
  sendJson<BacktestTrace>("POST", "/api/backtest/trace", JSON.stringify(request), { signal });

export async function* sweepEvents(request: SweepRequest, signal: AbortSignal): AsyncGenerator<SweepEvent> {
  const response = await postStream("/api/backtest/sweep", JSON.stringify(request), { signal });
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    const { value, done } = await reader.read();
    pending += decoder.decode(value, { stream: !done });
    let newline = pending.indexOf("\n");
    while (newline >= 0) {
      const line = pending.slice(0, newline).trim();
      pending = pending.slice(newline + 1);
      if (line !== "") yield JSON.parse(line) as SweepEvent;
      newline = pending.indexOf("\n");
    }
    if (done) break;
  }
  if (pending.trim() !== "") yield JSON.parse(pending) as SweepEvent;
}

export function fetchBacktestVi(code: string, from: string, to: string, signal?: AbortSignal): Promise<BacktestVi> {
  return getJson<BacktestVi>(`/api/backtest/vi?${new URLSearchParams({ code, from, to })}`, signal);
}
