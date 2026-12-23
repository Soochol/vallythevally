import type { Page } from "@playwright/test";
import { inkAndFill } from "./contrast";
import { serveBacktest } from "./fixtures/backtest-data";
import { setupPublicOpsSession } from "./fixtures/operator/opsData";
import { cell, desktopVenueCombo, expect, test, withFirstChart, type Scenario } from "./harness";
import { maximizeWindow } from "./window-grab";
import { PHONE } from "./phone";
import { accountMenuButton, openSystemSettings } from "./system-menu";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] } as const;
const PAGES = [["시장 종합", "/market"], ["히트맵", "/heatmap"], ["ETF", "/etf"], ["매매 복기", "/journal"]] as const;

const rail = (page: Page) => page.getByRole("navigation", { name: "옆 막대" });
const railLink = (page: Page, name: string) => rail(page).getByRole("link", { name, exact: true });
const workspace = (page: Page) => page.getByRole("main", { name: "작업 영역" });
const brand = (page: Page) => page.getByRole("link", { name: "tikk", exact: true });
const landing = (page: Page) => page.getByTestId("landing");
const loggedInHome = (page: Page) => page.getByTestId("logged-in-home");
const barRequests = (scenario: Scenario) => scenario.requests.filter((r) => new URL(r.url()).pathname === "/api/bars").length;
const clickDisclosureOf = async (page: Page, code: string) => {
  await page.getByRole("navigation", { name: "보기" }).getByRole("button", { name: "공시", exact: true }).click();
  const disclosures = page.getByRole("region", { name: "주요 공시", exact: true });
  await disclosures.scrollIntoViewIfNeeded();
  await disclosures.locator(`.mk-disc-item[data-code="${code}"] button`).first().click();
};
const unsubscribes = (scenario: Scenario) => scenario.live.messages.filter((m) => m.type === "unsubscribe").length;

test("옆 막대로 홈을 포함한 페이지를 오가고 지금 페이지가 옆 막대에 표시된다", async ({ page }) => {
  await page.goto("/home");
  await expect(loggedInHome(page)).toBeVisible();
  await expect(page.locator(".site-nav")).toHaveCount(0);
  await expect(rail(page)).toBeVisible();
  await expect(railLink(page, "홈")).toHaveAttribute("aria-current", "page");
  await expect(rail(page).locator("[aria-current=page]")).toHaveCount(1);

  await railLink(page, "시장 종합").click();
  await expect(page).toHaveURL(/\/market$/);
  await expect(rail(page)).toBeVisible();
  await expect(railLink(page, "시장 종합")).toHaveAttribute("aria-current", "page");
  await expect(rail(page).locator("[aria-current=page]")).toHaveCount(1);
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
  await expect(workspace(page)).toBeHidden();
  for (const [label, path] of PAGES.slice(1)) {
    await railLink(page, label).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole("main", { name: label, exact: true })).toBeVisible();
    await expect(railLink(page, label)).toHaveAttribute("aria-current", "page");
    await expect(rail(page).locator("[aria-current=page]")).toHaveCount(1);
    await expect(workspace(page)).toBeHidden();
  }
  await railLink(page, "차트").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(workspace(page)).toBeVisible();
  await expect(rail(page)).toBeVisible();
  await expect(railLink(page, "차트")).toHaveAttribute("aria-current", "page");
  await expect(rail(page).locator("[aria-current=page]")).toHaveCount(1);
  await expect(rail(page).getByRole("button", { name: "화이트 모드로 바꾸기" })).toBeVisible();
  await expect(rail(page).getByRole("combobox", { name: "거래소", exact: true })).toBeVisible();

  await railLink(page, "홈").click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(loggedInHome(page)).toBeVisible();
  await expect(railLink(page, "홈")).toHaveAttribute("aria-current", "page");
  await expect(rail(page).locator("[aria-current=page]")).toHaveCount(1);
});

