import { useEffect, useRef, useState } from "react";
import { countUpValue, HERO_COUNT_MS } from "./homeModel";

export function useCountUp(target: number | null, runKey: string, animate: boolean): number | null {
  const [shown, setShown] = useState<number | null>(() => (animate && target !== null ? 0 : target));
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const countedKey = useRef<string | null>(null);

  useEffect(() => {
    if (target === null) {
      setShown(null);
      return;
    }
    if (!animate || countedKey.current === runKey) {
      setShown(target);
      return;
    }
    countedKey.current = runKey;
    const from = shownRef.current ?? 0;
    const startedAt = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const elapsed = now - startedAt;
      setShown(countUpValue(from, target, elapsed, HERO_COUNT_MS));
      if (elapsed < HERO_COUNT_MS) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, runKey, animate]);

  return shown;
}
