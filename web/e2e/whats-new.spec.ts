import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import type { ReleaseItem, ReleaseNote } from "../src/api/releaseNotes";
import { CommunityFixture } from "./fixtures/community";
import { setupPublicOpsSession } from "./fixtures/operator/opsData";
import { cell, expect, pollSaved, type Scenario, test } from "./harness";
import { accountMenuButton, accountPopover, openSettingsTab } from "./system-menu";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");
const HOUR = 3_600_000;
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="992" height="480"><rect width="992" height="480" fill="#456"/></svg>';

test.use({ viewport: { width: 1440, height: 900 }, clockStart: "20261118203000" });

const item = (title: string, patch: Partial<ReleaseItem> = {}): ReleaseItem => ({ kind: "new", title, body: `${title}을 한 문장으로 설명합니다`, place: null, imageId: null, ...patch });

const sampleReleases = (now: number, big: boolean): readonly ReleaseNote[] => [
  {
    version: "2026.11.18",
    big,
    publishedAtMs: now - HOUR,
    items: [
      item("캘린더", { place: "page:calendar", imageId: "calendar-picture" }),
      item("히트맵 테마 한 장", { kind: "changed", place: "page:heatmap" }),
      item("뉴스 창", { place: "window:news" }),
      item("휴장일 수급 표시", { kind: "fixed" }),
    ],
  },
];

function serveReleases(scenario: Scenario, { big = false }: { readonly big?: boolean } = {}) {
  new CommunityFixture(scenario, { now: () => scenario.now });
  const marks: { mark: string; throughMs: number }[] = [];
  scenario.on("/v1/release-notes", () => ({
    body: {
      releases: sampleReleases(scenario.now, big),
      readThroughMs: marks.findLast(({ mark }) => mark === "read")?.throughMs ?? 0,
      popupThroughMs: marks.at(-1)?.throughMs ?? 0,
    },
  }));
  scenario.on("/v1/release-notes/images/calendar-picture", () => ({ text: PICTURE }));
  scenario.on("/v1/release-notes/marks", (request) => {
    marks.push(request.postDataJSON());
    return { status: 204 };
  });
  return marks;
}

async function saveEvidence(page: Page, name: string) {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, name) });
}

const popup = (page: Page) => page.locator(".release-popup");
async function expectPopupInMiddle(page: Page) {
  const { width, height } = page.viewportSize()!;
  await expect.poll(async () => {
    const box = await popup(page).boundingBox();
    return box !== null && Math.abs(box.x + box.width / 2 - width / 2) <= 1 && Math.abs(box.y + box.height / 2 - height / 2) <= 1;
  }).toBe(true);
}
async function openChart(page: Page, scenario: Scenario) {
  await page.route("**/v1/release-notes/images/*", (route) => route.fulfill({ contentType: "image/svg+xml", body: PICTURE }));
  await page.clock.install({ time: scenario.now });
  await Promise.all([page.waitForResponse("**/v1/release-notes"), page.goto("/chart")]);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}
const about = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true }).getByRole("region", { name: "정보", exact: true });

test("크게 알리지 않는 업데이트는 프로필에 표시하지 않고 설정의 정보에서만 본다", async ({ page, scenario }) => {
  const marks = serveReleases(scenario);
  await page.goto("/heatmap");
  await accountMenuButton(page).click();
  await expect(accountPopover(page)).toContainText("받은 알림이 없습니다");
  await expect(accountPopover(page)).not.toContainText("새로워진 점");
  await expect(popup(page)).toHaveCount(0);
  await page.keyboard.press("Escape");

  await openSettingsTab(page, /^정보/);
  await expect(about(page)).toContainText("휴장일 수급 표시");
  await pollSaved(() => marks.map(({ mark }) => mark)).toEqual(["read"]);
  await about(page).getByRole("button", { name: /^캘린더.*열기$/ }).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(about(page)).toHaveCount(0);
});

