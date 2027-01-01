import type { Page } from "@playwright/test";
import { section } from "./fixtures/market-page";
import { expect, test } from "./harness";

const outline = (page: Page) => page.getByRole("navigation", { name: "시장 목차" });
const current = (page: Page) => outline(page).locator("[aria-current]");
const topOf = async (page: Page, id: string) => (await section(page, id).boundingBox())!.y;

async function open(page: Page) {
  await page.goto("/");
  await expect(section(page, "river").locator(".rv-plot")).toBeVisible();
}

test.describe("2560×1310", () => {
  test.use({ viewport: { width: 2560, height: 1310 } });

  test("왼쪽 빈자리의 목차는 구획 이름을 화면 순서대로 보이고 본문을 가리지 않는다", async ({ page }) => {
    await open(page);
    const titles = await page.locator(".page-sections > .mk-section").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
    await expect(outline(page).getByRole("button")).toHaveText(titles as string[]);
    await expect(current(page)).toHaveText("돈의 흐름");
    const nav = (await outline(page).boundingBox())!;
    const body = (await section(page, "river").boundingBox())!;
    expect(nav.x).toBeGreaterThan(0);
    expect(nav.x + nav.width).toBeLessThan(body.x);
  });

  test("이름을 누르면 그 구획으로 가고, 맨 아래로 내리면 마지막 구획이 지금 자리가 된다", async ({ page }) => {
    await open(page);
    await outline(page).getByRole("button", { name: "등락과 순위" }).click();
    await expect(current(page)).toHaveText("등락과 순위");
    await expect.poll(() => topOf(page, "breadth")).toBeLessThan(80);
    await expect(outline(page)).toBeInViewport({ ratio: 1 });

    await page.mouse.move(1280, 600);
    await expect(async () => {
      await page.mouse.wheel(0, 20_000);
      await expect(current(page)).toHaveText((await outline(page).getByRole("button").last().textContent())!, { timeout: 500 });
    }).toPass();

    await outline(page).getByRole("button", { name: "돈의 흐름" }).click();
    await expect(current(page)).toHaveText("돈의 흐름");
    await expect.poll(() => topOf(page, "river")).toBeGreaterThan(0);
  });
});

test.describe("1920×1080", () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  test("빈자리가 좁으면 줄기만 보이고 마우스를 올리면 이름이 나온다", async ({ page }) => {
    await open(page);
    const name = outline(page).getByRole("button", { name: "등락과 순위", includeHidden: true });
    await expect(name).toBeHidden();
    await outline(page).hover();
    await expect(name).toBeVisible();
    await name.click();
    await expect(current(page)).toHaveText("등락과 순위");
  });
});

test.describe("1440×900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("왼쪽에 빈자리가 없으면 목차를 두지 않는다", async ({ page }) => {
    await open(page);
    await expect(outline(page)).toHaveCount(0);
  });
});
