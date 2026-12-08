import type { Page } from "@playwright/test";
import type { AccountStatus } from "../src/api/generated/AccountStatus";
import { cell, expect, pollSaved, test } from "./harness";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expectNoHorizontalScroll, PHONE } from "./phone";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const SIGNED_IN: AccountStatus = { state: "signed_in", provider: "naver", accountId: "0123456789abcdef0123", signedInAt: SESSION.createdAt, sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null } };

const avatar = (page: Page) => page.getByTestId("account-menu-button");
const menu = (page: Page) => page.getByRole("menu", { name: "계정 메뉴" });
const settings = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const myInfo = (page: Page) => settings(page).getByRole("region", { name: "내 정보" });
const NAVER_SESSION: PublicSession = { provider: "naver", createdAt: SESSION.createdAt, nickname: "별빛", email: "star@example.test" };
const NAVER_WITHOUT_PROFILE: PublicSession = { provider: "naver", createdAt: SESSION.createdAt, nickname: null, email: null };
const GOOGLE_SESSION: PublicSession = { provider: "google", createdAt: SESSION.createdAt, nickname: "하늘", email: "sky@example.test" };
const GOOGLE_WITHOUT_PROFILE: PublicSession = { provider: "google", createdAt: SESSION.createdAt, nickname: null, email: null };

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
  await expect(confirm).toContainText("이 기기의 로그인이 끝납니다. 키는 브라우저 금고에 남습니다.");
  await confirm.getByRole("button", { name: "취소" }).click();
  await expect(menu(page).getByRole("menuitem", { name: "로그아웃" })).toBeVisible();

  await menu(page).getByRole("menuitem", { name: "로그아웃" }).click();
  await page.getByRole("alertdialog", { name: "로그아웃 확인" }).getByRole("button", { name: "로그아웃", exact: true }).click();
  await expect(page.getByTestId("landing")).toBeVisible();
});

