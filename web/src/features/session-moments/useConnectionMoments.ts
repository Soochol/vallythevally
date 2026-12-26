import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PULSE_MS } from "../../lib/motion";
import {
  type ConnectionTone,
  type ConnectionView,
  type PulseRequest,
  RECOVERY_SHOW_MS,
  recoveredText,
  worsenedPulseCount,
} from "../status/connectionView";

function subscribeOnline(listener: () => void): () => void {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

export function useBrowserOffline(): boolean {
  return useSyncExternalStore(subscribeOnline, () => !navigator.onLine, () => false);
}

export function useSecondsSince(active: boolean): number {
  const [startedAtMs, setStartedAtMs] = useState<number | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    setStartedAtMs((current) => (active ? current ?? performance.now() : null));
  }, [active]);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return startedAtMs === null ? 0 : Math.max(0, (performance.now() - startedAtMs) / 1000);
}

const isFault = (tone: ConnectionTone): boolean => tone === "amber" || tone === "red";

interface Recovery {
  readonly downSeconds: number;
}

export function useConnectionMoments(base: ConnectionView): ConnectionView {
  const previousTone = useRef<ConnectionTone | null>(null);
  const outageStartedAt = useRef<number | null>(null);
  const pulseKey = useRef(0);
  const [pulse, setPulse] = useState<PulseRequest | null>(null);
  const [recovery, setRecovery] = useState<Recovery | null>(null);

  useEffect(() => {
    const before = previousTone.current;
    previousTone.current = base.tone;
    if (before === null || before === base.tone) return;
    const at = performance.now() / 1000;
    if (before === "mint" && isFault(base.tone)) outageStartedAt.current = at;
    if (base.tone === "gray") outageStartedAt.current = null;
    const count = worsenedPulseCount(before, base.tone);
    if (count > 0) setPulse({ count, key: ++pulseKey.current });
    if (base.tone === "mint" && outageStartedAt.current !== null) {
      setRecovery({ downSeconds: at - outageStartedAt.current });
      outageStartedAt.current = null;
    }
  }, [base.tone]);

  useEffect(() => {
    if (pulse === null) return;
    const timer = setTimeout(() => setPulse(null), PULSE_MS * pulse.count);
    return () => clearTimeout(timer);
  }, [pulse]);

  useEffect(() => {
    if (recovery === null) return;
    const timer = setTimeout(() => setRecovery(null), RECOVERY_SHOW_MS);
    return () => clearTimeout(timer);
  }, [recovery]);

  const recovered = recovery !== null && base.tone === "mint";
  return {
    ...base,
    pulse,
    recovered,
    text: recovered ? recoveredText(recovery.downSeconds) : base.text,
    brief: recovered ? "다시 연결됨" : base.brief,
  };
}
