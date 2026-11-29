const NON_TEXT_INPUT_TYPES = new Set([
  "hidden",
  "checkbox",
  "radio",
  "range",
  "color",
  "button",
  "submit",
  "reset",
  "file",
  "image",
]);

export function computeKeyboardInset(
  innerHeight: number,
  viewport: Pick<VisualViewport, "height" | "offsetTop">,
): number {
  return Math.max(0, Math.round(innerHeight - viewport.height - viewport.offsetTop));
}

export function isKeyboardInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type);
  return target.isContentEditable;
}

export function installKeyboardInset(): () => void {
  if (typeof window === "undefined" || !window.visualViewport) return () => {};
  const viewport = window.visualViewport;
  const root = document.documentElement;
  let subscribed = false;

  const apply = (inset: number) => {
    root.style.setProperty("--kb-inset", `${inset}px`);
    if (inset > 0) root.dataset.kbOpen = "";
    else delete root.dataset.kbOpen;
  };

  const update = () => {
    apply(computeKeyboardInset(window.innerHeight, viewport));
  };

  const subscribe = () => {
    if (!subscribed) {
      subscribed = true;
      viewport.addEventListener("resize", update, { passive: true });
      viewport.addEventListener("scroll", update, { passive: true });
    }
    update();
  };

  const unsubscribe = () => {
    if (!subscribed) return;
    subscribed = false;
    viewport.removeEventListener("resize", update);
    viewport.removeEventListener("scroll", update);
    apply(0);
  };

  const onFocusIn = (event: FocusEvent) => {
    if (isKeyboardInput(event.target)) subscribe();
  };

  const onFocusOut = (event: FocusEvent) => {
    if (!isKeyboardInput(event.relatedTarget)) unsubscribe();
  };

  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
  if (isKeyboardInput(document.activeElement)) subscribe();

  return () => {
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("focusout", onFocusOut);
    unsubscribe();
  };
}
