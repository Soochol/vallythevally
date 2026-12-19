import { useEffect, useState } from "react";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { serverNow, useServerClock } from "../../api/serverClock";
import { RATE_LIMITED_SEARCH_TEXT } from "../../stores/similar";

const TICK_MS = 1000;

function secondsUntil(retryAt: UnixSeconds): number {
  return Math.ceil(retryAt - serverNow(useServerClock.getState().serverTimeOrigin) / 1000);
}

export function SimilarRateLimitBar({ retryAt }: { readonly retryAt: UnixSeconds }) {
  const [seconds, setSeconds] = useState(() => secondsUntil(retryAt));

  useEffect(() => {
    setSeconds(secondsUntil(retryAt));
    const timer = setInterval(() => setSeconds(secondsUntil(retryAt)), TICK_MS);
    return () => clearInterval(timer);
  }, [retryAt]);

  if (seconds <= 0) return null;
  return (
    <div className="sim-error-bar" role="status" data-testid="similar-error" data-retry-seconds={seconds}>
      {RATE_LIMITED_SEARCH_TEXT}. {seconds}초 뒤 다시 검색합니다
    </div>
  );
}
