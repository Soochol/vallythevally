import { ApiRequestError } from "../../api/http";
import { serverNow, useServerClock } from "../../stores/serverClock";

export function failureText(error: unknown, fallback: string): string {
  if (!(error instanceof ApiRequestError)) return fallback;
  if (error.reason !== "rate_limited" || error.retryAt === null) return error.message;
  const waitSecs = Math.max(1, Math.ceil(error.retryAt - serverNow(useServerClock.getState().serverTimeOrigin) / 1000));
  return `${error.message} (${waitSecs}초 뒤 가능)`;
}
