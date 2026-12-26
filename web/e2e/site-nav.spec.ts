import type { Page } from "@playwright/test";
import { CommunityFixture } from "./fixtures/community";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expect, test } from "./harness";

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000, nickname: "시황독자" };

const nav = (page: Page) => page.getByRole("navigation", { name: "상단 메뉴" });
const rail = (page: Page) => page.getByRole("navigation", { name: "옆 막대" });
const communityButton = (page: Page) => nav(page).getByRole("button", { name: /^커뮤니티/ });
const communityMenu = (page: Page) => page.getByRole("menu", { name: "커뮤니티" });

test.use({ viewport: { width: 1440, height: 900 } });

test("시장은 옆 막대 없이 상단 메뉴로 페이지를 옮기고 다른 페이지에는 옆 막대가 있다", async ({ page }) => {
  await page.goto("/");
  await expect(nav(page).getByRole("link")).toHaveText(["시장", "차트", "히트맵", "ETF", "매매 복기", "백테스트"]);
  await expect(nav(page).getByRole("link", { name: "시장" })).toHaveAttribute("aria-current", "page");
  await expect(rail(page)).toHaveCount(0);
  await nav(page).getByRole("link", { name: "히트맵" }).click();
  await expect(page).toHaveURL(/\/heatmap$/);
  await expect(rail(page)).toBeVisible();
  await expect(nav(page)).toHaveCount(0);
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
  await expect(communityMenu(page).getByRole("menuitem", { name: /^채팅/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(communityMenu(page)).toHaveCount(0);
  await expect(communityButton(page)).toBeFocused();
});

test("커뮤니티에서 채팅은 떠 있는 창, 알림은 종 팝오버로 열고 게시판과 요청사항은 페이지로 간다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  void new CommunityFixture(scenario);
  await page.goto("/");
  await communityButton(page).click();
  await expect(communityMenu(page).getByRole("menuitem")).toHaveCount(4);
  await communityMenu(page).getByRole("menuitem", { name: /^채팅/ }).click();
  await expect(page.getByTestId("chat-window")).toBeVisible();
  await expect(communityMenu(page)).toHaveCount(0);

  await communityButton(page).click();
  await communityMenu(page).getByRole("menuitem", { name: /^알림/ }).click();
  await expect(page.getByRole("dialog", { name: "알림", exact: true })).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === "/");

  await communityButton(page).click();
  await communityMenu(page).getByRole("menuitem", { name: /^게시판/ }).click();
  await expect(page).toHaveURL(/\/board$/);
});

test("시장의 계정 메뉴에서 거래소와 화면 색을 바꾸고, 다른 페이지의 계정 메뉴에는 거래소가 없다", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("account-menu-button").click();
  const venue = page.getByRole("menu", { name: "계정 메뉴" }).getByRole("group", { name: "거래소" });
  await expect(venue.getByRole("menuitemradio", { name: "통합" })).toHaveAttribute("aria-checked", "true");
  await venue.getByRole("menuitemradio", { name: "NXT" }).click();
  await expect(venue.getByRole("menuitemradio", { name: "NXT" })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await nav(page).getByRole("link", { name: "히트맵" }).click();
  await expect(rail(page).getByRole("combobox", { name: "거래소" })).toHaveAttribute("data-value", "nxt");
  await page.getByTestId("account-menu-button").click();
  await expect(page.getByRole("menu", { name: "계정 메뉴" })).toBeVisible();
  await expect(venue).toHaveCount(0);
});

test.describe("로그인 전", () => {
  test.beforeEach(({ scenario }) => {
    void new CommunityFixture(scenario, { session: null, posts: [] });
    scenario.publicMode.enable(null);
  });

  const loginDialog = (page: Page) => page.getByRole("dialog", { name: "로그인", exact: true });

  test("같은 메뉴가 보이고, 로그인해야 쓰는 페이지를 누르면 로그인 창이 열리며 로그인 뒤 갈 곳으로 그 페이지를 적는다", async ({ page }) => {
    await page.goto("/");
    await expect(nav(page).locator(".site-nav-item")).toHaveText(["시장", "차트", "히트맵", "ETF", "매매 복기", "백테스트", "커뮤니티"]);
    await expect(nav(page).getByRole("link", { name: "시장" })).toHaveAttribute("aria-current", "page");
    const heatmap = nav(page).getByRole("button", { name: "히트맵" });
    await heatmap.click();
    await expect(loginDialog(page)).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    await heatmap.click();
    await expect(loginDialog(page)).toHaveCount(0);

    await nav(page).getByRole("button", { name: "ETF" }).click();
    await page.route("**/v1/session/google/start", (route) => route.fulfill({ status: 204 }));
    await loginDialog(page).getByRole("button", { name: /Google/ }).click();
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("vv.login-started"))).toBe("/etf");

    await page.goto("/?login=error&reason=cancelled");
    await expect(loginDialog(page)).toBeVisible();
    await loginDialog(page).getByRole("button", { name: /Google/ }).click();
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("vv.login-started"))).toBe("/etf");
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
