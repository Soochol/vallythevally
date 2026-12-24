import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { ORDER_SETTINGS_VERSION } from "../src/layout/windows/orderSettings";
import { DENSITY_STORAGE_KEY, densityStep, type Density } from "../src/persist/density";
import { type Scenario, activateWindow, cell, DEFAULT_LAYOUT_ID, expect, test } from "./harness";
import { openPhoneMoreItem } from "./phone";
import { openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 } });

const CODES = Array.from({ length: 80 }, (_, i) => String(950_000 + i * 10));
const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const rows = (page: Page) => panel(page).locator("li[data-code]");
const root = (page: Page) => page.locator("html");
const frames = (page: Page): Locator[] => [page.getByRole("toolbar", { name: "차트 도구 막대" }), page.locator("[data-window-header]").first(), page.locator("footer.status-bar")];

function seed(scenario: Scenario) {
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "all", name: "기본", symbols: CODES }] });
}

function seedWithTrades(scenario: Scenario) {
  seed(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    ...layout.windows,
    { id: "trades", link: null, kind: "trades" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", {
    body: {
      symbol: "005930",
      venue: "combined",
      trades: [
        { time: "10:00:03", price: 71_300, quantity: 20, exchange: "krx" },
        { time: "10:00:02", price: 71_200, quantity: -15, exchange: "krx" },
      ],
      skippedRows: 0,
    },
  });
}

async function open(page: Page) {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(rows(page).first()).toBeVisible();
}

async function openSettings(page: Page) {
  await openSystemSettings(page);
  await dialog(page).getByRole("tab", { name: /^화면/ }).click();
}

const densitySlider = (page: Page) => dialog(page).getByRole("slider", { name: "목록 밀도", exact: true });
const densityReadout = (page: Page) => dialog(page).getByTestId("density-readout");
const densityTicks = (page: Page) => dialog(page).getByTestId("density-ticks").locator("> *");
const densityReset = (page: Page) => dialog(page).getByRole("button", { name: "처음 값", exact: true });

async function setDensity(page: Page, target: Density) {
  await densitySlider(page).fill(String(densityStep(target)));
}

const rowHeight = (page: Page) => rows(page).first().evaluate((el) => Math.round(el.getBoundingClientRect().height));
const rowNameFontSize = (page: Page) => rows(page).first().locator("b").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
const tradeRowHeight = (page: Page) => page.getByTestId("trade-row").first().evaluate((el) => Math.round(el.getBoundingClientRect().height));
const tradeRowFontSize = (page: Page) => page.getByTestId("trade-row").first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));

const visibleRows = (page: Page) =>
  panel(page).getByRole("list").evaluate((list) => {
    const frame = (list.closest(".overflow-y-auto") ?? list).getBoundingClientRect();
    return [...list.querySelectorAll("li[data-code]")].filter((li) => {
      const box = li.getBoundingClientRect();
      return box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1;
    }).length;
  });

const heights = (page: Page) => Promise.all(frames(page).map((frame) => frame.evaluate((el) => el.getBoundingClientRect().height)));

test("저장된 값이 없는 처음에는 촘촘 46px 두 줄 행이고 일반 메뉴에 6단계 밀도 슬라이더와 화면 배율 안내가 보인다", async ({ scenario, page }) => {
  seed(scenario);
  await open(page);
  await expect(root(page)).toHaveAttribute("data-density", "compact");
  await expect.poll(() => rowHeight(page)).toBe(46);
  await openSettings(page);
  await expect(densitySlider(page)).toHaveValue("4");
  await expect(densityTicks(page)).toHaveCount(6);
  await expect(densityReadout(page)).toContainText("촘촘");
  await expect(densitySlider(page)).toHaveAttribute("aria-valuetext", "촘촘 · 목록 26px · 체결·호가 21px · 글자 14px");
  await expect(dialog(page).getByTestId("screen-specimen")).toBeVisible();
  await expect(densityReset(page)).toHaveCount(0);
  const zoomRegion = dialog(page).getByRole("region", { name: "화면 배율" });
  await expect(zoomRegion).toBeVisible();
  await expect(zoomRegion).toContainText("전체 크기는 확대/축소로 바꿉니다. 목록 밀도와 곱해집니다");
});

