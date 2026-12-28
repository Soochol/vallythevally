import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { LinkColor } from "../src/api/generated/LinkColor";
import type { Venue } from "../src/api/generated/Venue";
import { type Scenario, canvasWindow, cell, chartOf, DEFAULT_LAYOUT_ID, expect, expectSaved, fixedWait, openChart, SEARCH_BUTTON_TITLE, test, expectDesktopVenue, pollSaved, windowHeaderById, saveLayout, expectMenuOpened } from "./harness";
import { chartHead } from "./chart-head";
import { clickHead } from "./window-grab";

const SCREENS = path.resolve("../target/ux-screens");
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };

const chart = (id: string, link: LinkColor | null, symbol: string, period: "D" | "W", venue: Venue = "combined"): LayoutWindow =>
  ({ id, link, kind: "chart", symbol, venue, period, chartSettings: SETTINGS });

function linkedCharts(scenario: Scenario, secondVenue: Venue = "combined") {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows = [chart("cell-0", "a", "005930", "D"), chart("cell-1", "a", "005930", "W", secondVenue), chart("cell-2", null, "000660", "D"), ...layout.windows.filter((w) => w.kind !== "chart")];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  const lists = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ lists: lists.lists.map((list, i) => (i === 0 ? { ...list, symbols: ["035420", "051910", "000270"] } : list)), revision: lists.revision + 1 });
}

const headOf = (page: Page, id: string) => windowHeaderById(page, id);
const frameOf = (page: Page, id: string) => canvasWindow(page, id);
const dotOf = (page: Page, id: string) => headOf(page, id).locator(".link-dot");
const row = (page: Page, code: string) => page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${code}"] [data-main]`);
const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 요소의 자리를 찾았습니다");
  return box;
}
const savedWindow = (scenario: Scenario, id: string) => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.id === id);

async function drawn(chartCell: Locator, label: RegExp) {
  await expect(chartCell).toHaveAttribute("aria-label", label);
  await expect(chartCell).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => Number(await chartOf(chartCell).getAttribute("data-bar-count"))).toBeGreaterThan(0);
}

async function ready(page: Page) {
  await page.goto("/chart");
  await drawn(cell(page, 1), /^칸 1: 삼성전자 .* 일$/);
  await drawn(cell(page, 2), /^칸 2: 삼성전자 .* 주$/);
  await drawn(cell(page, 3), /^칸 3: SK하이닉스 .* 일$/);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("관심종목의 연동 그룹에 따라 종목을 그 색의 차트, 활성 칸으로 보내고 따르는 차트가 없으면 아무것도 바꾸지 않는다", async ({ page, scenario }) => {
  linkedCharts(scenario);
  await ready(page);
  const watchDot = dotOf(page, "watchlist");
  await expect(watchDot).toHaveAccessibleName("연동 그룹: 끔");
  await expect(dotOf(page, "cell-0")).toHaveAccessibleName("연동 그룹: 1");
  await expect(dotOf(page, "cell-2")).toHaveAccessibleName("연동 그룹: 끔");
  await expect(dotOf(page, "screener")).toHaveAccessibleName("연동 그룹: 끔");

  await watchDot.focus();
  await expect(watchDot).toBeFocused();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitemradio", { name: /^1 / }).click();
  await expect(watchDot).toHaveAccessibleName("연동 그룹: 1");
  await expect(watchDot).toHaveText("1");

  await row(page, "035420").click();
  await drawn(cell(page, 1), /^칸 1: NAVER .* 일$/);
  await drawn(cell(page, 2), /^칸 2: NAVER .* 주$/);
  await expect(toast(page, "연동")).toHaveCount(0);
  await expect(cell(page, 3)).toHaveAttribute("aria-label", /^칸 3: SK하이닉스 .* 일$/);
  await expect(row(page, "035420")).toHaveAttribute("aria-current", "true");
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") { await mkdir(SCREENS, { recursive: true }); await page.screenshot({ path: path.join(SCREENS, "win-link-1440x900.png") }); }

  await watchDot.press("Space");
  await page.getByRole("menuitemradio", { name: /^2 / }).click();
  await expect(watchDot).toHaveAccessibleName("연동 그룹: 2");
  await expect(row(page, "035420")).not.toHaveAttribute("aria-current", "true");
  await row(page, "051910").click();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: NAVER /);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: NAVER /);
  await expect(cell(page, 3)).toHaveAttribute("aria-label", /^칸 3: SK하이닉스 /);
  await expect(toast(page, "연동")).toHaveCount(0);

  await chooseLink(page, watchDot, "끔");
  await expect(watchDot).toHaveAccessibleName("연동 그룹: 끔");
  const third = await cell(page, 3).boundingBox();
  await page.mouse.click(third!.x + third!.width / 2, third!.y + third!.height / 2);
  await expect(frameOf(page, "cell-2")).toHaveAttribute("data-active-cell", "");
  await row(page, "051910").click();
  await expect(cell(page, 3)).toHaveAttribute("aria-label", /^칸 3: SK하이닉스 /);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: NAVER /);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: NAVER /);
  await expect(row(page, "051910")).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("status").filter({ hasText: "LG화학" })).toHaveCount(0);
});

