import { act } from "@testing-library/react";

function announceVisibility(): void {
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
}

export function leaveTab(): void {
  act(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    announceVisibility();
  });
}

export function returnToTab(): void {
  act(() => {
    Reflect.deleteProperty(document, "visibilityState");
    announceVisibility();
    window.dispatchEvent(new Event("focus"));
  });
}