test("여섯 단계 목록 밀도 슬라이더를 움직이면 대화상자를 닫지 않아도 관심종목과 체결 창 줄 높이가 즉시 바뀌고 기본값 복원이 동작한다", async ({ scenario, page }) => {
  seedWithTrades(scenario);
  await open(page);
  const compactRows = await visibleRows(page);

  await openSettings(page);
  await setDensity(page, "nano");
  await expect(dialog(page)).toBeVisible();
  await expect(root(page)).toHaveAttribute("data-density", "nano");
  await expect(densityReadout(page)).toContainText("최대 밀집");
  await expect(densitySlider(page)).toHaveAttribute("aria-valuetext", "최대 밀집 · 목록 16px · 체결·호가 14px · 글자 11px");
  await expect(densityReset(page)).toBeVisible();
  await expect.poll(() => rowHeight(page)).toBe(36);
  await expect.poll(() => rowNameFontSize(page)).toBe(11);

  await setDensity(page, "micro");
  await expect(root(page)).toHaveAttribute("data-density", "micro");
  await expect(densitySlider(page)).toHaveAttribute("aria-valuetext", "밀집 · 목록 20px · 체결·호가 16px · 글자 12px");
  await expect.poll(() => rowHeight(page)).toBe(40);
  await expect.poll(() => rowNameFontSize(page)).toBe(12);
  expect(await visibleRows(page)).toBeGreaterThan(compactRows);

  await setDensity(page, "ultra");
  await expect(root(page)).toHaveAttribute("data-density", "ultra");
  await expect.poll(() => rowHeight(page)).toBe(44);
  await expect.poll(() => rowNameFontSize(page)).toBe(13);

  await setDensity(page, "normal");
  await expect(root(page)).toHaveAttribute("data-density", "normal");
  await expect.poll(() => rowHeight(page)).toBe(52);
  await expect.poll(() => rowNameFontSize(page)).toBe(14);

  await setDensity(page, "spacious");
  await expect(root(page)).toHaveAttribute("data-density", "spacious");
  await expect(densitySlider(page)).toHaveAttribute("aria-valuetext", "여유 · 목록 36px · 체결·호가 28px · 글자 15px");
  await expect.poll(() => rowHeight(page)).toBe(56);
  await expect.poll(() => rowNameFontSize(page)).toBe(15);
  expect(await visibleRows(page)).toBeLessThan(compactRows);

  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await activateWindow(page, "체결");
  await expect(page.getByTestId("trade-row").first()).toBeVisible();
  await expect.poll(() => tradeRowHeight(page)).toBe(28);
  await expect.poll(() => tradeRowFontSize(page)).toBe(15);

  await openSettings(page);
  await setDensity(page, "normal");
  await expect.poll(() => tradeRowHeight(page)).toBe(24);
  await expect.poll(() => tradeRowFontSize(page)).toBe(14);
  await setDensity(page, "ultra");
  await expect.poll(() => tradeRowHeight(page)).toBe(18);
  await expect.poll(() => tradeRowFontSize(page)).toBe(13);
  await setDensity(page, "micro");
  await expect.poll(() => tradeRowHeight(page)).toBe(16);
  await expect.poll(() => tradeRowFontSize(page)).toBe(12);
  await setDensity(page, "nano");
  await expect.poll(() => tradeRowHeight(page)).toBe(14);
  await expect.poll(() => tradeRowFontSize(page)).toBe(11);

  await densityReset(page).click();
  await expect(root(page)).toHaveAttribute("data-density", "compact");
  await expect(densitySlider(page)).toHaveValue("4");
  await expect(densityReset(page)).toHaveCount(0);
  await expect.poll(() => tradeRowHeight(page)).toBe(21);
  await expect.poll(() => tradeRowFontSize(page)).toBe(14);
});

test("키보드 방향키와 Home·End로 슬라이더 단계를 이동할 수 있다", async ({ scenario, page }) => {
  seed(scenario);
  await open(page);
  await openSettings(page);
  const slider = densitySlider(page);
  await slider.focus();

  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("5");
  await expect(root(page)).toHaveAttribute("data-density", "normal");

  await page.keyboard.press("End");
  await expect(slider).toHaveValue("6");
  await expect(root(page)).toHaveAttribute("data-density", "spacious");

  await page.keyboard.press("Home");
  await expect(slider).toHaveValue("1");
  await expect(root(page)).toHaveAttribute("data-density", "nano");

  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("2");
  await expect(root(page)).toHaveAttribute("data-density", "micro");
});

test("이전 localStorage 값 default를 보통 52px로 읽고 여유로 바꾼 뒤 새로 고침해도 56px이 유지된다", async ({ scenario, page }) => {
  seed(scenario);
  await page.addInitScript((key) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, "default");
  }, DENSITY_STORAGE_KEY);
  await open(page);
  await expect(root(page)).toHaveAttribute("data-density", "normal");
  await expect.poll(() => rowHeight(page)).toBe(52);

  await openSettings(page);
  await expect(densitySlider(page)).toHaveValue("5");
  await setDensity(page, "spacious");
  await expect.poll(() => rowHeight(page)).toBe(56);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(root(page)).toHaveAttribute("data-density", "spacious");
  await expect.poll(() => rowHeight(page)).toBe(56);
  await openSettings(page);
  await expect(densitySlider(page)).toHaveValue("6");
});

