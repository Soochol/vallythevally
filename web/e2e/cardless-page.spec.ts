import type { Page } from "@playwright/test";
import { serveMarketRankings } from "./fixtures/market-data";
import { main, section } from "./fixtures/market-page";
import { DEFAULT_LAYOUT_ID, expect, test } from "./harness";
import { CLOCK, useLook } from "./ui-audit-data";

test.use({ viewport: { width: 1440, height: 900 }, clockStart: CLOCK });

const THEMES = [
  { theme: "editorial-dark", shared: "rgb(15, 18, 21)", home: "rgb(10, 11, 13)", window: "rgb(21, 24, 28)", find: "rgb(38, 43, 50)" },
  { theme: "editorial-light", shared: "rgb(249, 250, 251)", home: "rgb(240, 242, 245)", window: "rgb(255, 255, 255)", find: "rgb(230, 233, 237)" },
] as const;
const FRAME_SURFACES = [".app-shell", ".desktop-topbar", ".page-rail"] as const;
const CARD_BOXES = ".mk-card, .mk-mcol, .mk-quad-col, .mk-dt, .mk-disc-list";

const backgroundOf = (page: Page, selector: string) => page.locator(selector).first().evaluate((element) => getComputedStyle(element).backgroundColor);

async function expectSurfaces(page: Page, selectors: readonly string[], color: string): Promise<void> {
  for (const selector of selectors) await expect.poll(() => backgroundOf(page, selector), selector).toBe(color);
}

async function openMarket(page: Page): Promise<void> {
  await page.goto("/market?view=breadth");
  await expect(section(page, "disclosures").locator(".mk-disc-item").first()).toBeVisible();
  await section(page, "leaders").scrollIntoViewIfNeeded();
  await expect(section(page, "leaders").locator(".mk-quad-col")).toHaveCount(4);
  await section(page, "featured").scrollIntoViewIfNeeded();
  await expect(section(page, "featured").locator(".mk-card")).toHaveCount(4);
  await main(page).evaluate((root) => root.scrollTo({ top: 0, behavior: "instant" }));
}

async function contentBox(page: Page) {
  return main(page).locator(".page-frame").evaluate((frame) => {
    const title = frame.querySelector(".page-frame-title")!.getBoundingClientRect();
    const body = frame.querySelector(".page-frame-body")!.getBoundingClientRect();
    const stage = frame.closest(".page-stage")!;
    const stageLeft = stage.getBoundingClientRect().left;
    return {
      width: Math.round(body.width),
      titleOffset: Math.round(title.left - body.left),
      titleGap: Math.round(body.top - title.bottom),
      sideDifference: Math.round(Math.abs(body.left - stageLeft - (stageLeft + stage.clientWidth - body.right))),
    };
  });
}

for (const { theme, shared, home, window: windowColor, find } of THEMES) {
  test(`${theme}: 시장 종합과 차트는 둘레까지 같은 바탕을 쓰고 창 면만 다르며 홈은 원래 바탕을 쓴다`, async ({ page, scenario }) => {
    await useLook(page, theme);
    serveMarketRankings(scenario);
    await openMarket(page);
    await expectSurfaces(page, [...FRAME_SURFACES, ".page-stage"], shared);
    await expect.poll(() => backgroundOf(page, ".page-find")).toBe(find);

    const rail = page.getByRole("navigation", { name: "옆 막대" });
    await rail.getByRole("link", { name: "차트", exact: true }).click();
    await expect(page.locator(".page-stage")).toHaveCount(0);
    await expect(page.locator("[data-cardless]")).toHaveCount(0);
    await expectSurfaces(page, [...FRAME_SURFACES, ".drawing-toolbar"], shared);
    await expectSurfaces(page, [".window-frame", ".window-frame[data-kind=chart]"], windowColor);
    await expect.poll(() => backgroundOf(page, ".shell-search")).toBe(find);

    await rail.getByRole("link", { name: "홈", exact: true }).click();
    await expect(page.locator("[data-page-bg]")).toHaveCount(0);
    await expect.poll(() => backgroundOf(page, ".app-shell")).toBe(home);
  });

  for (const path of ["/", "/market"]) {
    test(`${theme}: ${path}를 처음 여는 동안 뼈대 화면도 같은 바탕이다`, async ({ page, scenario }) => {
      await useLook(page, theme);
      const held = scenario.hold((url, request) => request.method() === "GET" && url.pathname.startsWith("/api/layouts/"));
      await page.goto(path);
      await held.received;
      await expect(page.locator("[data-shell-skeleton]")).toBeVisible();
      await expectSurfaces(page, FRAME_SURFACES, shared);
      held.reply({ body: scenario.documents.layout(DEFAULT_LAYOUT_ID) });
      await expect(page.locator("[data-shell-skeleton]")).toHaveCount(0);
      await expectSurfaces(page, FRAME_SURFACES, shared);
    });
  }
}

test("카드 상자가 없고 굵기 700은 28·24·18px 제목에만 쓴다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  await openMarket(page);
  const boxes = await main(page).locator(CARD_BOXES).evaluateAll((nodes) =>
    nodes.map((node) => {
      const style = getComputedStyle(node);
      return `${style.backgroundColor} ${style.padding} ${style.borderTopWidth}`;
    }),
  );
  expect(new Set(boxes)).toEqual(new Set(["rgba(0, 0, 0, 0) 0px 0px"]));

  const heavy = await main(page).evaluate((root) => {
    const found = new Map<string, Set<string>>();
    for (const element of root.querySelectorAll("*")) {
      const style = getComputedStyle(element);
      const hasText = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== "");
      if (!hasText || Number(style.fontWeight) < 700) continue;
      const kind = ["page-frame-title", "page-section-title", "page-part-title"].find((name) => element.closest(`.${name}`) !== null) ?? element.className.toString();
      found.set(kind, (found.get(kind) ?? new Set()).add(`${style.fontSize} ${style.fontWeight}`));
    }
    return Object.fromEntries([...found].map(([kind, looks]) => [kind, [...looks]]));
  });
  expect(heavy).toEqual({ "page-frame-title": ["28px 700"], "page-section-title": ["24px 700"], "page-part-title": ["18px 700"] });
});

test.describe("2560×1300", () => {
  test.use({ viewport: { width: 2560, height: 1300 } });

  test("본문은 1656px로 가운데 놓이고 제목은 본문 왼쪽 선에서 24px 위에 있으며 전체 폭 페이지도 같다", async ({ page, scenario }) => {
    serveMarketRankings(scenario);
    await openMarket(page);
    const expected = { width: 1656, titleOffset: 0, titleGap: 24, sideDifference: 0 };
    expect(await contentBox(page)).toEqual(expected);
    await main(page).locator(".page-frame").evaluate((frame) => frame.setAttribute("data-full-width", ""));
    expect(await contentBox(page)).toEqual(expected);
  });
});
