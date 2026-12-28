import { chartHead } from "./chart-head";
import { cell, expect, expectMenuOpened, openChart, test } from "./harness";

test("여는 중인 팝오버를 재면 다 열린 크기가 나온다", async ({ page }) => {
  await openChart(page, "/chart");
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await page.addStyleTag({ content: ":root{--dur-drop-open:2000ms !important}" });
  await chartHead(page, 1).locator("[data-inline-symbol-trigger]").click();
  const popover = page.getByTestId("inline-symbol-popover");
  const early = {
    box: (await popover.boundingBox())!.width,
    element: await popover.evaluate((node) => node.getBoundingClientRect().width),
    page: await page.evaluate(() => document.querySelector("[data-testid=inline-symbol-popover]")!.getBoundingClientRect().width),
  };
  await expectMenuOpened(popover);
  const opened = (await popover.boundingBox())!.width;

  expect(early).toEqual({ box: opened, element: opened, page: opened });
});
