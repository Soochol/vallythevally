import type { Page } from "@playwright/test";
import { cell, expect, test, type Scenario } from "./harness";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expectNoHorizontalScroll, openPhoneMenuItem, PHONE } from "./phone";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };

const avatar = (page: Page) => page.getByTestId("account-menu-button");
const menu = (page: Page) => page.getByRole("menu", { name: "계정 메뉴" });
const settings = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const myInfo = (page: Page) => settings(page).getByRole("region", { name: "내 정보" });
const NAVER_SESSION: PublicSession = { provider: "naver", createdAt: SESSION.createdAt, nickname: "별빛", email: "star@example.test" };
const NAVER_WITHOUT_PROFILE: PublicSession = { provider: "naver", createdAt: SESSION.createdAt, nickname: null, email: null };
const GOOGLE_SESSION: PublicSession = { provider: "google", createdAt: SESSION.createdAt, nickname: "하늘", email: "sky@example.test" };
const GOOGLE_WITHOUT_PROFILE: PublicSession = { provider: "google", createdAt: SESSION.createdAt, nickname: null, email: null };
const NAMED_SESSION: PublicSession = { ...NAVER_SESSION, chosenNickname: "schu" };

function acceptNicknames(scenario: Scenario): readonly string[] {
  const saved: string[] = [];
  scenario.on("/v1/profile/nickname", (request) => {
    const { nickname } = request.postDataJSON() as { nickname: string };
    saved.push(nickname);
    scenario.publicMode.session = { ...scenario.publicMode.session!, chosenNickname: nickname };
    return { body: { nickname } };
  });
  return saved;
}