for (const removed of ["relaxed", "max"]) {
  test(`없앤 단계 ${removed}로 저장된 목록 밀도와 고정 호가 간격은 여유로 읽는다`, async ({ scenario, page }) => {
    seedWithTrades(scenario);
    const ui = scenario.documents.uiState();
    scenario.documents.saveUiState({ ...ui, orderSettings: { version: ORDER_SETTINGS_VERSION, ladderDensity: removed }, revision: ui.revision + 1 });
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [DENSITY_STORAGE_KEY, removed] as const);
    await open(page);
    await expect(root(page)).toHaveAttribute("data-density", "spacious");
    await expect.poll(() => rowHeight(page)).toBe(56);
    await openSettings(page);
    await expect(densitySlider(page)).toHaveValue("6");
    await expect(dialog(page).getByRole("slider", { name: "호가 간격 단계", exact: true })).toHaveAttribute("aria-valuetext", "여유 · 28px 줄 · 글자 15px");
  });
}

test("최대 밀집과 여유에서도 위 막대와 탭 줄과 상태 줄의 높이는 그대로다", async ({ scenario, page }) => {
  seed(scenario);
  await open(page);
  await expect.poll(() => rowHeight(page)).toBe(46);
  const compact = await heights(page);
  await openSettings(page);
  await setDensity(page, "spacious");
  await expect.poll(() => rowHeight(page)).toBe(56);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await heights(page)).toEqual(compact);

  await openSettings(page);
  await setDensity(page, "nano");
  await expect.poll(() => rowHeight(page)).toBe(36);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await heights(page)).toEqual(compact);
});

test("최대 밀집에서 보이는 모든 글자가 11px 이상이다", async ({ scenario, page }) => {
  seed(scenario);
  await open(page);
  await openSettings(page);
  await setDensity(page, "nano");
  await expect.poll(() => rowHeight(page)).toBe(36);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  const small = await page.evaluate(() => {
    const found: string[] = [];
    for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
      const own = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim() !== "");
      const box = el.getBoundingClientRect();
      if (!own || box.width === 0 || box.height === 0) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size < 11) found.push(`${el.tagName.toLowerCase()} ${size}px ${el.textContent!.trim().slice(0, 20)}`);
    }
    return found;
  });
  expect(small).toEqual([]);
});

test("다른 브라우저 문맥은 보통을 고른 문맥이 있어도 촘촘으로 시작한다", async ({ scenario, page, browser }) => {
  seed(scenario);
  await open(page);
  await openSettings(page);
  await setDensity(page, "normal");
  await expect.poll(() => rowHeight(page)).toBe(52);
  const fresh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await scenario.install(fresh);
    const other = await fresh.newPage();
    await open(other);
    await expect(root(other)).toHaveAttribute("data-density", "compact");
    await expect.poll(() => rowHeight(other)).toBe(46);
  } finally {
    await fresh.close();
  }
});

test("저장소를 쓸 수 없어도 촘촘 46px로 그리고 오류 화면이 뜨지 않는다", async ({ scenario, page }) => {
  seed(scenario);
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new DOMException("denied", "SecurityError"); } });
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  await expect(root(page)).toHaveAttribute("data-density", "compact");
  await expect.poll(() => rowHeight(page)).toBe(46);
  await expect(cell(page)).toBeVisible();
  await openSettings(page);
  await setDensity(page, "normal");
  await expect.poll(() => rowHeight(page)).toBe(52);
  expect(errors).toEqual([]);
});

test.describe("360px 모바일 폭", () => {
  test.use({ viewport: { width: 360, height: 800 } });

  test("목록 밀도 슬라이더가 가로 스크롤 없이 표시되고 조작할 수 있다", async ({ scenario, page }) => {
    seed(scenario);
    await page.goto("/chart");
    await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
    await openPhoneMoreItem(page, "화면 설정");
    await expect(densitySlider(page)).toBeVisible();
    await expect(densityReadout(page)).toBeVisible();
    await setDensity(page, "spacious");
    await expect(root(page)).toHaveAttribute("data-density", "spacious");
    await expect(densityReadout(page)).toContainText("여유");
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth - window.innerWidth,
      dialog: document.querySelector<HTMLElement>('[role="dialog"]')?.scrollWidth ?? 0,
      dialogClient: document.querySelector<HTMLElement>('[role="dialog"]')?.clientWidth ?? 0,
    }));
    expect(overflow.doc).toBe(0);
    expect(overflow.dialog).toBeLessThanOrEqual(overflow.dialogClient);
  });
});