test("큰 업데이트는 장이 끝난 뒤 화면 가운데에 그림과 함께 한 번만 뜬다", async ({ page, scenario }) => {
  const marks = serveReleases(scenario, { big: true });
  await openChart(page, scenario);
  await page.clock.fastForward(3_000);
  await expect(popup(page).getByRole("heading", { name: "캘린더" })).toBeVisible();
  await expectPopupInMiddle(page);
  await expect(popup(page)).toContainText("업데이트2026.11.18");
  await expect(popup(page).locator("img")).toHaveJSProperty("naturalWidth", 992);
  await expect.poll(() => popup(page).evaluate((panel) => panel.getAnimations({ subtree: true }).length)).toBe(0);
  await saveEvidence(page, "whats-new-popup.png");
  await popup(page).getByRole("button", { name: "다음" }).click();
  await expect(popup(page).getByRole("heading", { name: "히트맵 테마 한 장" })).toBeVisible();
  await expect(popup(page).locator("img")).toHaveCount(0);
  await popup(page).getByRole("button", { name: "닫기" }).click();
  await expect(popup(page)).toHaveCount(0);
  expect(marks.map(({ mark }) => mark)).toEqual(["popup"]);

  await Promise.all([page.waitForResponse("**/v1/release-notes"), page.reload()]);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.clock.fastForward(20_000);
  await expect(popup(page)).toHaveCount(0);
});

test("다른 페이지에서는 기다렸다가 차트 페이지로 가면 뜬다", async ({ page, scenario }) => {
  serveReleases(scenario, { big: true });
  await page.clock.install({ time: scenario.now });
  await Promise.all([page.waitForResponse("**/v1/release-notes"), page.goto("/heatmap")]);
  await page.clock.fastForward(20_000);
  await expect(popup(page)).toHaveCount(0);
  await page.getByRole("link", { name: "차트", exact: true }).first().click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.clock.fastForward(3_000);
  await expect(popup(page)).toBeVisible();
});

test("지난 업데이트는 설정의 정보를 열고 마지막 장에는 닫기만 남는다", async ({ page, scenario }) => {
  serveReleases(scenario, { big: true });
  await openChart(page, scenario);
  await page.clock.fastForward(3_000);
  await popup(page).getByRole("button", { name: "다음" }).click();
  await popup(page).getByRole("button", { name: "다음" }).click();
  await expect(popup(page).getByRole("button")).toHaveText(["지난 업데이트", "닫기"]);
  await popup(page).getByRole("button", { name: "지난 업데이트" }).click();
  await expect(popup(page)).toHaveCount(0);
  await expect(about(page)).toContainText("휴장일 수급 표시");
});

test.describe("낮은 화면", () => {
  test.use({ viewport: { width: 1100, height: 500 } });

  test("화면이 낮아도 가운데에 다 보인다", async ({ page, scenario }) => {
    serveReleases(scenario, { big: true });
    await openChart(page, scenario);
    await page.clock.fastForward(20_000);
    await expect(page.getByRole("dialog", { name: "캘린더" })).toHaveAttribute("aria-modal", "true");
    await expectPopupInMiddle(page);
    await expect(popup(page).getByRole("button", { name: "다음" })).toBeInViewport({ ratio: 1 });
  });
});

test.describe("장중", () => {
  test.use({ clockStart: "20261118103000" });

  test("거래 시간에는 큰 업데이트도 띄우지 않는다", async ({ page, scenario }) => {
    serveReleases(scenario, { big: true });
    await openChart(page, scenario);
    await page.clock.fastForward(20_000);
    await expect(popup(page)).toHaveCount(0);
  });
});

