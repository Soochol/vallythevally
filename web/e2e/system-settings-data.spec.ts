import type { Page } from "@playwright/test";
import { cell, expect, test } from "./harness";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expectNoHorizontalScroll, PHONE } from "./phone";
import { openSystemSettings } from "./system-menu";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const KIND_NAMES = ["관심종목", "조건식", "화면 상태", "히트맵 테마", "레이아웃", "그리기", "전략", "유사 패턴", "매매 복기 메모"];

const settings = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const bundleInput = (page: Page) => settings(page).getByLabel("셋업 묶음 파일 선택");
const overlapBundle = Buffer.from(
  JSON.stringify({
    version: 1,
    documents: [{ kind: "watchlists", id: "main", revision: 99, deleted: false, body: { lists: [{ id: "wl-new", name: "새 목록", symbols: ["005930"], groups: [] }] } }],
  }),
  "utf8",
);

async function seedAndOpen(page: Page, scenario: Parameters<Parameters<typeof test>[2]>[0]["scenario"]) {
  scenario.publicMode.enable(SESSION);
  scenario.documents.saveWatchlists({ revision: 50, lists: [{ id: "wl-keep", name: "유지 목록", symbols: ["035420"], groups: [] }] });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function openDataTab(page: Page) {
  await openSystemSettings(page);
  await settings(page).getByRole("tab", { name: "데이터" }).click();
  await expect(settings(page).getByTestId("setup-bundle-section")).toBeVisible();
}

test("데이터 탭은 담기는 종류를 보이고, 파일을 받으면 종류별 건수와 합계가 채워진다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedAndOpen(page, scenario);
  await openDataTab(page);

  const kinds = settings(page).getByRole("list", { name: "담기는 종류" });
  await expect(kinds.getByRole("listitem")).toHaveText(KIND_NAMES);
  await expect(settings(page).getByRole("button", { name: "파일 받기" })).toBeVisible();
  await expect(settings(page).getByRole("button", { name: "파일 고르기" })).toBeVisible();

  const download = page.waitForEvent("download");
  await settings(page).getByRole("button", { name: "파일 받기" }).click();
  await download;
  await expect(kinds.getByRole("listitem").first()).toHaveText(/관심종목\s*1/);
  await expect(settings(page).getByText(/파일로 내보냈습니다/)).toBeVisible();
});

test("가져오기 상세는 종류 표와 아래쪽 취소·가져오기를 보이고 취소하면 데이터 탭으로 돌아온다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedAndOpen(page, scenario);
  await openDataTab(page);
  await bundleInput(page).setInputFiles({ name: "overlap.json", mimeType: "application/json", buffer: overlapBundle });

  const preview = settings(page).getByTestId("setup-bundle-preview");
  await expect(preview.getByRole("columnheader")).toHaveText(["종류", "묶음", "겹침", "겹치면"]);
  const row = preview.locator('[data-bundle-kind="watchlists"]');
  await expect(row.getByRole("radio", { name: "건너뛰기" })).toHaveAttribute("aria-checked", "true");

  const dialogBox = (await settings(page).boundingBox())!;
  const foot = settings(page).locator(".data-import-foot");
  const footBox = (await foot.boundingBox())!;
  expect(Math.abs(footBox.y + footBox.height - (dialogBox.y + dialogBox.height))).toBeLessThanOrEqual(1);
  await expect(foot.getByRole("button", { name: "취소" })).toBeVisible();
  await expect(foot.getByRole("button", { name: "가져오기", exact: true })).toBeEnabled();

  await foot.getByRole("button", { name: "취소" }).click();
  await expect(settings(page).getByRole("tab", { name: "데이터" })).toHaveAttribute("aria-selected", "true");
  await expect(settings(page).getByRole("button", { name: "파일 고르기" })).toBeFocused();
});

