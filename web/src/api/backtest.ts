import type { BacktestRequest } from "./generated/BacktestRequest";
import type { BacktestResponse } from "./generated/BacktestResponse";
import { sendJson } from "./http";

export const runBacktest = (request: BacktestRequest, signal: AbortSignal): Promise<BacktestResponse> =>
  sendJson<BacktestResponse>("POST", "/api/backtest/run", JSON.stringify(request), { signal });