test("새 버전이 나오면 프로필이 알리고 설정의 정보에서 버전과 지난 업데이트를 본다", async ({ page, scenario }) => {
  serveReleases(scenario);
  await page.clock.install({ time: scenario.now });
  await page.route("**/version.json", (route) => route.fulfill({ json: { version: "2026.11.18.2" } }));
  await Promise.all([page.waitForResponse("**/v1/release-notes"), page.goto("/heatmap")]);
  await page.clock.fastForward(11 * 60_000);
  await expect(accountMenuButton(page)).toContainText("새 버전");

  await accountMenuButton(page).click();
  await expect(accountPopover(page).getByRole("region", { name: "새 버전", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await openSettingsTab(page, /^정보/);
  await expect(about(page)).toContainText("2026.11.18.2 버전이 나왔습니다");
  await expect(about(page)).toContainText("휴장일 수급 표시");
  await saveEvidence(page, "whats-new-about.png");

  await about(page).getByRole("switch", { name: "큰 업데이트 표시" }).click();
  await expect(about(page).getByRole("switch", { name: "큰 업데이트 표시" })).not.toBeChecked();
});

test("운영자는 배포가 만든 초안을 고쳐 올린다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  new CommunityFixture(scenario, { accountId: "acct-op", roles: ["operator"], now: () => scenario.now });
  let note: ReleaseNote = { version: "2026.11.18", big: false, publishedAtMs: null, items: [item("캘린더 페이지를 더한다", { body: "" }), item("휴장일 수급", { kind: "fixed", body: "" })] };
  scenario.on("/v1/ops/release-notes", () => ({ body: { releases: [note] } }));
  scenario.on("/v1/ops/release-notes/2026.11.18", (request) => {
    note = { ...note, ...request.postDataJSON() };
    return { status: 204 };
  });
  scenario.on("/v1/ops/release-notes/2026.11.18/publish", () => {
    note = { ...note, publishedAtMs: scenario.now };
    return { status: 204 };
  });
  await page.goto("/ops");
  const main = page.getByRole("main", { name: "운영" });
  await main.getByRole("tab", { name: /^공지·메시지/ }).click();
  await main.getByRole("radio", { name: "업데이트" }).click();

  const first = main.getByRole("listitem", { name: "1번째 내용" });
  await first.getByRole("textbox", { name: "이름" }).fill("캘린더");
  await first.getByRole("textbox", { name: "설명" }).fill("일정을 한 달로 봅니다");
  await first.getByRole("combobox", { name: "여는 화면" }).selectOption("page:calendar");
  await main.getByRole("listitem", { name: "2번째 내용" }).getByRole("button", { name: "빼기" }).click();
  await main.getByRole("switch", { name: "크게 알리기" }).click();
  await expect(main.getByRole("region", { name: "사용자에게 보이는 모습" })).toContainText("캘린더일정을 한 달로 봅니다");
  await saveEvidence(page, "whats-new-ops.png");

  await main.getByRole("button", { name: "올리기", exact: true }).click();
  await page.getByRole("alertdialog", { name: "업데이트 글을 올릴까요?" }).getByRole("button", { name: "올리기" }).click();
  await expect(main.getByRole("button", { name: "거두기" })).toBeVisible();
  expect(note).toMatchObject({ big: true, publishedAtMs: scenario.now, items: [{ title: "캘린더", body: "일정을 한 달로 봅니다", place: "page:calendar" }] });
});

test.describe("휴대폰", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("큰 업데이트도 저절로 뜨지 않고 내 것의 맨 위 줄에서 올라온다", async ({ page, scenario }) => {
    const marks = serveReleases(scenario, { big: true });
    await page.goto("/?screen=me");
    const row = page.getByRole("button", { name: "새로워진 점 4" });
    await expect(row).toBeVisible();
    await expect(page.locator(".phone-news-dot")).toBeVisible();
    await expect(popup(page)).toHaveCount(0);
    await row.click();
    await expect(page.getByTestId("phone-releases")).toContainText("히트맵 테마 한 장");
    await saveEvidence(page, "whats-new-phone.png");
    await pollSaved(() => marks.map(({ mark }) => mark)).toEqual(["read"]);
    await expect(row).toHaveCount(0);
  });
});