async function railItemLabelsInOrder(page: Page): Promise<string[]> {
  const items = await rail(page).locator("a, button").evaluateAll((elements) =>
    elements.map((el) => {
      const ariaLabel = el.getAttribute("aria-label") ?? "";
      const role = el.getAttribute("role") ?? "";
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
      return {
        y: el.getBoundingClientRect().y,
        ariaLabel,
        role,
        text,
      };
    }),
  );
  for (let i = 1; i < items.length; i += 1) {
    expect(items[i]!.y).toBeGreaterThan(items[i - 1]!.y);
  }
  const last = items.at(-1)!;
  expect(last.ariaLabel).toMatch(/모드로 바꾸기$/);
  return items.map((item) => {
    if (/모드로 바꾸기$/.test(item.ariaLabel)) return "색상";
    if (item.role === "combobox") return item.ariaLabel;
    return item.text.replace(/\s*\d+\+?$/, "");
  });
}

test("1440×900에서 모든 데스크톱 페이지에 옆 막대가 보인다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/home");
  await expect(loggedInHome(page)).toBeVisible();
  await expect(rail(page)).toBeVisible();

  const targets = [
    ["차트", "/", "작업 영역"],
    ["시장 종합", "/market", "시장 종합"],
    ["히트맵", "/heatmap", "히트맵"],
    ["ETF", "/etf", "ETF"],
    ["매매 복기", "/journal", "매매 복기"],
    ["백테스트", "/backtest", "백테스트"],
  ] as const;

  for (const [label, path, mainName] of targets) {
    await railLink(page, label).click();
    await expect(page).toHaveURL(new RegExp(`${path === "/" ? "\\/" : path}$`));
    await expect(page.getByRole("main", { name: mainName, exact: true })).toBeVisible();
    await expect(rail(page)).toBeVisible();
  }

  await page.goto("/board");
  await expect(page.getByRole("main", { name: "게시판", exact: true })).toBeVisible();
  await expect(rail(page)).toBeVisible();
});

test("옆 막대는 아이콘만 보이고 이름은 마우스를 올리거나 키보드로 옮기면 왼쪽에 나온다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(rail(page)).toBeVisible();
  expect((await rail(page).boundingBox())!.width).toBe(40);
  const tip = page.getByRole("tooltip");
  await expect(tip).toHaveCount(0);

  const etf = railLink(page, "ETF");
  await etf.hover();
  await expect(tip).toHaveText("ETF");
  const etfBox = (await etf.boundingBox())!;
  const tipBox = (await tip.boundingBox())!;
  expect(tipBox.x + tipBox.width).toBeLessThanOrEqual(etfBox.x);
  expect(Math.abs(tipBox.y + tipBox.height / 2 - (etfBox.y + etfBox.height / 2))).toBeLessThanOrEqual(1);

  await rail(page).getByRole("button", { name: /^소식/ }).hover();
  await expect(tip).toHaveText("소식");

  await page.goto("/market");
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
  await page.mouse.move(400, 400);
  await expect(tip).toHaveCount(0);
  await railLink(page, "홈").focus();
  await page.keyboard.press("Tab");
  await expect(railLink(page, "차트")).toBeFocused();
  await expect(tip).toHaveText("차트");
});

test("게시판 페이지에서는 옆 막대 게시판 항목이 지금 페이지로 표시된다", async ({ page }) => {
  await page.goto("/board");
  await expect(page.getByRole("main", { name: "게시판", exact: true })).toBeVisible();
  await expect(rail(page).locator("[aria-current=page]")).toHaveCount(1);
  await expect(rail(page).getByRole("link", { name: /^게시판/ })).toHaveAttribute("aria-current", "page");
});

test("게시판을 옆 판으로 연 채 게시판 페이지로 가면 판이 닫히고 게시판 항목은 목록을 연다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/market");
  const board = rail(page).getByRole("button", { name: /^게시판/ });
  await board.click();
  await expect(board).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/\/market$/);
  const panel = page.getByTestId("comm-panel");
  await expect(panel).toBeVisible();

  await panel.getByRole("button", { name: "게시판 페이지로", exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(panel).toHaveCount(0);

  await rail(page).getByRole("link", { name: /^게시판/ }).click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(panel).toHaveCount(0);

  await rail(page).getByRole("button", { name: /^소식/ }).click();
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/\/board$/);
});

