import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./harness";

const SCREENS = path.resolve("../target/ux-screens");
const FOOTER_COPY = "증권사 키와 주문은 사용자 PC에서 증권사로 바로 갑니다.";

const pageShortcuts = (page: Page) => page.getByRole("region", { name: "페이지 바로가기" });
const loginButton = (page: Page) => page.getByRole("button", { name: "로그인", exact: true });
const loginDialog = (page: Page) => page.getByRole("dialog", { name: "로그인", exact: true });

async function shot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, name) });
}

async function expectInsideWidth(locator: Locator, width: number) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width);
}

test.describe("1440×900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("로컬 모드 데스크톱 첫 주소에서는 돈의 흐름부터 ETF·고래까지 구획이 보이고 커뮤니티와 옛 바로가기는 없다", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("logged-in-home")).toBeVisible();
    await expect(loginButton(page)).toHaveCount(0);
    await expect(pageShortcuts(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "작업 영역 열기", exact: true })).toHaveCount(0);
    for (const section of ["river", "top", "leaders", "breadth", "sectors", "themes", "ranking", "disclosures", "turnoverCredit", "funds"]) {
      await expect(page.locator(`[data-section='${section}']`)).toBeVisible();
    }
    await expect(page.locator("[data-section='community']")).toHaveCount(0);
    await expect(page.locator("[data-section='workspace']")).toHaveCount(0);
    await shot(page, "landing-home-desktop.png");

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(overflow).toBeLessThanOrEqual(1440);
  });

  test("데스크톱 로그아웃은 시장을 보이고 로그인 단추가 창을 열며 Esc·바깥 클릭으로 닫힌다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.goto("/chart");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId("logged-in-home")).toBeVisible();
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "false");
    await loginButton(page).click();
    await expect(loginDialog(page)).toBeVisible();
    await expect(loginDialog(page).getByRole("heading", { name: "로그인", exact: true })).toBeVisible();
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "true");
    await shot(page, "landing-login-desktop.png");

    await page.keyboard.press("Escape");
    await expect(loginDialog(page)).toHaveCount(0);
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(loginButton(page)).toBeFocused();

    await loginButton(page).click();
    await expect(loginDialog(page)).toBeVisible();
    await page.mouse.click(300, 600);
    await expect(loginDialog(page)).toHaveCount(0);
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "false");
  });
});

for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 640 }, { width: 700, height: 900 }]) {
  test.describe(`${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test("로그아웃은 데스크톱과 같은 돈의 강 첫 화면을 폭 안에 보이고 로그인 단추 둘이 로그인 창을 연다", async ({ page, scenario }) => {
      scenario.publicMode.enable(null);
      await page.goto("/market");
      await expect(page).toHaveURL(/\/$/);
      const title = page.getByRole("heading", { name: "오늘 돈은 어디로 갔을까요" });
      await expect(title).toBeInViewport();
      await expectInsideWidth(title, viewport.width);
      await expect(page.locator(".rv-flow")).toBeInViewport();
      await expectInsideWidth(loginButton(page), viewport.width);
      await shot(page, `landing-${viewport.width}.png`);

      for (const button of [loginButton(page), page.getByRole("button", { name: "로그인하고 시작하기" })]) {
        await button.click();
        await expect(loginDialog(page)).toBeVisible();
        await expectInsideWidth(loginDialog(page), viewport.width);
        for (const name of ["Google로 로그인", "네이버 로그인"]) await expectInsideWidth(loginDialog(page).getByRole("button", { name }), viewport.width);
        await page.keyboard.press("Escape");
        await expect(loginDialog(page)).toHaveCount(0);
      }

      await page.getByRole("button", { name: "시장 화면으로 내려가기" }).click();
      await expect(page.getByRole("region", { name: "시장 고르기" })).toBeInViewport();
      await expect(page.getByTestId("logged-in-home")).not.toHaveAttribute("data-arriving");
      for (const label of await page.locator(".rv-bank").all()) await expectInsideWidth(label, viewport.width);

      const footer = page.getByText(FOOTER_COPY, { exact: true });
      await footer.scrollIntoViewIfNeeded();
      await expect(footer).toBeInViewport();
      const stage = page.getByRole("main", { name: "시장", exact: true });
      expect(await stage.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    });
  });
}