test("위 막대 검색으로 바꾼 종목은 같은 색의 차트로 퍼지고, 색을 맞춘 차트는 그 종목을 따르며 새로고침 뒤에도 남는다", async ({ page, scenario }) => {
  linkedCharts(scenario);
  await ready(page);
  await page.getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("035720");
  const kakao = dialog.getByRole("option").filter({ hasText: "035720" });
  await expect(kakao).toHaveAttribute("aria-disabled", "false");
  await kakao.click();
  await drawn(cell(page, 1), /^칸 1: 카카오 .* 일$/);
  await drawn(cell(page, 2), /^칸 2: 카카오 .* 주$/);
  await expect(toast(page, "연동")).toHaveCount(0);
  await expect(cell(page, 3)).toHaveAttribute("aria-label", /^칸 3: SK하이닉스 .* 일$/);

  const thirdDot = dotOf(page, "cell-2");
  await thirdDot.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitemradio", { name: /^1 / }).click();
  await expect(thirdDot).toHaveAccessibleName("연동 그룹: 1");
  await drawn(cell(page, 3), /^칸 3: 카카오 .* 일$/);

  await page.locator('[data-canvas-window="screener"] .window-panel').dispatchEvent("pointerdown");
  await expect(frameOf(page, "screener")).toHaveAttribute("data-front", "");
  await chooseLink(page, dotOf(page, "screener"), "1");
  await expect(dotOf(page, "screener")).toHaveAccessibleName("연동 그룹: 1");
  await saveLayout(page);
  await pollSaved(() => [savedWindow(scenario, "cell-2"), savedWindow(scenario, "screener")?.link]).toEqual([
    expect.objectContaining({ link: "a", symbol: "035720", period: "D" }),
    "a",
  ]);
  await page.reload();
  await drawn(cell(page, 1), /^칸 1: 카카오 .* 일$/);
  await drawn(cell(page, 2), /^칸 2: 카카오 .* 주$/);
  await drawn(cell(page, 3), /^칸 3: 카카오 .* 일$/);
  await expect(dotOf(page, "cell-2")).toHaveAccessibleName("연동 그룹: 1");
  await expect(dotOf(page, "screener")).toHaveAccessibleName("연동 그룹: 1");
  await expect(dotOf(page, "watchlist")).toHaveAccessibleName("연동 그룹: 끔");
});