test("비운영자 옆 막대 항목은 정해진 순서대로 위에서 아래로 놓인다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(rail(page)).toBeVisible();
  expect(await railItemLabelsInOrder(page)).toEqual([
    "홈",
    "차트",
    "시장 종합",
    "히트맵",
    "ETF",
    "매매 복기",
    "백테스트",
    "채팅",
    "소식",
    "게시판",
    "거래소",
    "색상",
  ]);
});

test("운영자 옆 막대 항목은 백테스트 뒤에 운영이 붙는다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(rail(page)).toBeVisible();
  expect(await railItemLabelsInOrder(page)).toEqual([
    "홈",
    "차트",
    "시장 종합",
    "히트맵",
    "ETF",
    "매매 복기",
    "백테스트",
    "운영",
    "채팅",
    "소식",
    "게시판",
    "요청사항",
    "거래소",
    "색상",
  ]);
});

test("홈과 시장 종합을 오갈 때 옆 막대 모든 항목의 세로 위치가 0px 차이로 같다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const itemYs = () =>
    rail(page)
      .locator("a, button")
      .evaluateAll((elements) => elements.map((el) => Math.round(el.getBoundingClientRect().y)));

  await page.goto("/home");
  await expect(loggedInHome(page)).toBeVisible();
  const homeYs = await itemYs();

  await railLink(page, "시장 종합").click();
  await expect(page).toHaveURL(/\/market$/);
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
  const marketYs = await itemYs();

  expect(marketYs).toEqual(homeYs);
});

test("1366×768에서 비운영자 옆 막대는 스크롤 없이 모두 들어오고 운영자 옆 막대는 모든 항목에 닿는다", async ({ page, browser, scenario }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  for (const routePath of ["/home", "/"]) {
    await page.goto(routePath);
    await expect(rail(page)).toBeVisible();
    const fit = await rail(page).evaluate((el) => {
      const box = el.getBoundingClientRect();
      const items = Array.from(el.querySelectorAll("a, button")).map((item) => {
        const rect = item.getBoundingClientRect();
        return rect.top >= box.top - 0.5 && rect.bottom <= box.bottom + 0.5;
      });
      return {
        noScroll: el.scrollHeight <= el.clientHeight,
        allInside: items.every(Boolean),
        count: items.length,
      };
    });
    expect(fit.noScroll).toBe(true);
    expect(fit.allInside).toBe(true);
    expect(fit.count).toBeGreaterThan(0);
  }

  setupPublicOpsSession(scenario, { roles: ["operator"] });
  const opContext = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  try {
    await scenario.install(opContext);
    const opPage = await opContext.newPage();
    for (const routePath of ["/home", "/"]) {
      await opPage.goto(routePath);
      const opRail = rail(opPage);
      await expect(opRail).toBeVisible();
      const items = opRail.locator("a, button");
      const count = await items.count();
      expect(count).toBeGreaterThan(0);
      const railBox = (await opRail.boundingBox())!;
      for (let i = 0; i < count; i += 1) {
        const item = items.nth(i);
        await item.scrollIntoViewIfNeeded();
        await expect(item).toBeVisible();
        const itemBox = (await item.boundingBox())!;
        expect(itemBox.y).toBeGreaterThanOrEqual(railBox.y - 1);
        expect(itemBox.y + itemBox.height).toBeLessThanOrEqual(railBox.y + railBox.height + 1);
      }
    }
  } finally {
    await opContext.close();
  }
});

test("작업 영역과 시장 종합에서 구분선 수와 하단 채팅·거래소 세로 위치가 같다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(rail(page)).toBeVisible();

  await expect(rail(page).getByRole("separator")).toHaveCount(1);

  const chatButton = rail(page).getByRole("button", { name: /^채팅/ });
  const venueCombo = rail(page).getByRole("combobox", { name: "거래소", exact: true });
  const workspaceChatBox = (await chatButton.boundingBox())!;
  const workspaceVenueBox = (await venueCombo.boundingBox())!;

  await railLink(page, "시장 종합").click();
  await expect(page).toHaveURL(/\/market$/);
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();

  await expect(rail(page).getByRole("separator")).toHaveCount(1);

  const marketChatBox = (await chatButton.boundingBox())!;
  const marketVenueBox = (await venueCombo.boundingBox())!;
  expect(marketChatBox.y).toBe(workspaceChatBox.y);
  expect(marketVenueBox.y).toBe(workspaceVenueBox.y);
});