test("내 정보에서 닉네임을 정하면 아바타가 이니셜로 바뀌고 셋업에 저장된다", async ({ page, scenario }) => {
  scenario.live.account = SIGNED_IN;
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await avatar(page).click();
  await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(myInfo(page)).toBeVisible();
  await myInfo(page).getByRole("button", { name: "정하기" }).click();
  await myInfo(page).getByRole("textbox", { name: "닉네임" }).fill("수진");
  await myInfo(page).getByRole("button", { name: "저장" }).click();
  await expect(myInfo(page).getByText("수진", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByRole("button", { name: "바꾸기" })).toBeVisible();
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

test("메뉴는 테두리 카드 없이 연결 상태를 한 줄로 보이고 화면 색은 이름표 옆 두 칸으로 고른다", async ({ page }) => {
  await page.goto("/");
  await avatar(page).click();
  const connection = menu(page).getByRole("region", { name: "시세 연결" });
  await expect(connection).toContainText("시세 연결 연결됨");
  await expect(connection).toHaveCSS("border-top-width", "0px");
  await expect(connection.getByText("시세 연결 연결됨")).toHaveCount(1);
  const title = (await connection.getByText("시세 연결 연결됨").boundingBox())!;
  const storage = (await connection.getByText("키는 PC 키체인에 보관").boundingBox())!;
  expect(Math.abs(title.y + title.height / 2 - (storage.y + storage.height / 2))).toBeLessThanOrEqual(2);

  const label = (await menu(page).getByText("화면", { exact: true }).boundingBox())!;
  const dark = menu(page).getByRole("menuitemradio", { name: "다크" });
  const darkBox = (await dark.boundingBox())!;
  expect(darkBox.x).toBeGreaterThan(label.x + label.width);
  expect(Math.abs(label.y + label.height / 2 - (darkBox.y + darkBox.height / 2))).toBeLessThanOrEqual(2);
  await expect(dark).toHaveCSS("font-weight", "600");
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

test("네이버 로그인의 닉네임이 계정 표시에 쓰이고 계정 설정의 내 정보에 닉네임·이메일·로그인 제공자가 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable(NAVER_SESSION);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(avatar(page)).toHaveAccessibleName(/별빛 계정 메뉴/);
  await expect(avatar(page).locator(".acct-avatar-text")).toHaveText("별");

  await avatar(page).click();
  await expect(menu(page).getByText("별빛", { exact: true })).toBeVisible();
  await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(myInfo(page)).toBeVisible();
  await expect(myInfo(page).getByText("별빛", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByText("star@example.test", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByText("네이버", { exact: true })).toBeVisible();
});

test("닉네임과 이메일을 받지 못한 계정은 닉네임 없음으로 보이고 이메일 줄이 없다", async ({ page, scenario }) => {
  scenario.publicMode.enable(NAVER_WITHOUT_PROFILE);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(avatar(page)).toHaveAccessibleName(/^네이버 계정/);
  await avatar(page).click();
  await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(myInfo(page).getByText("닉네임 없음", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByRole("button", { name: "정하기" })).toBeVisible();
  await expect(myInfo(page).getByText("이메일", { exact: true })).toHaveCount(0);
  await expect(settings(page).getByRole("textbox")).toHaveCount(0);
  await expect(myInfo(page).getByText("네이버", { exact: true })).toBeVisible();
});

test("Google 로그인의 이름이 계정 표시에 쓰이고 계정 설정의 내 정보에 닉네임·이메일·로그인 제공자가 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable(GOOGLE_SESSION);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(avatar(page)).toHaveAccessibleName(/하늘 계정 메뉴/);
  await expect(avatar(page).locator(".acct-avatar-text")).toHaveText("하");

  await avatar(page).click();
  await expect(menu(page).getByText("하늘", { exact: true })).toBeVisible();
  await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(myInfo(page)).toBeVisible();
  await expect(myInfo(page).getByText("하늘", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByText("sky@example.test", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByText("Google", { exact: true })).toBeVisible();
});

test("Google 로그인에서 이름과 이메일을 받지 못한 계정은 닉네임 없음으로 보이고 이메일 줄이 없다", async ({ page, scenario }) => {
  scenario.publicMode.enable(GOOGLE_WITHOUT_PROFILE);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(avatar(page)).toHaveAccessibleName(/^Google 계정/);
  await avatar(page).click();
  await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(myInfo(page).getByText("닉네임 없음", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByText("이메일", { exact: true })).toHaveCount(0);
  await expect(myInfo(page).getByText("Google", { exact: true })).toBeVisible();
});

test("네이버 닉네임을 직접 바꿨다가 되돌리면 아바타와 저장 상태가 함께 따라간다", async ({ page, scenario }) => {
  scenario.publicMode.enable(NAVER_SESSION);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await avatar(page).click();
  await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(myInfo(page)).toBeVisible();
  await myInfo(page).getByRole("button", { name: "바꾸기" }).click();
  await myInfo(page).getByRole("textbox", { name: "닉네임" }).fill("수진");
  await myInfo(page).getByRole("button", { name: "저장" }).click();
  await expect(myInfo(page).getByText("수진", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByText("네이버 닉네임: 별빛", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByRole("button", { name: "되돌리기" })).toBeVisible();
  await expect(avatar(page).locator(".acct-avatar-text")).toHaveText("수");
  await pollSaved(() => (scenario.publicMode.documents.body("settings", "main") as { profile?: { displayName: string | null } } | undefined)?.profile?.displayName).toBe("수진");

  await myInfo(page).getByRole("button", { name: "되돌리기" }).click();
  await expect(myInfo(page).getByText("별빛", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByText("네이버 닉네임: 별빛", { exact: true })).toHaveCount(0);
  await expect(myInfo(page).getByRole("button", { name: "되돌리기" })).toHaveCount(0);
  await expect(avatar(page).locator(".acct-avatar-text")).toHaveText("별");
  await pollSaved(() => (scenario.publicMode.documents.body("settings", "main") as { profile?: { displayName: string | null } } | undefined)?.profile?.displayName).toBeNull();
});

test("설정 창에서 닉네임을 고치는 중 Esc는 편집만 취소하고 다시 누르면 창을 닫는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(NAVER_SESSION);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await avatar(page).click();
  await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(myInfo(page)).toBeVisible();

  await myInfo(page).getByRole("button", { name: "바꾸기" }).click();
  const input = myInfo(page).getByRole("textbox", { name: "닉네임" });
  await input.fill("임시");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(myInfo(page).getByText("별빛", { exact: true })).toBeVisible();
  await expect(settings(page)).toBeVisible();

  await myInfo(page).getByRole("button", { name: "바꾸기" }).click();
  const cancelButton = myInfo(page).getByRole("button", { name: "취소" });
  await cancelButton.focus();
  await expect(cancelButton).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(myInfo(page).getByRole("textbox", { name: "닉네임" })).toHaveCount(0);
  await expect(settings(page)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(settings(page)).toHaveCount(0);
});

test.describe("휴대폰 폭", () => {
  test.use(PHONE);

  test("내 것 탭의 계정 카드에 닉네임이 보이고 계정 설정의 내 정보가 화면 안에 들어온다", async ({ page, scenario }) => {
    scenario.publicMode.enable(NAVER_SESSION);
    await page.goto("/market");
    await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
    await page.getByRole("navigation", { name: "휴대폰 탭" }).locator("[data-phone-tab='me']").click();
    const mePane = page.locator("[data-phone-pane='me']");
    await expect(mePane).toBeVisible();
    await expect(mePane.getByText("별빛", { exact: true })).toBeVisible();
    await mePane.getByRole("button", { name: "계정 설정", exact: true }).click();
    await expect(myInfo(page).getByText("별빛", { exact: true })).toBeVisible();
    await expect(myInfo(page).getByText("star@example.test", { exact: true })).toBeVisible();
    await expect(myInfo(page).getByText("네이버", { exact: true })).toBeVisible();

    const changeButton = myInfo(page).getByRole("button", { name: "바꾸기" });
    expect((await changeButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await changeButton.click();
    const saveButton = myInfo(page).getByRole("button", { name: "저장" });
    const cancelButton = myInfo(page).getByRole("button", { name: "취소" });
    expect((await saveButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await cancelButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await myInfo(page).getByRole("textbox", { name: "닉네임" }).fill("수진");
    await saveButton.click();
    const revertButton = myInfo(page).getByRole("button", { name: "되돌리기" });
    await expect(revertButton).toBeVisible();
    expect((await revertButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await expectNoHorizontalScroll(page);
  });
});
