import type { Page } from "@playwright/test";

export const toasts = (page: Page) => page.getByTestId("toasts").locator("p");

export const undoLatestToast = (page: Page) => page.keyboard.press("ControlOrMeta+KeyZ");
