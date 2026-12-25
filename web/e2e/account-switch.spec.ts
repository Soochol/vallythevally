import type { BrowserContext, Page, Response } from "@playwright/test";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, expectSaved, openShellAlert, pollSaved, shellAlert, test, type Scenario } from "./harness";
import type { PublicSession } from "./fixtures/public-mode-data";

const createdAt = Date.parse("2026-11-09T09:30:00+09:00") / 1000;
const ALICE: PublicSession = { provider: "google", createdAt, account: "AAAAAAAAAAAAAAAAAAAAAA" };
const BOB: PublicSession = { provider: "naver", createdAt, account: "BBBBBBBBBBBBBBBBBBBBBB" };
const documentsOfAccount = (scenario: Scenario, session: PublicSession) => scenario.publicMode.documentsOf(session.account!);
const settingsOf = (scenario: Scenario, session: PublicSession) => documentsOfAccount(scenario, session).read("settings", "main");
const nicknameOf = (scenario: Scenario, session: PublicSession) => (settingsOf(scenario, session)?.body as { profile?: { displayName: string | null } } | undefined)?.profile?.displayName ?? null;
const layoutOf = (scenario: Scenario, session: PublicSession) => documentsOfAccount(scenario, session).read("layouts", DEFAULT_LAYOUT_ID);
const drawingIdsOf = (scenario: Scenario, session: PublicSession) => {
  const documents = documentsOfAccount(scenario, session);
  return documents.ids("drawings").flatMap((symbol) => Object.keys((documents.body("drawings", symbol) as { items: Record<string, unknown> }).items));
};
const nothingLeftToSave = (page: Page) => expect(page.locator("footer.status-bar")).toHaveAttribute("data-save-state", /^(saved|hidden)$/);
const accountNotice = (page: Page) => shellAlert(page).filter({ hasText: "계정 바뀜" });

async function ready(page: Page) {
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
}

async function openAs(page: Page, scenario: Scenario, session: PublicSession) {
  scenario.publicMode.enable(session);
  await page.goto("/chart");
  await ready(page);
  await expectSaved(page);
}

async function signInElsewhere(context: BrowserContext, scenario: Scenario, session: PublicSession) {
  const other = await context.newPage();
  await openAs(other, scenario, session);
  await other.close();
}

const writeAnswer = (page: Page, path: string) =>
  page.waitForResponse(async (response: Response) => {
    if (new URL(response.url()).pathname !== path) return false;
    if (response.status() === 409) return ((await response.json()) as { code?: string }).code === "account_changed";
    return response.request().method() !== "GET";
  });

async function setNickname(page: Page, nickname: string) {
  await page.getByTestId("account-menu-button").click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "계정 설정" }).click();
  const myInfo = page.getByRole("dialog", { name: "시스템 설정", exact: true }).getByRole("region", { name: "내 정보" });
  await myInfo.getByRole("button", { name: "닉네임 정하기" }).click();
  await myInfo.getByRole("textbox", { name: "닉네임" }).fill(nickname);
  await myInfo.getByRole("button", { name: "저장" }).click();
}

function failWrites(scenario: Scenario, method: "PUT" | "PATCH", prefix: string) {
  let failing = true;
  scenario.on(
    (url) => url.pathname.startsWith(prefix),
    (request) => failing && request.method() === method ? { status: 500, body: { code: "internal", message: "저장하지 못했습니다" } } : scenario.publicMode.baseline(request)!,
  );
  return () => { failing = false; };
}

function failFirstSessionRead(scenario: Scenario) {
  let failing = true;
  scenario.on(
    (url) => url.pathname === "/v1/session",
    (request) => {
      if (!failing) return scenario.publicMode.baseline(request)!;
      failing = false;
      return { status: 503, body: { code: "internal", message: "잠시 뒤 다시 시도해 주세요" } };
    },
  );
}

async function hideFirstIndicator(page: Page) {
  const indicator = cell(page).locator("[data-indicator-row]").first();
  await indicator.hover();
  await indicator.getByRole("button", { name: /숨기기/ }).click();
  await expect(indicator.getByRole("button", { name: /보이기/ })).toHaveCount(1);
}

async function expectFirstIndicatorShown(page: Page) {
  const indicator = cell(page).locator("[data-indicator-row]").first();
  await indicator.hover();
  await expect(indicator.getByRole("button", { name: /숨기기/ })).toHaveCount(1);
}

const storedKeys = (page: Page, part: string) => page.evaluate((needle) => Object.keys(localStorage).filter((key) => key.includes(needle)), part);

async function drawLine(page: Page, height: number) {
  const bounds = await chartOf(cell(page)).boundingBox();
  if (bounds === null) throw new Error("차트가 보이지 않습니다");
  await cell(page).focus();
  await page.keyboard.press("H");
  await page.mouse.click(bounds.x + bounds.width * 0.75, bounds.y + bounds.height * height);
}

async function expectReopenedWithNotice(page: Page) {
  await expect(accountNotice(page)).toBeVisible();
  await ready(page);
  const panel = await openShellAlert(page);
  await expect(panel).toContainText("다른 계정으로 로그인했습니다");
  await panel.getByRole("button", { name: "확인", exact: true }).click();
  await expect(accountNotice(page)).toHaveCount(0);
}