test("주소로 연 종목은 같은 색의 차트로 퍼지고, venue는 앱 전체 거래소를 바꾼다", async ({ page, scenario }) => {
  linkedCharts(scenario, "nxt");
  await page.goto("/chart?symbol=000660");
  await drawn(cell(page, 1), /^칸 1: SK하이닉스 통합 일$/);
  await drawn(cell(page, 2), /^칸 2: SK하이닉스 통합 주$/);
  await expect(toast(page, "연동")).toHaveCount(0);

  await page.goto("/chart?symbol=005935&venue=nxt");
  await expectDesktopVenue(page, "NXT");
  await drawn(cell(page, 1), /^칸 1: 삼성전자우 통합 일$/);
  await drawn(cell(page, 2), /^칸 2: 삼성전자우 통합 주$/);
  await expect(toast(page, "연동")).toHaveCount(0);
  await expect(cell(page, 3)).toHaveAttribute("aria-label", /^칸 3: SK하이닉스 /);
});

async function chooseLink(page: Page, dot: Locator, name: string) {
  await dot.click();
  await page.getByRole("menu", { name: "연동 그룹" }).getByRole("menuitemradio", { name: new RegExp(`^${name === "끔" ? "연동 끄기" : name}( |$)`) }).click();
}

const LINKS = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"] as const;

const swatchMenu = (page: Page) => page.getByRole("menu", { name: "연동 그룹" });
const swatchNamed = (page: Page, name: string) => swatchMenu(page).getByRole("menuitemradio", { name, exact: true });
const swatchNote = (page: Page) => swatchMenu(page).locator(".link-swatch-note");

test("연동 그룹 점은 1~10 견본과 연동 끄기를 열어 같은 그룹 창 수를 이름에 보이고, 색과 지금 값을 표시한다", async ({ page, scenario }) => {
  linkedCharts(scenario);
  await ready(page);
  const dot = dotOf(page, "watchlist");
  await expect(dot).toHaveAttribute("aria-haspopup", "menu");
  await expect(dot).toHaveAttribute("aria-expanded", "false");
  await dot.click();
  await expect(dot).toHaveAttribute("aria-expanded", "true");
  const menu = swatchMenu(page);
  await expect(menu).toHaveAttribute("aria-orientation", "horizontal");
  await expect(menu.getByRole("menuitemradio")).toHaveCount(11);
  const names = ["1 · 창 2개", ...LINKS.slice(1).map((_, index) => `${index + 2} · 없음`), "연동 끄기"];
  for (const [index, name] of names.entries()) await expect(menu.getByRole("menuitemradio").nth(index)).toHaveAccessibleName(name);
  await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveAccessibleName("연동 끄기");

  const fills = await page.evaluate((links) => {
    const probe = document.createElement("div");
    document.body.append(probe);
    const expected = links.map((link) => { probe.style.color = `var(--link-${link})`; return getComputedStyle(probe).color; });
    probe.remove();
    const swatches = [...document.querySelectorAll<HTMLElement>(".link-swatch")];
    return { expected, actual: swatches.map((swatch) => getComputedStyle(swatch).color), count: swatches.length };
  }, LINKS);
  expect(fills.count).toBe(10);
  expect(fills.actual).toEqual(fills.expected);
  expect(new Set(fills.actual).size).toBe(10);
  await expect(swatchNamed(page, "연동 끄기")).toHaveAttribute("data-selected", "");

  await expectMenuOpened(swatchMenu(page));
  const boxNamed = (name: string) => boxOf(swatchNamed(page, name));
  const [off, a, e, f, jj] = [await boxNamed("연동 끄기"), await boxNamed("1 · 창 2개"), await boxNamed("5 · 없음"), await boxNamed("6 · 없음"), await boxNamed("10 · 없음")];
  expect(off.y).toBeGreaterThan(f.y + f.height - 1);
  expect(e.y).toBe(a.y);
  expect(f.y).toBeGreaterThan(a.y);
  expect(f.x).toBe(a.x);
  expect(jj.x).toBe(e.x);
  expect(a.width).toBe(28);
});

