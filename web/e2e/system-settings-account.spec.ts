import type { Locator, Page } from "@playwright/test";
import { cell, expect, test } from "./harness";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expectNoHorizontalScroll, PHONE } from "./phone";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "naver", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000, nickname: "별빛", email: "star@example.test" };

const settings = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const accountRows = (page: Page) => settings(page).locator(".acct-row");
const logoutButton = (page: Page) => accountRows(page).getByRole("button", { name: "로그아웃", exact: true });
const deleteButton = (page: Page) => accountRows(page).getByRole("button", { name: "계정 삭제…", exact: true });
const logoutConfirm = (page: Page) => page.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" });
const deleteConfirm = (page: Page) => page.getByRole("alertdialog", { name: "계정을 삭제할까요?" });

async function openAccountTab(page: Page) {
  await page.getByTestId("account-menu-button").click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(settings(page).getByRole("region", { name: "내 정보" })).toBeVisible();
}

async function boxOf(target: Locator) {
  const box = await target.boundingBox();
  if (box === null) throw new Error("화면에 없는 단추입니다");
  return box;
}

test("로그아웃 확인창을 열고 닫아도 뒤의 로그아웃·계정 삭제 단추는 같은 자리에 있고 초점이 돌아온다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openAccountTab(page);

  const before = [await boxOf(logoutButton(page)), await boxOf(deleteButton(page))];

  await logoutButton(page).click();
  await expect(logoutConfirm(page)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(logoutConfirm(page).getByRole("button", { name: "취소" })).toBeFocused();
  expect([await boxOf(logoutButton(page)), await boxOf(deleteButton(page))]).toEqual(before);
  await logoutConfirm(page).getByRole("button", { name: "취소" }).click();
  await expect(logoutConfirm(page)).toHaveCount(0);
  await expect(logoutButton(page)).toBeFocused();
  expect([await boxOf(logoutButton(page)), await boxOf(deleteButton(page))]).toEqual(before);

  await deleteButton(page).click();
  await expect(deleteConfirm(page)).toBeVisible();
  expect([await boxOf(logoutButton(page)), await boxOf(deleteButton(page))]).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(deleteConfirm(page)).toHaveCount(0);
  await expect(settings(page)).toBeVisible();
  await expect(deleteButton(page)).toBeFocused();
  expect([await boxOf(logoutButton(page)), await boxOf(deleteButton(page))]).toEqual(before);
});

test("계정 삭제는 계정 삭제를 입력해야 누를 수 있고 네이버 안내를 함께 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openAccountTab(page);

  await deleteButton(page).click();
  const confirm = deleteConfirm(page);
  await expect(confirm).toContainText("네이버 계정 설정에서 직접 해제할 수 있습니다");
  const run = confirm.getByRole("button", { name: "계정 삭제", exact: true });
  await expect(confirm.getByRole("textbox")).toBeFocused();
  await expect(run).toBeDisabled();
  await confirm.getByRole("textbox").fill("계정");
  await expect(run).toBeDisabled();
  await confirm.getByRole("textbox").fill("계정 삭제");
  await expect(run).toBeEnabled();
});

test.describe("휴대폰 폭", () => {
  test.use(PHONE);

  test("계정 탭과 두 확인창이 가로로 넘치지 않고 누르는 곳이 44px 이상이다", async ({ page, scenario }) => {
    scenario.publicMode.enable(SESSION);
    await page.goto("/market");
    await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
    await page.getByRole("navigation", { name: "휴대폰 탭" }).locator("[data-phone-tab='me']").click();
    await page.locator("[data-phone-pane='me']").getByRole("button", { name: "계정 설정", exact: true }).click();
    await expect(settings(page).getByRole("region", { name: "내 정보" })).toBeVisible();
    await expectNoHorizontalScroll(page);
    for (const control of [logoutButton(page), deleteButton(page), settings(page).getByRole("button", { name: "닉네임 바꾸기" })]) {
      expect((await boxOf(control)).height).toBeGreaterThanOrEqual(44);
    }

    await logoutButton(page).click();
    await expect(logoutConfirm(page)).toBeVisible();
    for (const name of ["취소", "로그아웃"]) expect((await boxOf(logoutConfirm(page).getByRole("button", { name, exact: true }))).height).toBeGreaterThanOrEqual(44);
    await expectNoHorizontalScroll(page);
    await logoutConfirm(page).getByRole("button", { name: "취소" }).click();

    await deleteButton(page).click();
    await expect(deleteConfirm(page)).toBeVisible();
    for (const name of ["취소", "계정 삭제"]) expect((await boxOf(deleteConfirm(page).getByRole("button", { name, exact: true }))).height).toBeGreaterThanOrEqual(44);
    expect((await boxOf(deleteConfirm(page).getByRole("textbox"))).height).toBeGreaterThanOrEqual(44);
    await expectNoHorizontalScroll(page);

    await page.setViewportSize({ width: 640, height: 260 });
    await deleteConfirm(page).getByRole("heading").hover();
    await page.mouse.wheel(0, 600);
    for (const name of ["취소", "계정 삭제"]) await expect(deleteConfirm(page).getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  });
});
