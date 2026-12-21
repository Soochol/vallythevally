import { useEffect, useMemo, useRef, useState } from "react";
import type { Screen } from "../../api/generated/Screen";
import { runScreen } from "../../api/screener";
import { screenKey } from "../../stores/screener";

const PREVIEW_DEBOUNCE_MS = 120;

export interface PhoneScreenerPreviewCountInput {
  readonly enabled: boolean;
  readonly screen: Screen | null;
  readonly valid: boolean;
  readonly dirty: boolean;
  readonly runBlocked: boolean;
  readonly currentCount: number | null;
}

export interface PhoneScreenerPreviewCount {
  readonly count: number | null;
  readonly loading: boolean;
}

export function usePhoneScreenerPreviewCount({
  enabled,
  screen,
  valid,
  dirty,
  runBlocked,
  currentCount,
}: PhoneScreenerPreviewCountInput): PhoneScreenerPreviewCount {
  const [preview, setPreview] = useState<{ readonly key: string | null; readonly count: number | null; readonly loading: boolean }>({
    key: null,
    count: null,
    loading: false,
  });
  const seqRef = useRef(0);
  const key = useMemo(() => (screen && valid ? screenKey(screen) : null), [screen, valid]);
  const screenRef = useRef(screen);
  screenRef.current = screen;

  useEffect(() => {
    if (!enabled || !dirty || !valid || runBlocked || key === null || screenRef.current === null) {
      seqRef.current += 1;
      setPreview((prev) => (prev.loading ? { ...prev, loading: false } : prev));
      return;
    }

    const requestSeq = ++seqRef.current;
    const targetScreen = screenRef.current;
    setPreview((prev) => ({ key, count: prev.key === key ? prev.count : null, loading: true }));

    const timer = window.setTimeout(() => {
      void runScreen(targetScreen)
        .then((result) => {
          if (seqRef.current !== requestSeq) return;
          setPreview({ key, count: result.rows.length, loading: false });
        })
        .catch(() => {
          if (seqRef.current !== requestSeq) return;
          setPreview((prev) => ({ key: prev.key, count: prev.count, loading: false }));
        });
    }, PREVIEW_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [enabled, dirty, valid, runBlocked, key]);

  if (!valid || runBlocked) {
    return { count: null, loading: false };
  }
  if (!dirty) {
    return { count: currentCount, loading: false };
  }
  if (preview.key === key) {
    return { count: preview.count, loading: preview.loading };
  }
  return { count: currentCount, loading: enabled };
}
