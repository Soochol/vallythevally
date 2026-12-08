import type { Locator, Page } from "@playwright/test";
import type { Drawing } from "../src/api/generated/Drawing";
import { cell, expect, test } from "./harness";

async function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, token);
}

async function expectOverlayMenu(page: Page, menu: Locator): Promise<void> {
  const overlay = await tokenColor(page, "--overlay");
  const styles = await menu.evaluate((el) => {
    const computed = getComputedStyle(el);
    return { backgroundColor: computed.backgroundColor, backdropFilter: computed.backdropFilter };
  });
  expect(styles).toEqual({ backgroundColor: overlay, backdropFilter: "none" });
}

for (const outside of ["거래량 영역", "가격축"] as const) {
  test(`차트 우클릭 메뉴는 ${outside}의 닫기 클릭을 소비하고 차트로 포커스를 돌린다`, async ({ page, scenario }) => {
    await page.goto("/?symbol=005930");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const box = await cell(page).boundingBox();
    if (!box) throw new Error("차트 영역이 없습니다");
    const drawings = async (): Promise<Drawing[]> => scenario.documents.drawings("005930");
    await cell(page).focus(); await page.keyboard.press("H");
    await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.2, { button: "right" });
    const menu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
    await expect(menu).toBeVisible();
    const point = outside === "거래량 영역"
      ? { x: box.x + box.width * 0.8, y: box.y + box.height * 0.85 }
      : { x: box.x + box.width - 12, y: box.y + box.height * 0.3 };
    const canvasWidth = await page.evaluate(({ x, y }) => {
      const canvas = document.elementFromPoint(x, y);
      return canvas instanceof HTMLCanvasElement ? canvas.getBoundingClientRect().width : 0;
    }, point);
    if (outside === "가격축") { expect(canvasWidth).toBeGreaterThan(0); expect(canvasWidth).toBeLessThan(100); }
    else expect(canvasWidth).toBeGreaterThan(box.width / 2);
    await page.mouse.click(point.x, point.y);
    await expect(menu).toBeHidden(); await expect(cell(page)).toBeFocused();
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(cell(page).locator("[data-drawings]")).toHaveAttribute("data-drawings", "[]");
    expect(await drawings()).toEqual([]);
    await page.keyboard.press("W");
    await expect(cell(page)).toHaveAttribute("aria-label", /주$/);
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(cell(page).locator("[data-drawings]")).toHaveAttribute("data-drawings", "[]");
    expect(await drawings()).toEqual([]);
  });
}

test("차트·관심종목·드로잉 도구 우클릭 메뉴는 다크·라이트·글래스 테마 모두 불투명 --overlay 배경을 쓰고 kbd는 --raised로 구분된다", async ({ page, scenario }) => {
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "default", name: "기본", symbols: ["005930"] }] });
  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const box = await cell(page).boundingBox();
  if (!box) throw new Error("차트 영역이 없습니다");

  for (const [style, theme] of [["editorial", "dark"], ["editorial", "light"], ["glass", "dark"], ["forest", "dark"]] as const) {
    await page.evaluate(([nextStyle, nextTheme]) => {
      document.documentElement.dataset.style = nextStyle;
      document.documentElement.dataset.theme = nextTheme;
    }, [style, theme] as const);

    await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.2, { button: "right" });
    const chartMenu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
    await expect(chartMenu).toBeVisible();
    await expectOverlayMenu(page, chartMenu);
    await page.keyboard.press("Escape");
    await expect(chartMenu).toBeHidden();

    const lineGroupButton = page.getByRole("navigation", { name: "드로잉 도구", exact: true }).getByRole("button", { name: "선 도구 펼치기", exact: true });
    await lineGroupButton.click();
    const toolMenu = page.getByRole("menu", { name: "선 도구", exact: true });
    await expect(toolMenu).toBeVisible();
    await expectOverlayMenu(page, toolMenu);
    const raised = await tokenColor(page, "--raised");
    const kbdBg = await toolMenu.locator("kbd").first().evaluate((el) => getComputedStyle(el).backgroundColor);
    if (style !== "glass") expect(kbdBg).toBe(raised);
    await page.keyboard.press("Escape");
    await expect(toolMenu).toBeHidden();
  }

  const watchRow = page.getByRole("complementary", { name: "관심종목" }).locator('li[data-code="005930"] [data-main]');
  await expect(watchRow).toBeVisible();
  await watchRow.click({ button: "right" });
  const watchMenu = page.getByRole("menu", { name: /행 동작$/ });
  await expect(watchMenu).toBeVisible();
  await expectOverlayMenu(page, watchMenu);
});
