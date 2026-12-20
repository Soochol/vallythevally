import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { parsePlacement } from "../src/layout/placement";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, type Scenario, test, pollSaved } from "./harness";
import { overlapCount, runCommand } from "./fixtures/layout-commands";

test.use({ clockStart: "20261109100000", actionTimeout: 10_000 });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 40 };
const topbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
const chip = (page: Page) => topbar(page).getByRole("button", { name: /^열린 창 \d+/ });
const menu = (page: Page) => page.getByRole("dialog", { name: "열린 창", exact: true });
const frame = (page: Page, id: string) => page.locator(`[data-canvas-window="${id}"]`);
const head = (page: Page, id: string) => page.locator(`[data-window-header="${id}"]`);
const chartWindow = (id: string): LayoutWindow => ({ id, kind: "chart", link: null, symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS });

function seed(scenario: Scenario) {
  const base = scenario.documents.layout();
  scenario.documents.saveLayout({ ...base, windows: ["cell-0", "cell-1", "cell-2"].map(chartWindow), placement: {}, revision: base.revision + 1 });
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error("요소가 보이지 않습니다");
  return rect;
}

async function dragHeadTo(page: Page, source: Locator, to: { x: number; y: number }) {
  const rect = await box(source);
  await page.mouse.move(rect.x + Math.min(18, rect.width / 2), rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

async function zIndexOf(page: Page, id: string) {
  return Number(await frame(page, id).evaluate((element) => getComputedStyle(element).zIndex));
}

test("겹쳐 가려진 창을 열린 창 목록에서 눌러 맨 위로 올리고 새로고침 뒤에도 순서를 지킨다", async ({ page, scenario }) => {
  seed(scenario);
  await page.goto("/");
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page, 3))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await expect(chip(page)).toHaveAccessibleName("열린 창 3");
  await expect(topbar(page).getByRole("button", { name: /^겹침 \d+/ })).toHaveCount(0);

  const target = await box(frame(page, "cell-0"));
  await dragHeadTo(page, head(page, "cell-1"), { x: target.x + 80, y: target.y + 20 });
  await dragHeadTo(page, head(page, "cell-2"), { x: target.x + 80, y: target.y + 20 });
  await expect(chip(page)).toHaveAccessibleName(/가려진 창 \d+/);

  await chip(page).click();
  await expect(menu(page)).toBeVisible();
  await menu(page).getByRole("button", { name: "차트 1", exact: true }).click();
  await expect(menu(page)).toBeHidden();
  await expect(frame(page, "cell-0")).toHaveAttribute("data-front", "");
  expect(await zIndexOf(page, "cell-0")).toBeGreaterThan(await zIndexOf(page, "cell-1"));
  expect(await zIndexOf(page, "cell-0")).toBeGreaterThan(await zIndexOf(page, "cell-2"));
  await page.keyboard.press("Control+s");
  await pollSaved(() => parsePlacement(scenario.documents.layout(DEFAULT_LAYOUT_ID).placement)?.canvas?.order.at(-1)).toBe("cell-0");

  await page.reload();
  await expect(frame(page, "cell-0")).toHaveAttribute("data-front", "");
});

test("목록 안의 핀·닫기 단추와 명령 찾기의 가지런히 놓기가 동작한다", async ({ page, scenario }) => {
  seed(scenario);
  await page.goto("/");
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  const target = await box(frame(page, "cell-0"));
  await dragHeadTo(page, head(page, "cell-1"), { x: target.x + 80, y: target.y + 20 });

  await expect.poll(() => overlapCount(page)).toBeGreaterThan(0);

  await chip(page).click();
  await expect(menu(page).getByRole("button", { name: /^가지런히 놓기/ })).toHaveCount(0);
  const row1 = menu(page).locator("[data-window-row=cell-1]");
  const tagBeforeHover = await box(row1.locator(".ow-tag"));
  await row1.hover();
  const tagAfterHover = await box(row1.locator(".ow-tag"));
  expect(Math.abs(tagAfterHover.x - tagBeforeHover.x)).toBeLessThan(1);
  await menu(page).getByRole("button", { name: "차트 2 항상 위" }).click();
  await expect(frame(page, "cell-1")).toHaveAttribute("data-always-on-top", "");
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await runCommand(page, "가지런히 놓기");
  await expect.poll(() => overlapCount(page)).toBe(0);
  await chip(page).click();

  await menu(page).locator("[data-window-row=cell-2]").hover();
  await menu(page).getByRole("button", { name: "차트 3 닫기" }).click();
  await expect(chip(page)).toHaveAccessibleName(/^열린 창 2/);
});