test("시장 종합 옆 막대에서 채팅은 떠 있는 창을, 소식·게시판은 사이드 시트를 열고 ↗로 /board로 이동한다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/market");
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();

  const chatButton = rail(page).getByRole("button", { name: /^채팅/ });
  const newsButton = rail(page).getByRole("button", { name: /^소식/ });
  const boardButton = rail(page).getByRole("button", { name: /^게시판/ });
  const panel = page.getByTestId("comm-panel");
  const chatWindow = page.getByTestId("chat-window");

  await chatButton.click();
  await expect(chatWindow).toBeVisible();
  await expect(chatButton).toHaveAttribute("aria-pressed", "true");
  await expect(panel).toHaveCount(0);

  await newsButton.click();
  await expect(newsButton).toHaveAttribute("aria-pressed", "true");
  await expect(chatButton).toHaveAttribute("aria-pressed", "true");
  await expect(chatWindow).toBeVisible();
  await expect(panel).toHaveAttribute("data-panel-kind", "news");

  await boardButton.click();
  await expect(boardButton).toHaveAttribute("aria-pressed", "true");
  await expect(newsButton).toHaveAttribute("aria-pressed", "false");
  await expect(chatButton).toHaveAttribute("aria-pressed", "true");
  await expect(chatWindow).toBeVisible();
  await expect(panel).toHaveAttribute("data-panel-kind", "board");
  await expect(page).toHaveURL(/\/market$/);

  await panel.getByRole("button", { name: "게시판 페이지로", exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(page.getByRole("main", { name: "게시판", exact: true })).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(chatWindow).toBeVisible();

  await chatButton.click();
  await expect(chatWindow).toHaveCount(0);
  await expect(chatButton).toHaveAttribute("aria-pressed", "false");
});

test("아바타 메뉴의 단축키 항목은 시스템 설정의 단축키를 연다", async ({ page }) => {
  await page.goto("/market");
  await accountMenuButton(page).click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "단축키", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settings.getByRole("tab", { name: "단축키" })).toHaveAttribute("aria-selected", "true");
  await expect(settings.getByRole("searchbox", { name: "단축키 찾기" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(page).toHaveURL(/\/market$/);
});

test("아바타 메뉴에서 시스템 설정을 열고 레일에는 설정 단추가 없으며 활성 항목은 가장자리 없이 면과 아이콘 색으로 표시된다", async ({ page }) => {
  await page.goto("/");
  await expect(rail(page).getByRole("button", { name: "시스템 설정", exact: true })).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "차트 도구 막대" }).getByTestId("account-menu-button")).toBeVisible();
  const current = rail(page).getByRole("button", { name: /^소식/ });
  await current.click();
  await expect(current).toHaveAttribute("aria-pressed", "true");
  await expect(current).toHaveCSS("box-shadow", "none");
  const [selected] = await inkAndFill(current);
  const [resting] = await inkAndFill(railLink(page, "시장 종합"));
  expect(selected!.fill).not.toBe(resting!.fill);
  expect(selected!.ink).not.toBe(resting!.ink);
  await openSystemSettings(page);
  await expect(page.getByRole("dialog", { name: "시스템 설정", exact: true })).toBeVisible();
});

test("아바타 메뉴의 색상 모드 항목은 라이트와 다크만 전환한다", async ({ page }) => {
  await page.goto("/");
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", "dark");

  await accountMenuButton(page).click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitemradio", { name: "화이트" }).click();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("vally.theme"))).toBe("editorial-light");

  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitemradio", { name: "다크" }).click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("vally.theme"))).toBe("editorial-dark");
});

test("시장 종합에서 새로 고침해도 그 주소이고, 뒤로 가기로 작업 영역에 돌아온다", async ({ page }) => {
  await page.goto("/");
  await railLink(page, "시장 종합").click();
  await expect(page).toHaveURL(/\/market$/);
  await page.reload();
  await expect(page).toHaveURL(/\/market$/);
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
  await expect(railLink(page, "시장 종합")).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(workspace(page)).toBeVisible();
  await expect(rail(page)).toBeVisible();
});

