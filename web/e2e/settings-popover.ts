import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, expectMenuOpened } from "./harness";

const THEMES = ["light", "dark"] as const;
const POPOVER_WIDTH = 412;
const TOUCH_MIN = 44;

export async function captureThemes(page: Page, target: Locator, name: string, testInfo: TestInfo): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((next) => { document.documentElement.dataset.theme = next; }, theme);
    await target.screenshot({ path: testInfo.outputPath(`${name}-${theme}.png`), animations: "disabled" });
  }
}

export async function expectSettingsPopoverFits(page: Page, pop: Locator, testInfo: TestInfo, width = POPOVER_WIDTH): Promise<void> {
  await expect.poll(async () => (await pop.boundingBox())!.width).toBe(width);
  await expectMenuOpened(pop);
  const problems = await pop.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll<HTMLElement>(".pop-frame *")].filter((node) => node.childElementCount === 0 && node.getClientRects().length > 0).flatMap((node) => {
      const rect = node.getBoundingClientRect();
      const cut = node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1;
      const outside = rect.left < box.left || rect.right > box.right;
      return cut || outside ? [`${node.className} ${node.textContent}`] : [];
    });
  });
  expect(problems).toEqual([]);
  await captureThemes(page, pop, "settings", testInfo);

  const markup = await pop.evaluate((el) => el.innerHTML);
  await page.setViewportSize({ width: 390, height: 844 });
  const short = await page.evaluate(({ html, minimum }) => {
    const host = document.createElement("div");
    host.className = "ui-popover";
    host.dataset.drop = "";
    host.innerHTML = html;
    host.style.cssText = "position:fixed;inset:0 auto auto 0;display:flex;animation:none";
    document.body.append(host);
    return [...host.querySelectorAll<HTMLElement>("button, input")].filter((el) => el.getBoundingClientRect().height < minimum).map((el) => `${el.className} ${el.textContent}`);
  }, { html: markup, minimum: TOUCH_MIN });
  expect(short).toEqual([]);
}

export async function expectOpensUnderButton(page: Page, name: string): Promise<void> {
  const opener = page.getByRole("button", { name });
  await opener.click();
  const pop = page.getByRole("dialog", { name });
  await expectMenuOpened(pop);
  const [button, panel] = [(await opener.boundingBox())!, (await pop.boundingBox())!];
  const gap = panel.y - (button.y + button.height);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThanOrEqual(12);
  expect(panel.x).toBeLessThanOrEqual(button.x + button.width);
  expect(panel.x + panel.width).toBeGreaterThanOrEqual(button.x);
}