test("작업 영역과 히트맵 위 막대 오른쪽 끝에서 아바타 메뉴가 열리고 닫힌다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  await page.goto("/chart");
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
  await page.goto("/chart");
  await avatar(page).click();
  await menu(page).getByRole("menuitemradio", { name: "화이트" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await menu(page).getByRole("menuitemradio", { name: "다크" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await menu(page).getByRole("menuitem", { name: "로그아웃" }).click();
  const confirm = page.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("이 기기의 로그인이 끝납니다. 키는 브라우저 금고에 남습니다.");
  await confirm.getByRole("button", { name: "취소" }).click();
  await expect(menu(page).getByRole("menuitem", { name: "로그아웃" })).toBeVisible();

  await menu(page).getByRole("menuitem", { name: "로그아웃" }).click();
  await page.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" }).getByRole("button", { name: "로그아웃", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await expect(page.getByRole("button", { name: "로그인", exact: true })).toBeVisible();
});

test("내 정보에서 닉네임을 정하면 아바타가 이니셜로 바뀌고 서버에 저장된다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  const saved = acceptNicknames(scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await avatar(page).click();
  await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(myInfo(page)).toBeVisible();
  await myInfo(page).getByRole("button", { name: "닉네임 정하기" }).click();
  await myInfo(page).getByRole("textbox", { name: "닉네임" }).fill("수진");
  await myInfo(page).getByRole("button", { name: "저장" }).click();
  await expect(myInfo(page).getByText("수진", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByRole("button", { name: "닉네임 바꾸기" })).toBeVisible();
  await expect(avatar(page).locator(".acct-avatar-text")).toHaveText("수");
  await expect(avatar(page)).toHaveAccessibleName(/수진 계정 메뉴/);
  expect(saved).toEqual(["수진"]);
});

test("local_only는 같은 자리 톱니 단추가 같은 메뉴를 열고 로그아웃·계정 설정이 없다", async ({ page }) => {
  await page.goto("/chart");
  await expect(avatar(page)).toHaveAccessibleName("설정");
  await avatar(page).click();
  await expect(menu(page).getByRole("menuitem", { name: "증권사 · 계좌" })).toBeVisible();
  await expect(menu(page).getByRole("menuitemradio", { name: "화이트" })).toBeVisible();
  await expect(menu(page).getByRole("menuitem", { name: "로그아웃" })).toHaveCount(0);
  await expect(menu(page).getByRole("menuitem", { name: "계정 설정" })).toHaveCount(0);
});

test("메뉴는 테두리 카드 없이 연결 상태를 한 줄로 보이고 화면 색은 이름표 아래 작은 차트 두 칸으로 고른다", async ({ page }) => {
  await page.goto("/chart");
  await avatar(page).click();
  const connection = menu(page).getByRole("region", { name: "시세 연결" });
  await expect(connection).toContainText("시세 연결됨");
  await expect(connection).toHaveCSS("border-top-width", "0px");
  await expect(connection.getByText("시세 연결됨")).toHaveCount(1);
  const title = (await connection.getByText("시세 연결됨").boundingBox())!;
  const storage = (await connection.getByText("키는 PC 키체인에 보관").boundingBox())!;
  expect(Math.abs(title.y + title.height / 2 - (storage.y + storage.height / 2))).toBeLessThanOrEqual(2);

  const label = (await menu(page).getByText("화면 색", { exact: true }).boundingBox())!;
  const dark = menu(page).getByRole("menuitemradio", { name: "다크" });
  const light = menu(page).getByRole("menuitemradio", { name: "화이트" });
  const darkBox = (await dark.boundingBox())!;
  const lightBox = (await light.boundingBox())!;
  expect(darkBox.y).toBeGreaterThanOrEqual(label.y + label.height);
  expect(Math.abs(darkBox.y - lightBox.y)).toBeLessThanOrEqual(1);
  await expect(dark).toHaveCSS("font-weight", "600");
});

for (const size of [{ width: 1280, height: 900 }, { width: 1024, height: 768 }]) {
  test(`${size.width}×${size.height}에서 위 막대가 가로로 넘치지 않고 아바타가 막대 안에 있다`, async ({ page, scenario }) => {
    scenario.publicMode.enable(SESSION);
    await page.setViewportSize(size);
    for (const path of ["/chart", "/heatmap"]) {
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

for (const login of [
  { name: "네이버", session: NAVER_SESSION, provider: "별빛", initial: "별", email: "star@example.test", line: "네이버로 로그인" },
  { name: "Google", session: GOOGLE_SESSION, provider: "하늘", initial: "하", email: "sky@example.test", line: "Google로 로그인" },
]) {
  test(`${login.name} 로그인에서 받은 이름은 본인 계정 표시에만 쓰이고 내 정보는 정하기 전까지 닉네임 없음이다`, async ({ page, scenario }) => {
    scenario.publicMode.enable(login.session);
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(avatar(page)).toHaveAccessibleName(new RegExp(`${login.provider} 계정 메뉴`));
    await expect(avatar(page).locator(".acct-avatar-text")).toHaveText(login.initial);

    await avatar(page).click();
    await expect(menu(page).getByText(login.provider, { exact: true })).toBeVisible();
    await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
    await expect(myInfo(page).getByText("닉네임 없음", { exact: true })).toBeVisible();
    await expect(myInfo(page).getByText(login.provider, { exact: true })).toHaveCount(0);
    await expect(myInfo(page).getByText(login.email, { exact: true })).toBeVisible();
    await expect(myInfo(page).getByText(login.line)).toBeVisible();

    await myInfo(page).getByRole("button", { name: "닉네임 정하기" }).click();
    await expect(myInfo(page).getByRole("textbox", { name: "닉네임" })).toHaveValue("");
  });
}

test("닉네임과 이메일을 받지 못한 계정은 닉네임 없음으로 보이고 이메일 줄이 없다", async ({ page, scenario }) => {
  scenario.publicMode.enable(NAVER_WITHOUT_PROFILE);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(avatar(page)).toHaveAccessibleName(/^네이버 계정/);
  await avatar(page).click();
  await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(myInfo(page).getByText("닉네임 없음", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByRole("button", { name: "닉네임 정하기" })).toBeVisible();
  await expect(myInfo(page).locator(".acct-who-email")).toHaveCount(0);
  await expect(settings(page).getByRole("textbox")).toHaveCount(0);
  await expect(myInfo(page).getByText("네이버로 로그인")).toBeVisible();
});

test("Google 로그인에서 이름과 이메일을 받지 못한 계정은 닉네임 없음으로 보이고 이메일 줄이 없다", async ({ page, scenario }) => {
  scenario.publicMode.enable(GOOGLE_WITHOUT_PROFILE);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(avatar(page)).toHaveAccessibleName(/^Google 계정/);
  await avatar(page).click();
  await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(myInfo(page).getByText("닉네임 없음", { exact: true })).toBeVisible();
  await expect(myInfo(page).locator(".acct-who-email")).toHaveCount(0);
  await expect(myInfo(page).getByText("Google로 로그인")).toBeVisible();
});

test("정한 닉네임을 바꾸면 아바타와 내 정보가 따라가고 13자는 내 정보에서 거절한다", async ({ page, scenario }) => {
  scenario.publicMode.enable(NAMED_SESSION);
  const saved = acceptNicknames(scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(avatar(page)).toHaveAccessibleName(/schu 계정 메뉴/);
  await avatar(page).click();
  await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(myInfo(page).getByText("schu", { exact: true })).toBeVisible();

  await myInfo(page).getByRole("button", { name: "닉네임 바꾸기" }).click();
  const input = myInfo(page).getByRole("textbox", { name: "닉네임" });
  await input.fill("가".repeat(13));
  await myInfo(page).getByRole("button", { name: "저장" }).click();
  await expect(myInfo(page).getByRole("alert")).toContainText("최대 12자");
  expect(saved).toEqual([]);

  await input.fill("수진");
  await myInfo(page).getByRole("button", { name: "저장" }).click();
  await expect(myInfo(page).getByText("수진", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByRole("button", { name: "되돌리기" })).toHaveCount(0);
  await expect(avatar(page).locator(".acct-avatar-text")).toHaveText("수");
  expect(saved).toEqual(["수진"]);
});

test("설정 창에서 닉네임을 고치는 중 Esc는 편집만 취소하고 다시 누르면 창을 닫는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(NAMED_SESSION);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await avatar(page).click();
  await menu(page).getByRole("menuitem", { name: "계정 설정" }).click();
  await expect(myInfo(page)).toBeVisible();

  await myInfo(page).getByRole("button", { name: "닉네임 바꾸기" }).click();
  const input = myInfo(page).getByRole("textbox", { name: "닉네임" });
  await input.fill("임시");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(myInfo(page).getByText("schu", { exact: true })).toBeVisible();
  await expect(settings(page)).toBeVisible();

  await myInfo(page).getByRole("button", { name: "닉네임 바꾸기" }).click();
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
    scenario.publicMode.enable(NAMED_SESSION);
    acceptNicknames(scenario);
    await page.goto("/market");
    await expect(page.getByRole("main", { name: "시장", exact: true })).toBeVisible();
    await openPhoneMenuItem(page, "계정 · 설정");
    const mePane = page.locator("[data-phone-pane='me']");
    await expect(mePane).toBeVisible();
    await expect(mePane.getByText("schu", { exact: true })).toBeVisible();
    await mePane.getByRole("button", { name: "계정 설정", exact: true }).click();
    await expect(myInfo(page).getByText("schu", { exact: true })).toBeVisible();
    await expect(myInfo(page).getByText("star@example.test", { exact: true })).toBeVisible();
    await expect(myInfo(page).getByText("네이버로 로그인")).toBeVisible();

    const changeButton = myInfo(page).getByRole("button", { name: "닉네임 바꾸기" });
    expect((await changeButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await changeButton.click();
    const saveButton = myInfo(page).getByRole("button", { name: "저장" });
    const cancelButton = myInfo(page).getByRole("button", { name: "취소" });
    expect((await saveButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await cancelButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await myInfo(page).getByRole("textbox", { name: "닉네임" }).fill("수진");
    await saveButton.click();
    await expect(myInfo(page).getByText("수진", { exact: true })).toBeVisible();

    await expectNoHorizontalScroll(page);
  });
});
