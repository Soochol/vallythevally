export type WheelZoomEvent = Pick<
  WheelEvent,
  "ctrlKey" | "metaKey" | "cancelable" | "defaultPrevented" | "preventDefault"
>;

export type WheelListenerTarget = Pick<HTMLElement, "addEventListener" | "removeEventListener">;

export function blockChartPageZoom(event: WheelZoomEvent): boolean {
  if (!event.ctrlKey && !event.metaKey) return false;
  if (!event.cancelable) return false;
  if (!event.defaultPrevented) event.preventDefault();
  return true;
}

export function attachChartPageZoomGuard(target: WheelListenerTarget): () => void {
  const onWheel = (event: WheelEvent): void => {
    blockChartPageZoom(event);
  };
  target.addEventListener("wheel", onWheel, { passive: false });
  return () => {
    target.removeEventListener("wheel", onWheel);
  };
}