for (const width of [1440, 1280, 1024]) {
  test(`${width}px 폭에서 열린 창 칩이 상단 바를 넘치게 하지 않는다`, async ({ page, scenario }) => {
    seed(scenario);
    await page.setViewportSize({ width, height: 768 });
    await page.goto("/");
    await expect(chip(page)).toBeVisible();
    const bar = await box(topbar(page));
    const chipBox = await box(chip(page));
    expect(chipBox.x + chipBox.width).toBeLessThanOrEqual(bar.x + bar.width + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await chip(page).click();
    const popover = await box(menu(page));
    expect(popover.x).toBeGreaterThanOrEqual(0);
    expect(popover.x + popover.width).toBeLessThanOrEqual(width);
  });
}

test("모든 밀도에서 열린 창 한 줄이 핀·닫기를 침범하지 않고 종목 부제가 유지된다", async ({ page, scenario }) => {
  const base = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...base,
    windows: [
      { ...chartWindow("cell-0"), link: "a" },
      { ...chartWindow("cell-1"), link: "b" },
      { ...chartWindow("cell-2"), link: null },
    ],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "cell-0": { x: 0.05, y: 0.05, w: 0.5, h: 0.6 },
          "cell-1": { x: 0.3, y: 0.05, w: 0.4, h: 0.6 },
          "cell-2": { x: 0.72, y: 0.05, w: 0.25, h: 0.6 },
        },
        order: ["cell-0", "cell-1", "cell-2"],
        alwaysOnTop: ["cell-0"],
      },
    },
    revision: base.revision + 1,
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");

  await chip(page).click();
  await expect(menu(page)).toBeVisible();
  const row0 = menu(page).locator("[data-window-row=cell-0]");
  await row0.hover();

  for (const density of ["nano", "micro", "ultra", "compact", "normal", "spacious"]) {
    await page.evaluate((value) => {
      document.documentElement.setAttribute("data-density", value);
    }, density);
    const metrics = await row0.evaluate((el) => {
      const main = el.querySelector<HTMLElement>(".ow-main")!;
      const sub = el.querySelector<HTMLElement>(".ow-sub")!;
      const tag = el.querySelector<HTMLElement>(".ow-tag")!;
      const quick = el.querySelector<HTMLElement>(".ow-quick")!;
      return {
        mainRight: main.getBoundingClientRect().right,
        mainScrollW: main.scrollWidth,
        mainClientW: main.clientWidth,
        subW: sub.getBoundingClientRect().width,
        tagRight: tag.getBoundingClientRect().right,
        quickLeft: quick.getBoundingClientRect().left,
      };
    });
    expect(metrics.mainRight, `${density} mainRight <= quickLeft`).toBeLessThanOrEqual(metrics.quickLeft + 0.5);
    expect(metrics.tagRight, `${density} tagRight <= quickLeft`).toBeLessThanOrEqual(metrics.quickLeft + 0.5);
    expect(metrics.mainScrollW, `${density} main overflow`).toBeLessThanOrEqual(metrics.mainClientW + 1);
    expect(metrics.subW, `${density} sub width`).toBeGreaterThan(20);
  }
});

