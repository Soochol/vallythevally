import type { Locator, Page } from "@playwright/test";
import { canvasWindow, expect } from "./harness";

export const headSymbol = (page: Page, id: string): Locator => canvasWindow(page, id).getByTestId("window-head-symbol");

export async function grabPoint(head: Locator): Promise<{ x: number; y: number }> {
  const point = await head.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const y = box.top + box.height / 2;
    for (let x = box.left + 2; x < box.right - 2; x += 2) {
      const hit = document.elementFromPoint(x, y);
      if (hit && element.contains(hit) && !hit.closest("button, input, .link-dot, [role=tab], [data-head-slot=tools], [data-head-slot=inline]")) return { x: x + 1, y };
    }
    return null;
  });
  if (!point) throw new Error("창 머리에 잡을 빈 곳이 없습니다");
  return point;
}

export async function pressPoint(target: Locator): Promise<{ x: number; y: number }> {
  if ((await target.getAttribute("data-window-header")) !== null) return grabPoint(target);
  const box = await target.boundingBox();
  if (!box) throw new Error("화면에 없는 요소의 자리를 찾았습니다");
  return { x: box.x + Math.min(18, box.width / 2), y: box.y + box.height / 2 };
}

export const settleMotion = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(document.getAnimations().filter((animation) => !(animation instanceof CSSAnimation)).map((animation) => animation.finished));
  });

async function dropHead(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
  await settleMotion(page);
}

export async function dragHeadTo(page: Page, head: Locator, to: { x: number; y: number }): Promise<void> {
  await dropHead(page, await grabPoint(head), to);
}

export async function dragHeadBy(page: Page, head: Locator, by: { x: number; y: number }): Promise<void> {
  const from = await grabPoint(head);
  await dropHead(page, from, { x: from.x + by.x, y: from.y + by.y });
}

export async function clickHead(page: Page, head: Locator): Promise<void> {
  const at = await grabPoint(head);
  await page.mouse.click(at.x, at.y);
}

export async function doubleClickHead(page: Page, head: Locator): Promise<void> {
  const at = await grabPoint(head);
  await page.mouse.dblclick(at.x, at.y);
}

export async function clickWindowAction(button: Locator): Promise<void> {
  await button.hover({ force: true });
  await button.click();
}

export async function maximizeWindow(page: Page, name: string): Promise<void> {
  const button = page.locator(`[aria-label="${name} 크게 보기"]`);
  await expect(button).toHaveCount(1);
  if (await button.isVisible()) await clickWindowAction(button);
  else await doubleClickHead(page, button.locator("xpath=ancestor::*[@data-window-header]"));
}