test("페이지에 갔다 와도 작업 영역 차트는 다시 불러오지 않고 구독도 풀리지 않는다", async ({ page, scenario }) => {
  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => scenario.live.subscriptions().length).toBeGreaterThan(0);
  const bars = barRequests(scenario);
  const released = unsubscribes(scenario);
  const subscriptions = scenario.live.subscriptions().length;
  expect(bars).toBeGreaterThan(0);
  const first = await cell(page).boundingBox();

  await railLink(page, "히트맵").click();
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();
  await railLink(page, "ETF").click();
  await expect(page.getByRole("main", { name: "ETF", exact: true })).toBeVisible();
  await railLink(page, "차트").click();
  await expect(cell(page)).toBeVisible();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  expect(await cell(page).boundingBox()).toEqual(first);
  expect(barRequests(scenario)).toBe(bars);
  expect(unsubscribes(scenario)).toBe(released);
  expect(scenario.live.subscriptions()).toHaveLength(subscriptions);
});

test("다른 페이지에서 누른 키는 숨은 작업 영역에 닿지 않는다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await maximizeWindow(page, "관심종목");
  const restoreButton = page.locator('[data-canvas-window="watchlist"]').getByRole("button", { name: "관심종목 원래 크기로", exact: true });
  await expect(restoreButton).toHaveAttribute("aria-pressed", "true");
  await railLink(page, "시장 종합").click();
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "종목 찾기" }).focus();
  await page.keyboard.press("Escape");
  await railLink(page, "차트").click();
  await expect(workspace(page)).toBeVisible();
  await expect(restoreButton).toHaveAttribute("aria-pressed", "true");
});

test("tikk 로고를 누르면 로그인 홈으로 가고, 홈 구역이 모두 보인다", async ({ page }) => {
  await page.goto("/");
  await expect(cell(page)).toBeVisible();
  await brand(page).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(loggedInHome(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "로그인", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "작업 영역 열기", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "페이지 바로가기" })).toHaveCount(0);
  for (const section of ["hero", "indices", "flow", "ranking", "sectors"]) {
    await expect(loggedInHome(page).locator(`[data-home-section='${section}']`)).toBeVisible();
  }

  await railLink(page, "차트").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(loggedInHome(page)).toHaveCount(0);
  await expect(workspace(page)).toBeVisible();
});

test("홈 오른쪽 위 설정 메뉴에서 단축키와 시스템 설정이 열리고 닫힌다", async ({ page }) => {
  await page.goto("/home");
  await expect(loggedInHome(page)).toBeVisible();
  const header = page.getByRole("toolbar", { name: "사이트 메뉴" });
  const avatar = header.getByTestId("account-menu-button");
  await expect(avatar).toBeVisible();
  const headerBox = (await header.boundingBox())!;
  const avatarBox = (await avatar.boundingBox())!;
  expect(avatarBox.x + avatarBox.width).toBeLessThanOrEqual(headerBox.x + headerBox.width);
  expect(avatarBox.x).toBeGreaterThan(headerBox.x + headerBox.width / 2);

  await avatar.click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "단축키", exact: true }).click();
  const hotkeys = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(hotkeys.getByRole("tab", { name: "단축키" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(hotkeys).toHaveCount(0);

  await avatar.click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "화면 설정" }).click();
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settings).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
});