test("열린 창 팝오버는 상단 바를 덮지 않고 긴 목록 스크롤 여백·가려짐 행 연동 점 정렬·Shift+Tab 빠른 단추 접근을 지킨다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/symbols/005930/trades", () => ({
    body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 },
  }));
  const base = scenario.documents.layout();
  const extras: LayoutWindow[] = Array.from({ length: 11 }, (_, i) => ({
    id: `trades-${i}`,
    kind: "trades" as const,
    link: i === 0 ? "b" : null,
  }));
  const rects: Record<string, { x: number; y: number; w: number; h: number }> = {
    "cell-0": { x: 0.05, y: 0.05, w: 0.5, h: 0.6 },
    "trades-0": { x: 0.1, y: 0.1, w: 0.3, h: 0.4 },
    "cell-1": { x: 0.55, y: 0.05, w: 0.4, h: 0.5 },
  };
  for (let i = 1; i < extras.length; i += 1) {
    rects[`trades-${i}`] = { x: 0.55, y: 0.05, w: 0.4, h: 0.5 };
  }
  scenario.documents.saveLayout({
    ...base,
    windows: [{ ...chartWindow("cell-0"), link: "a" }, ...extras, { ...chartWindow("cell-1"), link: null }],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects,
        order: ["trades-0", ...extras.slice(1).map((w) => w.id), "cell-1", "cell-0"],
        alwaysOnTop: ["cell-0"],
      },
    },
    revision: base.revision + 1,
  });
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-density", "normal");
  });

  await chip(page).click();
  await expect(menu(page)).toBeVisible();

  const barBox = await box(topbar(page));
  const popBox = await box(menu(page));
  expect(popBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height - 0.5);

  const link0 = await box(menu(page).locator("[data-window-row=cell-0] .ow-link"));
  const linkCovered = await box(menu(page).locator("[data-window-row=trades-0] .ow-link"));
  expect(Math.abs(link0.x - linkCovered.x)).toBeLessThanOrEqual(1);

  const unhoveredHit = await menu(page).locator("[data-window-row=trades-0]").evaluate((row) => {
    const quick = row.querySelector<HTMLElement>(".ow-quick")!;
    const closeBtn = quick.querySelectorAll<HTMLElement>("button")[1]!;
    const rect = closeBtn.getBoundingClientRect();
    const cs = getComputedStyle(quick);
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      opacity: cs.opacity,
      pointerEvents: cs.pointerEvents,
      hitInsideQuick: hit !== null && quick.contains(hit),
    };
  });
  expect(unhoveredHit.opacity).toBe("0");
  expect(unhoveredHit.pointerEvents).toBe("none");
  expect(unhoveredHit.hitInsideQuick).toBe(false);

  const row1Main = menu(page).locator("[data-window-row=trades-0] .ow-main");
  await row1Main.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(menu(page).getByRole("button", { name: "차트 1 닫기" })).toBeFocused();
  const focusedQuick = await menu(page).locator("[data-window-row=cell-0] .ow-quick").evaluate((el) => {
    const cs = getComputedStyle(el);
    return { opacity: cs.opacity, pointerEvents: cs.pointerEvents };
  });
  expect(focusedQuick.opacity).toBe("1");
  expect(focusedQuick.pointerEvents).toBe("auto");

  await menu(page).locator("[data-window-row=cell-0] .ow-main").focus();
  for (let step = 0; step < 11; step += 1) {
    await page.keyboard.press("ArrowDown");
  }
  const scrollMetrics = await menu(page).locator(".ow-list").evaluate((el) => {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return null;
    const listRect = el.getBoundingClientRect();
    const itemRect = active.getBoundingClientRect();
    return {
      scrollPaddingBottom: parseFloat(getComputedStyle(el).scrollPaddingBottom),
      clearance: listRect.bottom - itemRect.bottom,
      scrollTop: el.scrollTop,
    };
  });
  expect(scrollMetrics).not.toBeNull();
  expect(scrollMetrics!.scrollPaddingBottom).toBeGreaterThanOrEqual(28);
  expect(scrollMetrics!.scrollTop).toBeGreaterThan(0);
  expect(scrollMetrics!.clearance).toBeGreaterThanOrEqual(26);
});

test.describe("터치 겸용 데스크톱의 숨김 빠른 단추(F3)", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("미호버 행의 보이지 않는 닫기 단추 좌표를 탭해도 창이 닫히지 않는다", async ({ page, scenario }) => {
    scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", {
      body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 },
    });
    const base = scenario.documents.layout();
    scenario.documents.saveLayout({
      ...base,
      windows: [
        { ...chartWindow("cell-0"), link: "a" },
        { id: "trades-0", kind: "trades", link: "b" },
      ],
      placement: {
        v: 1,
        dock: null,
        canvas: {
          rects: {
            "cell-0": { x: 0.05, y: 0.05, w: 0.5, h: 0.6 },
            "trades-0": { x: 0.56, y: 0.05, w: 0.35, h: 0.6 },
          },
          order: ["trades-0", "cell-0"],
        },
      },
      revision: base.revision + 1,
    });
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    const hoverNone = await page.evaluate(() => matchMedia("(hover: none)").matches);
    expect(hoverNone).toBe(false);

    await chip(page).click();
    await expect(menu(page)).toBeVisible();
    await expect(menu(page).locator("[data-window-row]")).toHaveCount(2);

    const target = await menu(page).locator("[data-window-row=trades-0]").evaluate((row) => {
      const quick = row.querySelector<HTMLElement>(".ow-quick")!;
      const closeBtn = quick.querySelectorAll<HTMLElement>("button")[1]!;
      const rect = closeBtn.getBoundingClientRect();
      const cs = getComputedStyle(quick);
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        opacity: cs.opacity,
        pointerEvents: cs.pointerEvents,
      };
    });
    expect(target.opacity).toBe("0");
    expect(target.pointerEvents).toBe("none");

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: target.x, y: target.y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

    await expect
      .poll(() =>
        menu(page)
          .locator("[data-window-row=trades-0] .ow-quick")
          .evaluate((el) => {
            const cs = getComputedStyle(el);
            return { opacity: cs.opacity, pointerEvents: cs.pointerEvents };
          }),
      )
      .toEqual({ opacity: "1", pointerEvents: "auto" });
    await expect(page.locator("[data-canvas-window]")).toHaveCount(2);
    await expect(chip(page)).toContainText("2");
  });
});
