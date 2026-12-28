import type { Locator, Page } from "@playwright/test";
import type { Box } from "../src/features/capture/box";
import { expect } from "./harness";

export const chat = (page: Page) => page.getByTestId("chat-window");
export const layer = (page: Page) => page.getByTestId("capture-layer");
export const card = (page: Page) => page.getByTestId("chat-picture");
export const editor = (page: Page) => page.getByRole("dialog", { name: "그림 다듬기" });

export const settled = (chatWindow: Locator): Promise<void> =>
  chatWindow.evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((animation) => animation.finished));
  });

export async function openChat(page: Page): Promise<void> {
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
  await expect(chat(page)).toBeVisible();
  await settled(chat(page));
}

export async function startCapture(page: Page): Promise<void> {
  await chat(page).getByRole("button", { name: "캡처 넣기" }).click();
  await expect(layer(page)).toBeVisible();
}

export const colorsIn = (page: Page, box: Box): Promise<number> =>
  editor(page).locator("canvas").evaluate((canvas: HTMLCanvasElement, area) => {
    const shown = canvas.getBoundingClientRect();
    const scale = canvas.width / shown.width;
    const pixels = canvas.getContext("2d")!.getImageData((area.x - shown.x) * scale, (area.y - shown.y) * scale, area.width * scale, area.height * scale).data;
    const colors = new Set<number>();
    for (let index = 0; index < pixels.length; index += 4) colors.add((pixels[index]! >> 4) * 256 + (pixels[index + 1]! >> 4) * 16 + (pixels[index + 2]! >> 4));
    return colors.size;
  }, box);