test("수집 현황판 헤더 오른쪽 끝에 설정 메뉴가 있고 단축키 설정이 열린다", async ({ page, scenario }) => {
  scenario.reply("/api/collector/access", { body: { access: "allowed" } });
  scenario.reply("/api/collector/status", {
    body: {
      judgment: "healthy",
      status: {
        date: 20261109,
        phase: "collecting",
        today: { planned_stocks: 2600, receiving_stocks: 2380, register_failed_batches: 0, disconnected_stocks: 0, handed_off_stocks: 0, excluded_stocks: 0 },
        keys: [],
        universe_changes: { added: [], removed: [], renamed: [], halt_started: [], halt_lifted: [] },
        observation_day: { verdict: "observed", reasons: ["평일"] },
        alerts: [],
      },
      sent_at: "2026-11-09T10:00:00+09:00",
      received_at: Math.floor(scenario.now / 1000),
    },
  });
  scenario.reply("/api/collector/coverage", { body: { sent_at: "2026-11-09T10:00:00+09:00", days: [] } });
  scenario.reply("/api/collector/disk", { body: { sent_at: "2026-11-09T10:00:00+09:00", disk: { filesystem: { free_bytes: 800 * 1024 ** 3, total_bytes: 2048 * 1024 ** 3 }, raw: [], store: [] } } });
  await page.goto("/collector");
  const header = page.locator("main header");
  await expect(header.getByRole("heading", { name: "수집 현황판" })).toBeVisible();
  const avatar = header.getByTestId("account-menu-button");
  await expect(avatar).toBeVisible();
  const headerBox = (await header.boundingBox())!;
  const avatarBox = (await avatar.boundingBox())!;
  expect(headerBox.x + headerBox.width - (avatarBox.x + avatarBox.width)).toBeLessThanOrEqual(8);

  await avatar.click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "단축키", exact: true }).click();
  const hotkeys = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(hotkeys.getByRole("tab", { name: "단축키" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(hotkeys).toHaveCount(0);
});

test("페이지의 로고도 로그인 홈으로 가고, 업종 지도 더 보기로 히트맵에 간다", async ({ page }) => {
  await page.goto("/etf");
  await brand(page).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(loggedInHome(page)).toBeVisible();
  await loggedInHome(page).locator("[data-home-section='sectors'] a.home-more-link").click();
  await expect(page).toHaveURL(/\/heatmap$/);
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();
});

test("로그아웃 상태의 데스크톱은 어느 주소로 와도 /home으로 보내고 옆 막대와 랜딩 없이 로그인 단추를 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await page.goto("/etf");
  await expect(page).toHaveURL(/\/home$/);
  await expect(loggedInHome(page)).toBeVisible();
  await expect(landing(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "로그인", exact: true })).toBeVisible();
  await expect(rail(page)).toHaveCount(0);
  await page.goto("/home");
  await expect(page).toHaveURL(/\/home$/);
  await expect(loggedInHome(page)).toBeVisible();
  await expect(landing(page)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "페이지 바로가기" })).toHaveCount(0);
});

test("모르는 주소와 제거된 /replay 주소는 작업 영역으로 돌아간다", async ({ page }) => {
  await page.goto("/nowhere");
  await expect(page).toHaveURL(/\/$/);
  await expect(workspace(page)).toBeVisible();
  await page.goto("/replay");
  await expect(page).toHaveURL(/\/$/);
  await expect(workspace(page)).toBeVisible();
});

test.describe("종목 보내기", () => {
  test.beforeEach(({ scenario }) => {
    const layout = scenario.documents.layout();
    const second = { id: "cell-1", link: "b", kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS } as const;
    scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: [...withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined" }), second] });
  });

  test("마지막으로 선택한 연동 색의 차트에 종목이 열리고 새로고침 뒤에도 유지된다", async ({ page }) => {
    await page.goto("/");
    await cell(page, 2).click();
    await railLink(page, "시장 종합").click();
    await expect(page.getByRole("button", { name: /^보낼 연동 색/ })).toHaveCount(0);
    await page.reload();
    await clickDisclosureOf(page, "196170");
    await expect(page).toHaveURL(/\/$/);
    await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: 알테오젠/);
    await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자/);
    await page.goBack();
    await expect(page).toHaveURL(/\/market(\?[^#]*view=disclosures[^#]*)?$/);
  });

  test("마지막으로 기억된 연동 색의 차트가 레이아웃에 없으면 활성 차트에 열린다", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("vally.lastUsedLink", "c"));
    await page.goto("/market");
    await expect(page.getByRole("button", { name: /^보낼 연동 색/ })).toHaveCount(0);
    await clickDisclosureOf(page, "196170");
    await expect(page).toHaveURL(/\/$/);
    await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 알테오젠/);
    await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: SK하이닉스/);
  });
});

