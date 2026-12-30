function nativeThumbHolds(element: Element, x: number, y: number): boolean {
  if (!(element instanceof HTMLElement) || element.scrollHeight <= element.clientHeight) return false;
  const barWidth = element.offsetWidth - element.clientWidth;
  if (barWidth <= 0 || !/auto|scroll/.test(getComputedStyle(element).overflowY)) return false;
  const box = element.getBoundingClientRect();
  if (x < box.right - barWidth || x > box.right) return false;
  const top = box.top + (element.scrollTop / element.scrollHeight) * box.height;
  return y >= top && y <= top + (element.clientHeight / element.scrollHeight) * box.height;
}

const CONTROLS = "button, a, input, select, textarea, [role=slider], [role=tab]";
const ROW_SHARE = 0.5;

function controlHolds(frame: Element, element: Element | undefined): boolean {
  const control = element?.closest(CONTROLS);
  if (!control || !frame.contains(control)) return false;
  const isRow = control.matches("button, a") && control.getBoundingClientRect().width > frame.getBoundingClientRect().width * ROW_SHARE;
  return !isRow;
}

function contentHolds(frame: Element, x: number, y: number): boolean {
  const under = document.elementsFromPoint(x, y).filter((element) => frame.contains(element) && !element.matches("[data-resize-handle]"));
  return under.some((element) => element.matches("[data-overlay-scrollbar]") || nativeThumbHolds(element, x, y)) || controlHolds(frame, under[0]);
}

export function yieldToContent(handle: HTMLElement, { clientX, clientY }: { clientX: number; clientY: number }): boolean {
  const frame = handle.parentElement;
  if (!frame || !contentHolds(frame, clientX, clientY)) return false;
  handle.style.pointerEvents = "none";
  const takeBack = (event: PointerEvent) => {
    if (event.buttons !== 0 || (handle.isConnected && contentHolds(frame, event.clientX, event.clientY))) return;
    handle.style.pointerEvents = "";
    document.removeEventListener("pointermove", takeBack, true);
  };
  document.addEventListener("pointermove", takeBack, true);
  return true;
}
