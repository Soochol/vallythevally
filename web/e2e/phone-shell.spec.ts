import { DEFAULT_LAYOUT_ID, expect, test } from "./harness";
import { emulateSafeArea, expectNoHorizontalScroll, expectSafeAreaRespected, openPhoneMoreItem, openPhoneSearch, PHONE, SAFE_AREA } from "./phone";

test.use(PHONE);

test("홈 머리와 네 탭 줄, 종목 머리가 safe-area 안에 놓이고 탭 단추 높이가 48px 이상이다", async ({ page }) => {
  await page.goto("/");
  await emulateSafeArea(page);
  const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
  const homeHeader = page.locator("[data-phone-pane='home'] .phone-shell-header");
  await expectSafeAreaRespected(page, tabs);
  await expectSafeAreaRespected(page, homeHeader);
  await expectNoHorizontalScroll(page);
  const buttonHeights = await tabs.getByRole("button").evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));
  expect(buttonHeights.length).toBe(4);
  for (const height of buttonHeights) expect(height).toBeGreaterThanOrEqual(48);

  await page.goto("/?screen=stock");
  await emulateSafeArea(page);
  await expectSafeAreaRespected(page, page.getByTestId("phone-stock-header"));
  await expectNoHorizontalScroll(page);
});

test("관심종목 화면이 safe-area 안에 놓인다", async ({ page, scenario }) => {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660"] } : list)),
  });
  await page.goto("/");
  await emulateSafeArea(page);
  await page.getByRole("navigation", { name: "휴대폰 탭" }).locator("[data-phone-tab='watch']").click();
  const watch = page.locator("section[aria-label='관심종목']");
  await expect(watch).toContainText("삼성전자");
  await expectSafeAreaRespected(page, watch);
  await expectNoHorizontalScroll(page);
});

test("스크리너 화면이 safe-area 안에 놓인다", async ({ page }) => {
  await page.goto("/");
  await emulateSafeArea(page);
  await openPhoneMoreItem(page, "스크리너");
  const screener = page.locator("aside[aria-label='스크리너']");
  await expectSafeAreaRespected(page, screener);
  await expectNoHorizontalScroll(page);
});

test("토스트가 탭 줄과 safe-area 위에 놓인다", async ({ page, scenario }) => {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660"] } : list)),
  });
  await page.goto("/");
  await emulateSafeArea(page);
  await page.getByRole("navigation", { name: "휴대폰 탭" }).locator("[data-phone-tab='watch']").click();
  const watch = page.locator("section[aria-label='관심종목']");
  await watch.getByRole("button", { name: "편집" }).click();
  await watch.getByRole("button", { name: "삼성전자 행 동작" }).click();
  await page.getByRole("menu", { name: "삼성전자 행 동작" }).getByRole("menuitem", { name: "관심종목에서 빼기" }).click();
  const toastStack = page.locator(".ui-toast-stack");
  await expectSafeAreaRespected(page, toastStack);
  const toastBottom = await toastStack.evaluate((el) => el.getBoundingClientRect().bottom);
  const tabsTop = await page.getByRole("navigation", { name: "휴대폰 탭" }).evaluate((el) => el.getBoundingClientRect().top);
  expect(toastBottom).toBeLessThanOrEqual(tabsTop);
});

test("검색 시트와 시스템 설정 시트가 safe-area 안에 놓인다", async ({ page }) => {
  await page.goto("/");
  await emulateSafeArea(page);
  await openPhoneSearch(page);
  const searchDialog = page.getByRole("dialog", { name: "종목 검색" });
  await expectSafeAreaRespected(page, searchDialog);
  await page.keyboard.press("Escape");
  await expect(searchDialog).toHaveCount(0);

  await openPhoneMoreItem(page, "증권사 · 계좌");
  const settingsDialog = page.getByRole("dialog", { name: "시스템 설정" });
  await expectSafeAreaRespected(page, settingsDialog);
});

