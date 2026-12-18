import { ApiRequestError, getJson, responseError } from "../api/http";
import { withReadRetry } from "../api/retry";
import { useServerClock } from "../api/serverClock";
import { SERVER_MODE_PATH } from "../api/serverMode";
import { loadServerMode } from "./serverModeLoad";

declare global {
  interface Window {
    __serverModeProbe?: Promise<Response | null>;
  }
}

const early = window.__serverModeProbe;

function readModeWithEarly(initial: Promise<Response | null>, signal: AbortSignal): Promise<unknown> {
  let pending: Promise<Response | null> | undefined = initial;
  return withReadRetry(async (attemptSignal) => {
    if (pending !== undefined) {
      const current = pending;
      pending = undefined;
      const response = await current;
      if (response === null) throw new ApiRequestError("network", "서버에 연결하지 못했습니다");
      useServerClock.getState().observe(response.headers.get("Date"), performance.now());
      if (response.ok) return response.json();
      throw await responseError(response);
    }
    return getJson<unknown>(SERVER_MODE_PATH, attemptSignal);
  }, signal);
}

export const serverModeProbe = loadServerMode(
  early === undefined
    ? (signal) => withReadRetry((s) => getJson<unknown>(SERVER_MODE_PATH, s), signal)
    : (signal) => readModeWithEarly(early, signal),
);