async function expectInsetUnclippedSwatch(swatch: Locator) {
  const inspection = await swatch.evaluate((node) => {
    const style = getComputedStyle(node);
    const box = node.getBoundingClientRect();
    const clippers: string[] = [];
    for (let el = node.parentElement; el !== null; el = el.parentElement) {
      const parentStyle = getComputedStyle(el);
      if (parentStyle.overflowX === "visible" && parentStyle.overflowY === "visible") continue;
      const clip = el.getBoundingClientRect();
      if (box.top < clip.top || box.left < clip.left || box.bottom > clip.bottom || box.right > clip.right) {
        clippers.push(el.className);
      }
    }
    const shadows: string[] = [];
    const raw = style.boxShadow;
    if (raw !== "" && raw !== "none") {
      let depth = 0;
      let start = 0;
      for (let i = 0; i < raw.length; i += 1) {
        const ch = raw[i];
        if (ch === "(") depth += 1;
        else if (ch === ")") depth -= 1;
        else if (ch === "," && depth === 0) {
          shadows.push(raw.slice(start, i).trim());
          start = i + 1;
        }
      }
      shadows.push(raw.slice(start).trim());
    }
    return {
      clippers,
      outlineStyle: style.outlineStyle,
      shadows: shadows.filter(Boolean),
      focusVisible: node.matches(":focus-visible"),
      hovered: node.matches(":hover"),
    };
  });
  expect(inspection.clippers).toEqual([]);
  expect(inspection.outlineStyle).toBe("none");
  expect(inspection.shadows.length).toBeGreaterThan(0);
  expect(inspection.shadows.every((layer) => /\binset\b/.test(layer))).toBe(true);
  return inspection;
}

test("고른 견본의 고리와 초점선은 팝오버 안에서 잘리지 않는다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const watchlist = layout.windows.find((w) => w.kind === "watchlist") ?? { id: "watchlist", link: null, kind: "watchlist" as const };
  const windows: LayoutWindow[] = [
    chart("cell-0", "a", "005930", "D"),
    { ...watchlist, link: "a" },
    { id: "book", link: "a", kind: "book" },
  ];
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "cell-0": { x: 0.01, y: 0.01, w: 0.32, h: 0.5 },
          [watchlist.id]: { x: 0.35, y: 0.01, w: 0.3, h: 0.5 },
          book: { x: 0.67, y: 0.01, w: 0.3, h: 0.5 },
        },
        order: ["cell-0", watchlist.id, "book"],
      },
    },
    revision: layout.revision + 1,
  });
  replyOrderFeeds(scenario, ["005930"]);
  await page.goto("/chart");
  await drawn(cell(page, 1), /^칸 1: 삼성전자 .* 일$/);

  const cases = [
    { id: watchlist.id, expectLockSwitch: false },
    { id: "book", expectLockSwitch: true },
  ] as const;

  for (const target of cases) {
    const dot = dotOf(page, target.id);
    await expect(dot).toHaveAccessibleName("연동 그룹: 1");
    await dot.click();
    const menu = swatchMenu(page);
    await expect(menu).toBeVisible();
    if (target.expectLockSwitch) {
      await expect(page.getByRole("switch", { name: "이 창 종목 고정" })).toBeVisible();
    } else {
      await expect(page.getByRole("switch", { name: "이 창 종목 고정" })).toHaveCount(0);
    }

    const chosen = menu.getByRole("menuitemradio", { checked: true });
    await expect(chosen).toHaveAttribute("data-link", "a");
    await expectInsetUnclippedSwatch(chosen);

    const other = menu.locator('.link-swatch[data-link="b"]');
    await other.hover();
    const hoveredState = await expectInsetUnclippedSwatch(other);
    expect(hoveredState.hovered).toBe(true);

    await chosen.hover();
    const chosenHoverState = await expectInsetUnclippedSwatch(chosen);
    expect(chosenHoverState.hovered).toBe(true);

    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await dot.focus();
    await page.keyboard.press("Enter");
    await expect(chosen).toBeFocused();
    const focusedState = await expectInsetUnclippedSwatch(chosen);
    expect(focusedState.focusVisible).toBe(true);

    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
});