test.describe("390×844", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("세로 메뉴는 없고 사이트 머리와 메뉴로 페이지와 홈을 오간다", async ({ page }) => {
    await page.goto("/market");
    await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
    await expect(rail(page)).toBeHidden();
    const header = page.getByTestId("phone-site-header");
    await expect(header).toBeVisible();
    await header.getByTestId("phone-menu-button").click();
    const menuSheet = page.getByTestId("phone-menu-sheet");
    await expect(menuSheet.locator("[data-phone-menu-item='market']")).toHaveAttribute("aria-current", "page");
    await menuSheet.getByRole("button", { name: "홈", exact: true }).click();
    await expect(page).toHaveURL(/\/\?screen=home$/);
    await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  });
});

const themeToggle = (page: Page) => rail(page).getByRole("button", { name: /모드로 바꾸기$/ });
const storedTheme = (page: Page) => page.evaluate(() => localStorage.getItem("vally.theme"));

test("레일 맨 아래 버튼은 바뀔 모드를 보이고 누르면 화면 색을 바꿔 새로 고침 뒤에도 지킨다", async ({ page }) => {
  await page.goto("/");
  const html = page.locator("html");
  await expect(themeToggle(page)).toHaveText("화이트");
  await expect(themeToggle(page)).toHaveAccessibleName("화이트 모드로 바꾸기");
  await themeToggle(page).click();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(themeToggle(page)).toHaveText("다크");
  await expect(themeToggle(page)).toHaveAccessibleName("다크 모드로 바꾸기");
  await expect.poll(() => storedTheme(page)).toBe("editorial-light");
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(themeToggle(page)).toHaveText("다크");
  await themeToggle(page).click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => storedTheme(page)).toBe("editorial-dark");
});

test("레일 버튼과 계정 메뉴와 시스템 설정의 색상 모드가 서로 따라 바뀐다", async ({ page }) => {
  await page.goto("/");
  const menuItem = (name: string) => page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitemradio", { name });
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  const setting = (name: string) => settings.getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio", { name, exact: true });

  await themeToggle(page).click();
  await accountMenuButton(page).click();
  await expect(menuItem("화이트")).toHaveAttribute("aria-checked", "true");
  await menuItem("다크").click();
  await expect(themeToggle(page)).toHaveText("화이트");
  await page.keyboard.press("Escape");

  await openSystemSettings(page);
  await settings.getByRole("tab", { name: /^화면/ }).click();
  await expect(setting("다크")).toHaveAttribute("aria-checked", "true");
  await setting("화이트").click();
  await expect(rail(page).locator(".page-rail-theme")).toHaveText("다크");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);

  await accountMenuButton(page).click();
  await expect(menuItem("화이트")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await themeToggle(page).click();
  await openSystemSettings(page);
  await settings.getByRole("tab", { name: /^화면/ }).click();
  await expect(setting("다크")).toHaveAttribute("aria-checked", "true");
});

test("색상 모드 버튼은 차트 옆 막대에서 거래소 아래 맨 끝에 36px로 있고 겹치지 않는다", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(themeToggle(page)).toBeVisible();
  const button = (await themeToggle(page).boundingBox())!;
  const venue = (await desktopVenueCombo(page).boundingBox())!;
  const frame = (await rail(page).boundingBox())!;
  expect(button.height).toBe(36);
  expect(button.y).toBeGreaterThanOrEqual(venue.y + venue.height);
  expect(frame.y + frame.height - (button.y + button.height)).toBe(4);
});

test("색상 모드 버튼은 키보드 초점을 받고 Enter와 Space로 바뀐다", async ({ page }) => {
  await page.goto("/");
  const html = page.locator("html");
  await themeToggle(page).focus();
  await expect(themeToggle(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(themeToggle(page)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(html).toHaveAttribute("data-theme", "dark");
});

test.describe("휴대폰 폭", () => {
  test.use(PHONE);

  test("색상 모드 버튼이 보이지 않는다", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("phone-site-header")).toBeVisible();
    await expect(page.locator(".page-rail-theme")).toHaveCount(0);
  });
});
