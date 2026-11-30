import type { BacktestRequest } from "./generated/BacktestRequest";
import type { BacktestResponse } from "./generated/BacktestResponse";
import type { BacktestTrace } from "./generated/BacktestTrace";
import type { BacktestTraceRequest } from "./generated/BacktestTraceRequest";
import { sendJson } from "./http";

export const runBacktest = (request: BacktestRequest, signal: AbortSignal): Promise<BacktestResponse> =>
  sendJson<BacktestResponse>("POST", "/api/backtest/run", JSON.stringify(request), { signal });

export const fetchBacktestTrace = (request: BacktestTraceRequest, signal: AbortSignal): Promise<BacktestTrace> =>
  sendJson<BacktestTrace>("POST", "/api/backtest/trace", JSON.stringify(request), { signal });