test("가져오는 중에 화면을 떠나도 쓰기는 끝까지 가고 데이터 탭에서 결과를 다시 볼 수 있다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedAndOpen(page, scenario);
  await openDataTab(page);
  await bundleInput(page).setInputFiles({ name: "overlap.json", mimeType: "application/json", buffer: overlapBundle });
  const preview = settings(page).getByTestId("setup-bundle-preview");
  await preview.locator('[data-bundle-kind="watchlists"]').getByRole("radio", { name: "덮어쓰기" }).click();

  const held = scenario.hold((url) => url.pathname === "/v1/documents/watchlists/main");
  await settings(page).getByRole("button", { name: "가져오기", exact: true }).click();
  await expect(settings(page).getByRole("button", { name: "가져오는 중…" })).toBeDisabled();

  await page.keyboard.press("Escape");
  await expect(settings(page).getByRole("tab", { name: "데이터" })).toHaveAttribute("aria-selected", "true");
  await expect(settings(page).getByText("overlap.json을 가져오는 중입니다.")).toBeVisible();
  await expect(settings(page).getByRole("button", { name: "파일 고르기" })).toBeDisabled();
  await expect(bundleInput(page)).toBeDisabled();

  held.reply({ body: { kind: "watchlists", id: "main", version: 51, deleted: false, body: { lists: [] }, updatedAtMs: 0 } });
  await expect(settings(page).getByText("overlap.json 가져오기를 마쳤습니다.")).toBeVisible();
  await settings(page).getByRole("button", { name: "결과 보기" }).click();
  await expect(settings(page).getByTestId("setup-bundle-result")).toBeVisible();
});

test.describe("휴대폰 폭", () => {
  test.use(PHONE);

  test("데이터 탭과 가져오기 상세가 가로로 넘치지 않고 누르는 곳이 44px 이상이다", async ({ page, scenario }) => {
    scenario.publicMode.enable(SESSION);
    scenario.documents.saveWatchlists({ revision: 50, lists: [{ id: "wl-keep", name: "유지 목록", symbols: ["035420"], groups: [] }] });
    await page.goto("/market");
    await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
    await page.getByRole("navigation", { name: "휴대폰 탭" }).locator("[data-phone-tab='me']").click();
    await page.locator("[data-phone-pane='me']").getByRole("button", { name: "계정 설정", exact: true }).click();
    await settings(page).getByRole("button", { name: "시스템 설정 목록으로" }).click();
    await settings(page).getByRole("tab", { name: "데이터" }).click();
    await expect(settings(page).getByTestId("setup-bundle-section")).toBeVisible();
    await expectNoHorizontalScroll(page);
    for (const name of ["파일 받기", "파일 고르기"]) expect((await settings(page).getByRole("button", { name }).boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await bundleInput(page).setInputFiles({ name: "overlap.json", mimeType: "application/json", buffer: overlapBundle });
    await expect(settings(page).getByTestId("setup-bundle-preview")).toBeVisible();
    await expectNoHorizontalScroll(page);
    for (const name of ["취소", "가져오기"]) expect((await settings(page).locator(".data-import-foot").getByRole("button", { name, exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const segment = settings(page).getByRole("radio", { name: "덮어쓰기" });
    expect((await segment.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await settings(page).locator(".data-import-foot").getByRole("button", { name: "취소" }).click();
    const longId = `layout-${"y".repeat(60)}`;
    const layout = { id: longId, name: "L", sync: { crosshair: false, scroll: false, crosshairScope: "all" }, windows: [], placement: { v: 1, dock: null, canvas: null }, revision: 5 };
    await page.route(`**/${longId}`, (route) => (route.request().method() === "PUT" ? route.fulfill({ status: 500, json: { error: "internal" } }) : route.fallback()));
    await bundleInput(page).setInputFiles({ name: "long.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ version: 1, documents: [{ kind: "layout", id: longId, revision: 5, deleted: false, body: layout }] }), "utf8") });
    await settings(page).locator(".data-import-foot").getByRole("button", { name: "가져오기", exact: true }).click();
    await expect(settings(page).getByTestId("setup-bundle-result")).toContainText(longId);
    await expectNoHorizontalScroll(page);
    expect(await settings(page).locator(".sys-body").evaluate((body) => body.scrollWidth - body.clientWidth)).toBe(0);
  });
});