test("다른 탭에서 계정이 바뀐 뒤 설정을 바꾸면 새 계정의 설정은 그대로이고 탭이 다시 열려 알린다", async ({ page, context, scenario }) => {
  await openAs(page, scenario, ALICE);
  await signInElsewhere(context, scenario, BOB);
  const before = settingsOf(scenario, BOB);

  const answered = writeAnswer(page, "/v1/documents/settings/main");
  await setNickname(page, "수진");
  await answered;
  expect(settingsOf(scenario, BOB)).toEqual(before);

  await expectReopenedWithNotice(page);
  await nothingLeftToSave(page);
  expect(nicknameOf(scenario, BOB)).toBeNull();
});

test("다른 탭에서 계정이 바뀐 뒤 레이아웃을 저장하면 새 계정의 레이아웃은 그대로이고 탭이 다시 열린다", async ({ page, context, scenario }) => {
  await openAs(page, scenario, ALICE);
  await signInElsewhere(context, scenario, BOB);
  const before = layoutOf(scenario, BOB);

  await hideFirstIndicator(page);
  const answered = writeAnswer(page, `/v1/documents/layouts/${DEFAULT_LAYOUT_ID}`);
  await page.keyboard.press("Control+s");
  await answered;
  expect(layoutOf(scenario, BOB)).toEqual(before);

  await expectReopenedWithNotice(page);
  await nothingLeftToSave(page);
  await expectFirstIndicatorShown(page);
  expect(layoutOf(scenario, BOB)).toEqual(before);
});

test("다른 탭에서 계정이 바뀐 뒤 계정 삭제를 누르면 새 계정은 남고 탭이 다시 열려 알린다", async ({ page, context, scenario }) => {
  await openAs(page, scenario, ALICE);
  await signInElsewhere(context, scenario, BOB);

  await page.getByTestId("account-menu-button").click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "계정 설정" }).click();
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await settings.getByRole("button", { name: "계정 삭제…" }).click();
  const confirm = settings.getByRole("alertdialog", { name: "계정을 삭제할까요?" });
  await confirm.getByRole("textbox").fill("계정 삭제");
  const answered = writeAnswer(page, "/v1/account");
  await confirm.getByRole("button", { name: "계정 삭제", exact: true }).click();
  await answered;
  expect(scenario.publicMode.deletedAccounts).toEqual([]);
  expect(scenario.publicMode.session).toEqual(BOB);

  await expectReopenedWithNotice(page);
});

test("저장에 실패해 남은 설정 편집은 다른 계정에 들어가지 않고 돌아오면 이어서 저장된다", async ({ page, scenario }) => {
  await openAs(page, scenario, ALICE);
  const heal = failWrites(scenario, "PUT", "/v1/documents/settings/");
  const failed = page.waitForResponse((response) => response.status() === 500);
  await setNickname(page, "수진");
  await failed;
  await expect.poll(() => storedKeys(page, "vv.unsaved.ui")).toHaveLength(1);

  scenario.publicMode.enable(BOB);
  heal();
  await page.reload();
  await ready(page);
  await nothingLeftToSave(page);
  expect(nicknameOf(scenario, BOB)).toBeNull();

  scenario.publicMode.enable(ALICE);
  await page.reload();
  await ready(page);
  await pollSaved(() => nicknameOf(scenario, ALICE)).toBe("수진");
});

test("저장에 실패해 남은 드로잉은 다른 계정에 들어가지 않고 돌아오면 이어서 저장된다", async ({ page, scenario }) => {
  await openAs(page, scenario, ALICE);
  const heal = failWrites(scenario, "PATCH", "/v1/documents/drawings/");
  const failed = page.waitForResponse((response) => response.status() === 500);
  await drawLine(page, 0.4);
  await failed;
  await expect.poll(() => storedKeys(page, "vv.unsaved.drawing.")).toHaveLength(1);
  const [key] = await storedKeys(page, "vv.unsaved.drawing.");
  const aliceLine = key!.slice(key!.indexOf("vv.unsaved.drawing.") + "vv.unsaved.drawing.".length);

  scenario.publicMode.enable(BOB);
  heal();
  await page.reload();
  await ready(page);
  await drawLine(page, 0.6);
  await pollSaved(() => drawingIdsOf(scenario, BOB).length).toBeGreaterThan(0);
  await nothingLeftToSave(page);
  expect(drawingIdsOf(scenario, BOB)).toHaveLength(1);
  expect(drawingIdsOf(scenario, BOB)).not.toContain(aliceLine);

  scenario.publicMode.enable(ALICE);
  await page.reload();
  await ready(page);
  await pollSaved(() => drawingIdsOf(scenario, ALICE)).toEqual([aliceLine]);
});

test("처음에 세션을 읽지 못한 탭도 다른 계정의 레이아웃을 바꾸지 않고 다시 열린다", async ({ page, scenario }) => {
  failFirstSessionRead(scenario);
  await openAs(page, scenario, ALICE);
  scenario.publicMode.enable(BOB);
  const before = layoutOf(scenario, BOB);

  await hideFirstIndicator(page);
  const answered = writeAnswer(page, `/v1/documents/layouts/${DEFAULT_LAYOUT_ID}`);
  await page.keyboard.press("Control+s");
  await answered;
  expect(layoutOf(scenario, BOB)).toEqual(before);
  await expectReopenedWithNotice(page);
});

test("처음에 세션을 읽지 못한 탭의 레이아웃 초안은 다른 계정에서 열리지 않는다", async ({ page, scenario }) => {
  failFirstSessionRead(scenario);
  await openAs(page, scenario, ALICE);
  await hideFirstIndicator(page);
  await expect.poll(() => storedKeys(page, "vv.layout.draft.")).toHaveLength(1);

  scenario.publicMode.enable(BOB);
  await page.reload();
  await ready(page);
  await expectFirstIndicatorShown(page);
});
