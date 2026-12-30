function nativeThumbHolds(element: Element, x: number, y: number): boolean {
  if (!(element instanceof HTMLElement) || element.scrollHeight <= element.clientHeight) return false;
  const barWidth = element.offsetWidth - element.clientWidth;
  if (barWidth <= 0 || !/auto|scroll/.test(getComputedStyle(element).overflowY)) return false;
  const box = element.getBoundingClientRect();
  if (x < box.right - barWidth || x > box.right) return false;
  const top = box.top + (element.scrollTop / element.scrollHeight) * box.height;
  return y >= top && y <= top + (element.clientHeight / element.scrollHeight) * box.height;
}

const scrollThumbAt = (frame: Element, x: number, y: number): boolean =>
  document.elementsFromPoint(x, y).some((element) => frame.contains(element) && (element.matches("[data-overlay-scrollbar]") || nativeThumbHolds(element, x, y)));

export function yieldToScrollThumb(handle: HTMLElement, { clientX, clientY }: { clientX: number; clientY: number }): boolean {
  const frame = handle.parentElement;
  if (!frame || !scrollThumbAt(frame, clientX, clientY)) return false;
  handle.style.pointerEvents = "none";
  const takeBack = (event: PointerEvent) => {
    if (event.buttons !== 0 || (handle.isConnected && scrollThumbAt(frame, event.clientX, event.clientY))) return;
    handle.style.pointerEvents = "";
    document.removeEventListener("pointermove", takeBack, true);
  };
  document.addEventListener("pointermove", takeBack, true);
  return true;
}
