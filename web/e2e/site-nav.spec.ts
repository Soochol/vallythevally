import type { Page } from "@playwright/test";
import { CommunityFixture } from "./fixtures/community";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expect, test } from "./harness";
import { accountPopover } from "./system-menu";

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000, nickname: "시황독자" };

const nav = (page: Page) => page.getByRole("navigation", { name: "상단 메뉴" });
const rail = (page: Page) => page.getByRole("navigation", { name: "옆 막대" });
const communityButton = (page: Page) => nav(page).getByRole("button", { name: /^커뮤니티/ });
const communityMenu = (page: Page) => page.getByRole("menu", { name: "커뮤니티" });

test.use({ viewport: { width: 1440, height: 900 } });

const menuButton = (page: Page, name: string) => nav(page).getByRole("button", { name, exact: true });
const menu = (page: Page, name: string) => page.getByRole("menu", { name, exact: true });

test("시장에는 네 묶음의 상단 메뉴와 옆 막대가 함께 있고 다른 페이지에는 옆 막대만 있다", async ({ page }) => {
  await page.goto("/");
  await expect(nav(page).locator(".site-nav-item")).toHaveText(["시장", "차트", "매매", "커뮤니티"]);
  await expect(rail(page)).toBeVisible();
  await menuButton(page, "시장").click();
  await expect(menu(page, "시장").getByRole("group", { name: "페이지" }).getByRole("menuitem")).toHaveText(["시장", "시황", "캘린더", "히트맵", "ETF"]);
  await menu(page, "시장").getByRole("menuitem", { name: "히트맵" }).click();
  await expect(page).toHaveURL(/\/heatmap$/);
  await expect(rail(page)).toBeVisible();
  await expect(nav(page)).toHaveCount(0);
});

test("시장 메뉴의 구획을 누르면 그 구획으로 내려간다", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("[data-section='ranking']")).toBeAttached();
  await menuButton(page, "시장").click();
  await menu(page, "시장").getByRole("group", { name: "시장 구획" }).getByRole("menuitem", { name: "종목 순위" }).click();
  await expect(menu(page, "시장")).toHaveCount(0);
  await expect(page.locator("[data-section='ranking']")).toBeInViewport();
  await expect(page).toHaveURL((url) => url.pathname === "/");
});

test("매매 메뉴에서 수익 현황을 바로 연다", async ({ page }) => {
  await page.goto("/");
  await menuButton(page, "매매").click();
  await expect(menu(page, "매매").getByRole("menuitem")).toHaveText(["매매 복기", "복기 분석", "수익 현황", "백테스트"]);
  await menu(page, "매매").getByRole("menuitem", { name: "수익 현황" }).click();
  await expect(page).toHaveURL(/\/journal\/analytics$/);
});

for (const width of [1024, 1280, 1440] as const) {
  test(`${width}px에서 상단 막대의 조각이 서로 겹치거나 화면을 넘지 않는다`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/?view=ranking");
    await expect(nav(page)).toBeVisible();
    if (width > 1024) await expect(page.getByTestId("topbar-index")).toBeVisible();
    const boxes = await page.locator(".page-topbar :is(.app-brand, .site-nav, .page-topbar-slot, .shell-search, .topbar-clock, .acct-menu-anchor)").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()).filter(({ width }) => width > 0).map(({ left, right }) => ({ left, right })));
    expect(boxes.length).toBeGreaterThanOrEqual(5);
    for (const [index, box] of boxes.entries()) {
      expect(box.right).toBeLessThanOrEqual(width);
      if (index > 0) expect(box.left).toBeGreaterThanOrEqual(boxes[index - 1]!.right);
    }
  });
}

test("메뉴는 로고 옆에, 종목 찾기는 시계 앞에 있고 지수 이름은 메뉴에서 떨어져 있다", async ({ page }) => {
  await page.goto("/");
  const brand = (await page.locator(".page-topbar .app-brand").boundingBox())!;
  const menu = (await nav(page).boundingBox())!;
  const find = (await page.locator(".page-topbar .shell-search").boundingBox())!;
  const clock = (await page.getByTestId("topbar-clock").boundingBox())!;
  const indexName = (await page.locator(".rv-market-name").first().boundingBox())!;
  expect(menu.x - (brand.x + brand.width)).toBeLessThanOrEqual(16);
  expect(clock.x - (find.x + find.width)).toBeLessThanOrEqual(8);
  expect(find.x).toBeGreaterThan(menu.x + menu.width);
  expect(indexName.y - (menu.y + menu.height)).toBeGreaterThanOrEqual(48);
});

