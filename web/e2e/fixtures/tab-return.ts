import type { Page } from "@playwright/test";

export const setVisibility = (page: Page, value: "hidden" | "visible") =>
  page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    if (state === "visible") window.dispatchEvent(new Event("focus"));
  }, value);
