import { useCallback, useEffect, useRef, useState } from "react";

export function useFrameFold<S>(initial: () => S): readonly [S, (change: (state: S) => S) => void, (change: (state: S) => S) => void] {
  const [shown, setShown] = useState(initial);
  const latest = useRef(shown);
  const dirty = useRef(false);
  const queued = useRef(false);
  const microToken = useRef(0);
  const pendingFrame = useRef<number | null>(null);
  const mounted = useRef(true);

  const armFrame = useCallback(() => {
    if (pendingFrame.current !== null) return;
    pendingFrame.current = requestAnimationFrame(() => {
      pendingFrame.current = null;
      if (!mounted.current || !dirty.current) return;
      dirty.current = false;
      setShown(latest.current);
      armFrame();
    });
  }, []);

  const fold = useCallback(
    (change: (state: S) => S) => {
      const next = change(latest.current);
      if (Object.is(next, latest.current)) return;
      latest.current = next;
      if (pendingFrame.current !== null) {
        dirty.current = true;
        return;
      }
      if (queued.current) return;
      queued.current = true;
      const token = (microToken.current += 1);
      queueMicrotask(() => {
        if (token !== microToken.current || !mounted.current) return;
        queued.current = false;
        setShown(latest.current);
        armFrame();
      });
    },
    [armFrame],
  );

  const commit = useCallback((change: (state: S) => S) => {
    const next = change(latest.current);
    latest.current = next;
    dirty.current = false;
    queued.current = false;
    microToken.current += 1;
    if (pendingFrame.current !== null) {
      cancelAnimationFrame(pendingFrame.current);
      pendingFrame.current = null;
    }
    setShown(next);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queued.current = false;
      dirty.current = false;
      microToken.current += 1;
      if (pendingFrame.current !== null) cancelAnimationFrame(pendingFrame.current);
      pendingFrame.current = null;
    };
  }, []);

  return [shown, fold, commit];
}