test("그룹 숫자는 평소에 회색이고 창에 포인터를 올리면 같은 그룹 창의 숫자에만 그룹 색이 켜진다", async ({ page, scenario }) => {
  const windows = [chart("cell-0", "a", "005930", "D"), chart("cell-1", "a", "005930", "W"), chart("cell-2", "b", "000660", "D")];
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  await ready(page);
  const colorOf = (token: string) => page.evaluate((name) => {
    const probe = document.createElement("i");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  }, token);
  const [quiet, first, second] = [await colorOf("--text-2"), await colorOf("--link-a"), await colorOf("--link-b")];
  const expectColors = async (colors: readonly string[]) => {
    for (const [index, color] of colors.entries()) await expect(dotOf(page, `cell-${index}`)).toHaveCSS("color", color);
  };
  await page.mouse.move(0, 0);
  await expectColors([quiet, quiet, quiet]);
  await headOf(page, "cell-0").hover();
  await expectColors([first, first, quiet]);
  await headOf(page, "cell-2").hover();
  await expectColors([quiet, quiet, second]);
  await page.mouse.move(0, 0);
  await expectColors([quiet, quiet, quiet]);
});

test("견본 키보드: 열면 지금 값에 초점, 화살표·Home·End·숫자로 초점만 옮기고 Enter로 고르면 점으로 돌아오며 Esc는 바꾸지 않는다", async ({ page, scenario }) => {
  linkedCharts(scenario);
  await ready(page);
  const dot = dotOf(page, "cell-0");
  const menu = swatchMenu(page);
  await expect(dot).toHaveAccessibleName("연동 그룹: 1");
  await dot.focus();
  await page.keyboard.press("Enter");
  await expect(swatchNamed(page, "1 · 창 1개")).toBeFocused();
  await expect(swatchNamed(page, "1 · 창 1개")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowRight");
  await expect(swatchNamed(page, "2 · 없음")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(swatchNamed(page, "7 · 없음")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(swatchNamed(page, "2 · 없음")).toBeFocused();
  await page.keyboard.press("End");
  await expect(swatchNamed(page, "연동 끄기")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(swatchNamed(page, "연동 끄기")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(swatchNamed(page, "6 · 없음")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(swatchNamed(page, "연동 끄기")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(swatchNamed(page, "1 · 창 1개")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(swatchNamed(page, "1 · 창 1개")).toBeFocused();
  await page.keyboard.press("4");
  await expect(swatchNamed(page, "4 · 없음")).toBeFocused();
  await expect(swatchNote(page)).toHaveText("4 · 비어 있음 · 삼성전자 유지");
  await expect(dot).toHaveAccessibleName("연동 그룹: 1");

  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(dot).toBeFocused();
  await expect(dot).toHaveAccessibleName("연동 그룹: 1");
  expect(savedWindow(scenario, "cell-0")?.link).toBe("a");

  await page.keyboard.press("Space");
  await page.keyboard.press("4");
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(dot).toBeFocused();
  await expect(dot).toHaveAccessibleName("연동 그룹: 4");
  await saveLayout(page);
  await pollSaved(() => savedWindow(scenario, "cell-0")?.link).toBe("d");

  await page.keyboard.press("Enter");
  await expect(swatchNamed(page, "4 · 없음")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menu).toHaveCount(0);
});

test("가리킨 견본의 설명 줄이 바뀌고 팝오버 폭은 그대로다", async ({ page, scenario }) => {
  linkedCharts(scenario);
  await ready(page);
  const dot = dotOf(page, "watchlist");
  await dot.click();
  const menu = swatchMenu(page);
  await expect(swatchNote(page)).toHaveText("끔 · 다른 창으로 보내지 않습니다");
  await expectMenuOpened(menu);
  const width = (await boxOf(menu)).width;
  await swatchNamed(page, "1 · 창 2개").hover();
  await expect(swatchNote(page)).toHaveText("1 · 삼성전자 · 창 2개");
  await swatchNamed(page, "10 · 없음").hover();
  await expect(swatchNote(page)).toHaveText("10 · 아직 이 그룹을 쓰는 창이 없습니다");
  expect((await boxOf(menu)).width).toBe(width);
  await swatchNamed(page, "연동 끄기").hover();
  await expect(swatchNote(page)).toHaveText("끔 · 다른 창으로 보내지 않습니다");
  expect((await boxOf(menu)).width).toBe(width);
});

for (const id of ["watchlist", "cell-0"]) {
  test(`창 머리 ${id}: 점에 포인터를 올리거나 견본이 열려 있거나 Esc로 닫아도 점과 닫기 버튼이 제자리에 있다`, async ({ page, scenario }) => {
    linkedCharts(scenario);
    await ready(page);
    const dot = dotOf(page, id);
    const close = headOf(page, id).getByRole("button", { name: /닫기$/ });
    const placed = async () => ({ dot: await boxOf(dot), close: await boxOf(close) });
    const before = await placed();
    await dot.hover();
    expect(await placed()).toEqual(before);
    await dot.click();
    await expect(swatchMenu(page)).toBeVisible();
    expect(await placed()).toEqual(before);
    await page.keyboard.press("Escape");
    await expect(swatchMenu(page)).toHaveCount(0);
    expect(await placed()).toEqual(before);
  });
}

test("창 머리 10호가·호가주문: 연동된 창에 저장된 종목은 고정 점이 표시되고 미연동 독립 종목 창은 잠금 없이 따로 본다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    chart("cell-0", "a", "005930", "D"),
    ...layout.windows.filter((w) => w.kind !== "chart"),
    { id: "book", link: "a", kind: "book", symbol: "005930" },
    { id: "order", link: null, kind: "order", venue: "combined", symbol: "005930" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", { status: 503, body: { error: { code: "internal", message: "호가 없음", reason: null, retryAt: null, manualActionRequired: false } } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: "005930", upperLimit: null, lowerLimit: null } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } });
  await page.goto("/chart");

  await clickHead(page, headOf(page, "book"));
  const bookDot = dotOf(page, "book");
  await expect(bookDot).toHaveAttribute("data-locked", "");
  await expect(bookDot.locator(".link-dot-lock")).toBeVisible();

  await clickHead(page, headOf(page, "order"));
  const orderDot = dotOf(page, "order");
  await expect(orderDot).not.toHaveAttribute("data-locked", "");
  await expect(orderDot.locator(".link-dot-lock")).toHaveCount(0);
  await orderDot.click();
  await expect(swatchNote(page)).toHaveText("끔 · 이 창만 따로 봅니다");
  await expect(page.getByRole("switch", { name: "이 창 종목 고정" })).toHaveCount(0);
});

test("가장 좁은 데스크톱 폭 768px에서도 견본 팝오버가 화면 안에 든다", async ({ page, scenario }) => {
  linkedCharts(scenario);
  await page.setViewportSize({ width: 768, height: 740 });
  await page.goto("/chart");
  const dot = dotOf(page, "watchlist");
  await dot.click();
  const menu = swatchMenu(page);
  await expect(menu).toBeVisible();
  const box = await boxOf(menu);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(768);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(740);
});

function replyOrderFeeds(scenario: Scenario, codes: readonly string[]) {
  for (const code of codes) {
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/order-book`, {
      status: 503,
      body: { error: { code: "internal", message: "호가 없음", reason: null, retryAt: null, manualActionRequired: false } },
    });
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/fundamentals`, {
      body: { symbol: code, upperLimit: null, lowerLimit: null },
    });
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/trades`, {
      body: { symbol: code, venue: "combined", trades: [], skippedRows: 0 },
    });
  }
}

test("호가주문 창을 빈 색 B로 바꾸면 빈 화면 없이 현재 종목을 유지·시드하고, 다른 종목 색으로 바꾸면 합류한다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    chart("cell-0", "a", "000660", "D"),
    chart("cell-1", "c", "005930", "D"),
    { id: "order", link: "a", kind: "order", venue: "combined" },
    { id: "trades", link: "a", kind: "trades" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  replyOrderFeeds(scenario, ["000660", "005930"]);
  await page.goto("/chart");
  await drawn(cell(page, 1), /^칸 1: SK하이닉스 .* 일$/);
  await drawn(cell(page, 2), /^칸 2: 삼성전자 .* 일$/);

  await clickHead(page, headOf(page, "order"));
  const order = page.getByTestId("order-window");
  await expect(order).toHaveAttribute("data-symbol", "000660");

  const orderDot = dotOf(page, "order");
  await orderDot.click();
  await swatchNamed(page, "연동 끄기").hover();
  await expect(swatchNote(page)).toHaveText("끔 · 활성 차트 종목을 따릅니다");
  await swatchNamed(page, "3 · 창 1개").hover();
  await expect(swatchNote(page)).toHaveText("3 · 삼성전자 · 창 1개");
  await swatchNamed(page, "2 · 없음").hover();
  await expect(swatchNote(page)).toHaveText("2 · 비어 있음 · SK하이닉스 유지");
  await swatchNamed(page, "2 · 없음").click();

  await expect(orderDot).toHaveAccessibleName("연동 그룹: 2");
  await expect(page.getByText("연동된 종목이 없습니다")).toHaveCount(0);
  await expect(order).toHaveAttribute("data-symbol", "000660");
  await saveLayout(page);
  await pollSaved(() => savedWindow(scenario, "order")?.link).toBe("b");

  await page.reload();
  await drawn(cell(page, 1), /^칸 1: SK하이닉스 .* 일$/);
  await clickHead(page, headOf(page, "order"));
  await expect(page.getByTestId("order-window")).toHaveAttribute("data-symbol", "000660");
  await expect(page.getByText("연동된 종목이 없습니다")).toHaveCount(0);

  await chooseLink(page, dotOf(page, "order"), "3");
  await expect(page.getByTestId("order-window")).toHaveAttribute("data-symbol", "005930");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: 삼성전자 .* 일$/);
});

test("연동 종목이 비어 있는 호가주문 창에서 활성 차트 종목 가져오기와 종목 검색으로 바로 복구한다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    chart("cell-0", "a", "IDX:001", "D"),
    { id: "order", link: "d", kind: "order", venue: "combined" },
    { id: "trades", link: "e", kind: "trades" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  replyOrderFeeds(scenario, ["005930", "035720"]);
  await page.goto("/chart");
  await drawn(cell(page, 1), /^칸 1: 코스피 일$/);
  await chartHead(page, 1).locator("[data-inline-symbol-trigger]").click();
  await page.getByTestId("inline-symbol-input").fill("005930");
  await page.getByTestId("inline-symbol-input").press("Enter");
  await drawn(cell(page, 1), /^칸 1: 삼성전자 .* 일$/);

  await frameOf(page, "order").locator(".window-panel").dispatchEvent("pointerdown");
  const emptyOrder = frameOf(page, "order").getByTestId("unlinked-empty-state");
  await expect(emptyOrder).toBeVisible();
  await expect(emptyOrder.getByText("그룹 4에 연결된 종목이 없습니다.")).toBeVisible();

  await dotOf(page, "order").click();
  await expect(swatchNote(page)).toHaveText("4 · 이 창만 사용 · 종목 없음");
  await page.keyboard.press("Escape");

  await emptyOrder.getByRole("button", { name: "활성 차트 종목 가져오기 (삼성전자)" }).click();
  await expect(page.getByTestId("order-window")).toHaveAttribute("data-symbol", "005930");

  await frameOf(page, "trades").locator(".window-panel").dispatchEvent("pointerdown");
  const emptyTrades = frameOf(page, "trades").getByTestId("unlinked-empty-state");
  await expect(emptyTrades).toBeVisible();
  await emptyTrades.getByRole("button", { name: "종목 검색" }).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("035720");
  const kakao = dialog.getByRole("option").filter({ hasText: "035720" });
  await expect(kakao).toHaveAttribute("aria-disabled", "false");
  await kakao.click();
  await expect(page.getByTestId("trades-window")).toHaveAttribute("data-symbol", "035720");
});

test("지수 차트가 활성일 때 연동 끔 호가주문을 빈 색으로 바꿔도 지수를 시드하지 않고 빈 복구 화면을 보인다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    chart("cell-0", null, "IDX:001", "D"),
    { id: "order", link: null, kind: "order", venue: "combined" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  await page.goto("/chart");
  await drawn(cell(page, 1), /^칸 1: 코스피 일$/);

  await clickHead(page, headOf(page, "order"));
  await expect(page.getByText("이 창은 주식만 보입니다")).toBeVisible();

  const orderDot = dotOf(page, "order");
  await orderDot.click();
  await swatchNamed(page, "2 · 없음").hover();
  await expect(swatchNote(page)).toHaveText("2 · 아직 이 그룹을 쓰는 창이 없습니다");
  await swatchNamed(page, "2 · 없음").click();

  await expect(page.getByTestId("unlinked-empty-state")).toBeVisible();
  await expect(page.getByText("이 창은 주식만 보입니다")).toHaveCount(0);
  await expect(page.getByTestId("unlinked-empty-state").getByRole("button", { name: "종목 검색" })).toBeVisible();
});

test("연동 글자는 캔버스 창 머리에서 창 이름보다 왼쪽에 놓인다", async ({ page, scenario }) => {
  linkedCharts(scenario);
  await ready(page);
  for (const id of ["cell-0", "watchlist", "screener"]) {
    const canvasHead = headOf(page, id);
    const dot = await boxOf(canvasHead.locator(".link-dot"));
    const title = await boxOf(canvasHead.locator("[data-head-slot=title] > *").first());
    expect(dot.x + dot.width).toBeLessThanOrEqual(title.x + 1);
  }
});

const GROUP_SYMBOLS_KEY = `vv.group-symbols.${DEFAULT_LAYOUT_ID}`;
const documentWrites = (scenario: Scenario) =>
  scenario.requests
    .filter((request) => request.method() !== "GET" && /^\/api\/(layouts|ui-state|watchlists)(\/|$)/.test(new URL(request.url()).pathname))
    .map((request) => `${request.method()} ${new URL(request.url()).pathname}`);

function chartlessGroup(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    chart("cell-0", "a", "000660", "D"),
    chart("cell-1", "b", "005930", "D"),
    { id: "book", link: "c", kind: "book" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
}

test("묶음 종목 기록이 없는 새 브라우저에서는 차트 없는 연동 그룹의 창이 첫 차트의 종목으로 열리고 계정 문서를 저장하지 않는다", async ({ page, scenario, browser }) => {
  chartlessGroup(scenario);
  replyOrderFeeds(scenario, ["000660"]);
  await openChart(page);
  await pollSaved(() => documentWrites(scenario)).toContain("PUT /api/ui-state");
  await expectSaved(page);
  await page.close();

  const newBrowser = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await scenario.install(newBrowser);
    const newPage = await newBrowser.newPage();
    const writesBefore = documentWrites(scenario).length;
    await openChart(newPage);
    await expect(newPage.getByTestId("book-window")).toHaveAttribute("data-symbol", "000660");
    await fixedWait(newPage, 1_500, "자동 저장 디바운스(1초)가 지나도 계정 문서 저장 요청이 나가지 않는지 본다");
    expect(documentWrites(scenario).slice(writesBefore)).toEqual([]);
  } finally {
    await newBrowser.close();
  }
});

test("묶음 종목 기록이 있는 브라우저에서는 차트 없는 연동 그룹의 창이 기록한 종목으로 열린다", async ({ page, scenario }) => {
  chartlessGroup(scenario);
  replyOrderFeeds(scenario, ["035420"]);
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [GROUP_SYMBOLS_KEY, JSON.stringify({ v: 1, symbols: { c: "035420" } })] as const);
  await openChart(page);
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", "035420");
});
