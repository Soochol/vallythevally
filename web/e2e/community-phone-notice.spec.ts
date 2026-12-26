import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { CommunityFixture, makeSampleBroadcast, makeSamplePost } from "./fixtures/community";
import { expect, type Scenario, test } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");
const LONG_BODY = "오늘 18시부터 30분간 점검이 예정되어 있습니다. 점검 중에는 화면이 잠시 끊길 수 있고 끝나면 저절로 다시 이어집니다.\n주문은 증권사 앱에서 내 주세요.";
const SHORT_BODY = "18시 점검";

const SCREENS = [
  { id: "home", name: "홈", route: "/?screen=home" },
  { id: "board", name: "게시판 목록", route: "/board" },
  { id: "post", name: "게시판 글", route: "/board/post-1" },
] as const;

test.use(PHONE);

function serveNotice(scenario: Scenario, body: string, noticePostId: string | null = null) {
  return new CommunityFixture(scenario, {
    posts: [
      makeSamplePost({ id: "post-1", title: "반도체 수급 정리", body: "외국인과 기관의 순매수를 정리했습니다." }),
      makeSamplePost({ id: "notice-1", title: "정기 점검 공지", body: "점검 일정 전문입니다." }),
    ],
    broadcasts: [makeSampleBroadcast({ id: "bc-phone", severity: "important", title: "긴급 점검 공지", body, noticePostId })],
  });
}

const banner = (page: Page) => page.getByTestId("important-notice-banner").filter({ visible: true });
const unfold = (page: Page) => banner(page).getByRole("button", { name: "펼치기", exact: true });
const fold = (page: Page) => banner(page).getByRole("button", { name: "접기", exact: true });
const postLink = (page: Page) => banner(page).getByRole("button", { name: "공지 글 보기", exact: true });

const isCut = (body: Locator) => body.evaluate((node) => node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight + 1);

async function saveEvidence(page: Page, filename: string): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, filename) });
}

for (const { id, name, route } of SCREENS) {
  test(`휴대폰 ${name}의 중요 공지 띠는 누르면 본문 전체를 펼치고 다시 누르면 접는다`, async ({ page, scenario }) => {
    serveNotice(scenario, LONG_BODY);
    await page.goto(route);
    const body = banner(page).getByText("오늘 18시부터");
    await expect(body).toBeVisible();
    await expect(unfold(page)).toHaveAttribute("aria-expanded", "false");
    expect(await isCut(body)).toBe(true);
    const folded = (await banner(page).boundingBox())!.height;
    await expectTouchTargets(page);
    await saveEvidence(page, `phone-notice-${id}-folded.png`);

    await unfold(page).click();
    await expect(fold(page)).toHaveAttribute("aria-expanded", "true");
    expect(await isCut(body)).toBe(false);
    expect((await banner(page).boundingBox())!.height).toBeGreaterThan(folded);
    await expect(postLink(page)).toHaveCount(0);
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
    await saveEvidence(page, `phone-notice-${id}-open.png`);

    await fold(page).click();
    await expect(unfold(page)).toHaveAttribute("aria-expanded", "false");
    expect(await isCut(body)).toBe(true);
    expect((await banner(page).boundingBox())!.height).toBe(folded);
  });

  test(`휴대폰 ${name}의 중요 공지 띠에는 더 보일 것이 없으면 닫기 단추만 있다`, async ({ page, scenario }) => {
    serveNotice(scenario, SHORT_BODY);
    await page.goto(route);
    await expect(banner(page)).toContainText(SHORT_BODY);
    await expect(banner(page).getByRole("button")).toHaveCount(1);
    await banner(page).getByRole("button", { name: "중요 공지 닫기", exact: true }).click();
    await expect(banner(page)).toHaveCount(0);
  });
}

test("휴대폰의 펼친 띠에서 공지 글 보기를 누르면 그 글로 가고 그 글에서는 같은 단추가 없다", async ({ page, scenario }) => {
  serveNotice(scenario, SHORT_BODY, "notice-1");
  await page.goto("/?screen=home");
  await expect(postLink(page)).toHaveCount(0);
  await unfold(page).click();
  await saveEvidence(page, "phone-notice-post-link.png");
  await postLink(page).click();
  await expect(page).toHaveURL(/\/board\/notice-1$/);
  await expect(page.getByText("점검 일정 전문입니다.")).toBeVisible();
  await expect(banner(page).getByRole("button")).toHaveCount(1);
});