test("복원 중 뼈대와 콘텐츠 페이지가 safe-area 여백을 지킨다", async ({ page, scenario }) => {
  const held = scenario.hold((url, request) => request.method() === "GET" && url.pathname.startsWith("/api/layouts/"));
  await page.goto("/");
  await held.received;
  await emulateSafeArea(page);
  const skeleton = page.locator("[data-shell-skeleton]");
  await expect(skeleton).toBeVisible();
  const padding = await skeleton.evaluate((el) => {
    const s = getComputedStyle(el);
    return { top: parseFloat(s.paddingTop), bottom: parseFloat(s.paddingBottom) };
  });
  expect(padding).toEqual({ top: SAFE_AREA.top, bottom: SAFE_AREA.bottom });
  held.reply({ body: scenario.documents.layout(DEFAULT_LAYOUT_ID) });
  await expect(skeleton).toHaveCount(0);

  await page.goto("/market");
  await emulateSafeArea(page);
  const market = page.getByRole("main", { name: "시장 종합", exact: true });
  await expectSafeAreaRespected(page, market);
});

test("경고 버튼과 저장 실패 띠가 safe-area 안에 놓인다", async ({ page, scenario }) => {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660"] } : list)),
  });
  await page.goto("/");
  await emulateSafeArea(page);
  await page.route("**/api/watchlists", (route) => {
    if (route.request().method() === "PUT") {
      return route.fulfill({ status: 503, json: { error: { code: "internal", message: "저장 실패" } } });
    }
    return route.fallback();
  });
  await page.getByRole("navigation", { name: "휴대폰 탭" }).locator("[data-phone-tab='watch']").click();
  const watch = page.locator("section[aria-label='관심종목']");
  await watch.getByRole("button", { name: "편집" }).click();
  await watch.getByRole("button", { name: "삼성전자 행 동작" }).click();
  await page.getByRole("menu", { name: "삼성전자 행 동작" }).getByRole("menuitem", { name: "관심종목에서 빼기" }).click();
  const alert = watch.getByTestId("shell-alert");
  await expectSafeAreaRespected(page, alert);
  await expectNoHorizontalScroll(page);
  await alert.click();
  await expect(page.getByTestId("shell-alert-panel")).toContainText("바꾼 내용을 저장하지 못했습니다");
  await page.screenshot({ path: "../target/ux-screens/shell-alert-phone.png" });
  await page.keyboard.press("Escape");
  await expectSafeAreaRespected(page, page.getByTestId("phone-save-band"));
});

test("env가 0일 때 전체 폭 하단 탭 줄 치수가 유지되고 굵은 포인터 전역 터치 CSS가 적용된다", async ({ page }) => {
  await page.goto("/?tab=home");
  const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
  await expect(tabs).toBeVisible();
  const geometry = await page.evaluate(() => {
    const nav = document.querySelector("nav[aria-label='휴대폰 탭']")!;
    const activeBtn = nav.querySelector("button[aria-current='page']")!;
    const shell = document.querySelector(".app-shell")!;
    const navRect = nav.getBoundingClientRect();
    const shellStyle = getComputedStyle(shell);
    const btnStyle = getComputedStyle(activeBtn);
    return {
      navWidth: Math.round(navRect.width),
      navHeight: Math.round(navRect.height),
      navBottomGap: Math.round(window.innerHeight - navRect.bottom),
      activeBorderTopWidth: parseFloat(btnStyle.borderTopWidth),
      activeFontWeight: Number(btnStyle.fontWeight),
      shellPaddingTop: parseFloat(shellStyle.paddingTop),
      touchAction: btnStyle.touchAction,
      overscrollY: shellStyle.overscrollBehaviorY,
      viewportContent: document.querySelector("meta[name='viewport']")?.getAttribute("content") ?? "",
    };
  });
  expect(geometry.navWidth).toBe(390);
  expect(geometry.navHeight).toBeGreaterThanOrEqual(56);
  expect(geometry.navBottomGap).toBe(0);
  expect(geometry.activeBorderTopWidth).toBe(0);
  expect(geometry.activeFontWeight).toBe(600);
  expect(geometry.shellPaddingTop).toBe(0);
  expect(geometry.touchAction).toBe("manipulation");
  expect(geometry.overscrollY).toBe("none");
  expect(geometry.viewportContent).toContain("viewport-fit=cover");
  expect(geometry.viewportContent).toContain("interactive-widget=resizes-content");
});
