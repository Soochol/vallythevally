import { type RefObject, useEffect, useRef } from "react";

export function useWheelStep(
  targetRef: RefObject<HTMLElement | null>,
  onStep: (delta: -1 | 1) => void,
): void {
  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;

  useEffect(() => {
    const el = targetRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      onStepRef.current(event.deltaY > 0 ? -1 : 1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [targetRef]);
}
