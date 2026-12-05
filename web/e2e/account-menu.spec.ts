import type { Page } from "@playwright/test";
import type { AccountStatus } from "../src/api/generated/AccountStatus";
import { cell, expect, pollSaved, test } from "./harness";
import type { PublicSession } from "./fixtures/public-mode-data";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const SIGNED_IN: AccountStatus = { state: "signed_in", provider: "naver", accountId: "0123456789abcdef0123", signedInAt: SESSION.createdAt, sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null } };

const avatar = (page: Page) => page.getByTestId("account-menu-button");
const menu = (page: Page) => page.getByRole("menu", { name: "계정 메뉴" });

test("작업 영역과 히트맵 위 막대 오른쪽 끝에서 아바타 메뉴가 열리고 닫힌다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(avatar(page)).toBeVisible();
  await avatar(page).click();
  await expect(menu(page)).toBeVisible();
  await expect(avatar(page)).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(avatar(page)).toBeFocused();

  await page.goto("/heatmap");
  await expect(avatar(page)).toBeVisible();
  await avatar(page).click();
  await expect(menu(page).getByRole("menuitem", { name: "계정 설정" })).toBeVisible();
});

test("메뉴 안에서 테마를 바꾸고 로그아웃 확인에서 취소하면 로그인 상태가 남고 실행하면 랜딩으로 간다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  await page.goto("/");
  await avatar(page).click();
  await menu(page).getByRole("menuitemradio", { name: "화이트" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await menu(page).getByRole("menuitemradio", { name: "다크" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await menu(page).getByRole("menuitem", { name: "로그아웃" }).click();
  const confirm = page.getByRole("alertdialog", { name: "로그아웃 확인" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "취소" }).click();
  await expect(menu(page).getByRole("menuitem", { name: "로그아웃" })).toBeVisible();

  await menu(page).getByRole("menuitem", { name: "로그아웃" }).click();
  await page.getByRole("alertdialog", { name: "로그아웃 확인" }).getByRole("button", { name: "로그아웃", exact: true }).click();
  await expect(page.getByTestId("landing")).toBeVisible();
});

test("표시 이름을 정하면 아바타가 이니셜로 바뀌고 셋업에 저장된다", async ({ page, scenario }) => {
  scenario.live.account = SIGNED_IN;
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await avatar(page).click();
  await menu(page).getByRole("menuitem", { name: "이름 정하기" }).click();
  await menu(page).getByRole("textbox", { name: "표시 이름(선택)" }).fill("수진");
  await page.keyboard.press("Enter");
  await expect(avatar(page).locator(".acct-avatar-text")).toHaveText("수");
  await expect(avatar(page)).toHaveAccessibleName(/수진 계정 메뉴/);
  await pollSaved(() => (scenario.documents.uiState() as { profile?: { displayName: string | null } }).profile?.displayName).toBe("수진");
});

test("local_only는 같은 자리 톱니 단추가 같은 메뉴를 열고 로그아웃·계정 설정이 없다", async ({ page }) => {
  await page.goto("/");
  await expect(avatar(page)).toHaveAccessibleName("설정");
  await avatar(page).click();
  await expect(menu(page).getByRole("menuitem", { name: "증권사 · 계좌" })).toBeVisible();
  await expect(menu(page).getByRole("menuitemradio", { name: "화이트" })).toBeVisible();
  await expect(menu(page).getByRole("menuitem", { name: "로그아웃" })).toHaveCount(0);
  await expect(menu(page).getByRole("menuitem", { name: "계정 설정" })).toHaveCount(0);
});

for (const size of [{ width: 1280, height: 900 }, { width: 1024, height: 768 }]) {
  test(`${size.width}×${size.height}에서 위 막대가 가로로 넘치지 않고 아바타가 막대 안에 있다`, async ({ page, scenario }) => {
    scenario.publicMode.enable(SESSION);
    await page.setViewportSize(size);
    for (const path of ["/", "/heatmap"]) {
      await page.goto(path);
      const bar = page.locator(".desktop-topbar");
      await expect(avatar(page)).toBeVisible();
      expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      const barBox = (await bar.boundingBox())!;
      const box = (await avatar(page).boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(barBox.x + barBox.width);
      expect(box.x).toBeGreaterThanOrEqual(barBox.x);
    }
  });
}
