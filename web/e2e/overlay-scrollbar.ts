import type { Locator, Page } from "@playwright/test";
import { expect } from "./harness";

const scrollTopOf = (scroller: Locator) => scroller.evaluate((element) => element.scrollTop);

export async function expectOverlayScrollbar(page: Page, scroller: Locator, bar: Locator): Promise<void> {
  await page.mouse.move(2, 2);
  await expect(bar).toHaveCSS("opacity", "0");
  await scroller.hover();
  await expect(bar).toHaveCSS("opacity", "1");
  expect(await scroller.evaluate((element) => (element as HTMLElement).offsetWidth - element.clientWidth)).toBe(0);

  const box = (await scroller.boundingBox())!;
  const thumb = (await bar.boundingBox())!;
  expect(thumb.x + thumb.width).toBeCloseTo(box.x + box.width, 0);
  expect(thumb.y).toBeCloseTo(box.y, 0);

  const x = thumb.x + thumb.width / 2;
  await page.mouse.move(x, thumb.y + thumb.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, box.y + box.height + thumb.height, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => scroller.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1);
  await expect.poll(async () => {
    const at = (await bar.boundingBox())!;
    return Math.abs(at.y + at.height - box.y - box.height);
  }).toBeLessThanOrEqual(1);

  const bottom = await scrollTopOf(scroller);
  await page.mouse.move(x, box.y + box.height - thumb.height + 4);
  await page.mouse.wheel(0, -60);
  await expect.poll(() => scrollTopOf(scroller)).toBeLessThan(bottom);

  await page.mouse.move(2, 2);
  await expect(bar).toHaveCSS("opacity", "0");
}