test("커뮤니티는 마우스를 올리면 열리고 벗어나면 닫히며, 누르면 화살표로 고르고 Esc로 닫는다", async ({ page }) => {
  await page.goto("/");
  await communityButton(page).hover();
  await expect(communityMenu(page)).toBeVisible();
  await page.mouse.move(400, 700);
  await expect(communityMenu(page)).toHaveCount(0);

  await communityButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(communityMenu(page)).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.press("Home");
  await expect(communityMenu(page).getByRole("menuitem", { name: /^게시판/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(communityMenu(page)).toHaveCount(0);
  await expect(communityButton(page)).toBeFocused();
});

test("커뮤니티에서 채팅은 떠 있는 창으로 열고 게시판과 요청사항은 페이지로 간다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  void new CommunityFixture(scenario);
  await page.goto("/");
  await communityButton(page).click();
  await expect(communityMenu(page).getByRole("menuitem")).toHaveText(["게시판", "요청사항", "채팅"]);
  await communityMenu(page).getByRole("menuitem", { name: /^채팅/ }).click();
  await expect(page.getByTestId("chat-window")).toBeVisible();
  await expect(communityMenu(page)).toHaveCount(0);

  await communityButton(page).click();
  await communityMenu(page).getByRole("menuitem", { name: /^게시판/ }).click();
  await expect(page).toHaveURL(/\/board$/);
});

test("시장에서도 옆 막대로 거래소를 바꾸고 계정 메뉴에는 거래소가 없다", async ({ page }) => {
  await page.goto("/");
  const venue = rail(page).getByRole("combobox", { name: "거래소" });
  await venue.click();
  await page.getByRole("menuitemradio", { name: "NXT" }).click();
  await expect(venue).toHaveAttribute("data-value", "nxt");
  await page.getByTestId("account-menu-button").click();
  await expect(accountPopover(page)).toBeVisible();
  await expect(accountPopover(page).getByRole("group", { name: "거래소" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await rail(page).getByRole("link", { name: "히트맵" }).click();
  await expect(venue).toHaveAttribute("data-value", "nxt");
});

test.describe("로그인 전", () => {
  test.beforeEach(({ scenario }) => {
    void new CommunityFixture(scenario, { session: null, posts: [] });
    scenario.publicMode.enable(null);
  });

  test("차트가 열린 서버에서는 시장·차트·캘린더만 보이고 시장 메뉴에는 보이는 구획만 있다", async ({ page, scenario }) => {
    scenario.publicMode.visitorAccess = "charts";
    await page.goto("/");
    await expect(nav(page).locator(".site-nav-item")).toHaveText(["시장", "차트"]);
    await expect(rail(page).getByRole("link")).toHaveText(["시장", "차트", "캘린더"]);
    await expect(rail(page).getByRole("button", { name: /^채팅/ })).toHaveCount(0);
    await expect(page.locator("[data-section='funds']")).toBeAttached();
    await menuButton(page, "시장").click();
    await expect(menu(page, "시장").getByRole("menuitem")).toHaveText(["시장", "캘린더", "돈의 흐름", "등락 분포", "오늘의 테마", "종목 순위", "ETF 자금과 고래 체결"]);
  });

  test("차트가 닫힌 서버에서는 상단 메뉴에 시장만, 옆 막대에 시장과 캘린더만 있다", async ({ page }) => {
    await page.goto("/");
    await expect(rail(page).getByRole("link")).toHaveText(["시장", "캘린더"]);
    await expect(nav(page).locator(".site-nav-item")).toHaveText(["시장"]);
  });

  test("맨 아래로 한 번에 건너뛰어도 작은 지수가 나타나고 맨 위로 돌아오면 사라진다", async ({ page }) => {
    await page.goto("/");
    const stage = page.getByRole("main", { name: "시장", exact: true });
    await expect(stage.locator(".rv-markets")).toBeAttached();
    await stage.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: "instant" }));
    await expect(page.getByTestId("topbar-index")).toBeVisible();
    await stage.evaluate((el) => el.scrollTo({ top: 0, behavior: "instant" }));
    await expect(page.getByTestId("topbar-index")).toHaveCount(0);
  });

  test("휴대폰 폭에는 메뉴를 두지 않는다", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByRole("button", { name: "로그인", exact: true })).toBeVisible();
    await expect(nav(page)).toHaveCount(0);
  });
});
