import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DENSITY_STORAGE_KEY } from "../src/persist/density";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, test, windowTabs } from "./harness";

test.use({ viewport: { width: 1440, height: 900 } });

const CODES = Array.from({ length: 80 }, (_, i) => String(950_000 + i * 10));
const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const rows = (page: Page) => panel(page).locator("li[data-code]");
const root = (page: Page) => page.locator("html");
const frames = (page: Page): Locator[] => [page.getByRole("toolbar", { name: "차트 도구 막대" }), windowTabs(page).first(), page.locator("footer.status-bar")];

type DensityLabel = "초촘촘" | "촘촘" | "보통" | "여유";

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
  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(rows(page).first()).toBeVisible();
}

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "시스템 설정", exact: true }).click();
  await dialog(page).getByRole("tab", { name: /^일반/ }).click();
}

const density = (page: Page, name: DensityLabel) => dialog(page).getByRole("radio", { name, exact: true });

const rowHeight = (page: Page) => rows(page).first().evaluate((el) => Math.round(el.getBoundingClientRect().height));
const tradeRowHeight = (page: Page) => page.getByTestId("trade-row").first().evaluate((el) => Math.round(el.getBoundingClientRect().height));

const visibleRows = (page: Page) =>
  panel(page).getByRole("list").evaluate((list) => {
    const frame = (list.closest(".overflow-y-auto") ?? list).getBoundingClientRect();
    return [...list.querySelectorAll("li[data-code]")].filter((li) => {
      const box = li.getBoundingClientRect();
      return box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1;
    }).length;
  });

const heights = (page: Page) => Promise.all(frames(page).map((frame) => frame.evaluate((el) => el.getBoundingClientRect().height)));

test("저장된 값이 없는 처음에는 촘촘 28px 줄이고 일반 메뉴에 4단계 목록 밀도와 화면 배율 안내가 보인다", async ({ scenario, page }) => {
  seed(scenario);
  await open(page);
  await expect(root(page)).toHaveAttribute("data-density", "compact");
  await expect.poll(() => rowHeight(page)).toBe(28);
  await openSettings(page);
  await expect(density(page, "촘촘")).toBeChecked();
  await expect(density(page, "초촘촘")).not.toBeChecked();
  await expect(density(page, "보통")).not.toBeChecked();
  await expect(density(page, "여유")).not.toBeChecked();
  const zoomRegion = dialog(page).getByRole("region", { name: "화면 배율" });
  await expect(zoomRegion).toBeVisible();
  await expect(zoomRegion).toContainText("글자와 화면 전체 크기는 확대/축소로 바꿉니다");
});

test("네 단계 목록 밀도를 고르면 대화상자를 닫지 않아도 관심종목과 체결 창 줄 높이가 즉시 바뀐다", async ({ scenario, page }) => {
  seedWithTrades(scenario);
  await open(page);
  const compactRows = await visibleRows(page);

  await openSettings(page);
  await density(page, "초촘촘").click();
  await expect(dialog(page)).toBeVisible();
  await expect(root(page)).toHaveAttribute("data-density", "ultra");
  await expect.poll(() => rowHeight(page)).toBe(24);
  expect(await visibleRows(page)).toBeGreaterThan(compactRows);

  await density(page, "보통").click();
  await expect(root(page)).toHaveAttribute("data-density", "normal");
  await expect.poll(() => rowHeight(page)).toBe(32);

  await density(page, "여유").click();
  await expect(root(page)).toHaveAttribute("data-density", "spacious");
  await expect.poll(() => rowHeight(page)).toBe(36);
  const spaciousRows = await visibleRows(page);
  expect(spaciousRows).toBeLessThan(compactRows);

  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await windowTabs(page).getByRole("tab", { name: /^체결/ }).click();
  await expect(page.getByTestId("trade-row").first()).toBeVisible();
  await expect.poll(() => tradeRowHeight(page)).toBe(28);

  await openSettings(page);
  await density(page, "보통").click();
  await expect.poll(() => tradeRowHeight(page)).toBe(24);
  await density(page, "촘촘").click();
  await expect.poll(() => tradeRowHeight(page)).toBe(21);
  await density(page, "초촘촘").click();
  await expect.poll(() => tradeRowHeight(page)).toBe(18);
});

test("이전 localStorage 값 default를 보통 32px로 읽고 여유로 바꾼 뒤 새로 고침해도 36px이 유지된다", async ({ scenario, page }) => {
  seed(scenario);
  await page.addInitScript((key) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, "default");
  }, DENSITY_STORAGE_KEY);
  await open(page);
  await expect(root(page)).toHaveAttribute("data-density", "normal");
  await expect.poll(() => rowHeight(page)).toBe(32);

  await openSettings(page);
  await expect(density(page, "보통")).toBeChecked();
  await density(page, "여유").click();
  await expect.poll(() => rowHeight(page)).toBe(36);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(root(page)).toHaveAttribute("data-density", "spacious");
  await expect.poll(() => rowHeight(page)).toBe(36);
  await openSettings(page);
  await expect(density(page, "여유")).toBeChecked();
});

test("초촘촘과 여유에서도 위 막대와 탭 줄과 상태 줄의 높이는 그대로다", async ({ scenario, page }) => {
  seed(scenario);
  await open(page);
  await expect.poll(() => rowHeight(page)).toBe(28);
  const compact = await heights(page);
  await openSettings(page);
  await density(page, "여유").click();
  await expect.poll(() => rowHeight(page)).toBe(36);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await heights(page)).toEqual(compact);

  await openSettings(page);
  await density(page, "초촘촘").click();
  await expect.poll(() => rowHeight(page)).toBe(24);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await heights(page)).toEqual(compact);
});

test("초촘촘에서 보이는 모든 글자가 11px 이상이다", async ({ scenario, page }) => {
  seed(scenario);
  await open(page);
  await openSettings(page);
  await density(page, "초촘촘").click();
  await expect.poll(() => rowHeight(page)).toBe(24);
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
  await density(page, "보통").click();
  await expect.poll(() => rowHeight(page)).toBe(32);
  const fresh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await scenario.install(fresh);
    const other = await fresh.newPage();
    await open(other);
    await expect(root(other)).toHaveAttribute("data-density", "compact");
    await expect.poll(() => rowHeight(other)).toBe(28);
  } finally {
    await fresh.close();
  }
});

test("저장소를 쓸 수 없어도 촘촘 28px로 그리고 오류 화면이 뜨지 않는다", async ({ scenario, page }) => {
  seed(scenario);
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new DOMException("denied", "SecurityError"); } });
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  await expect(root(page)).toHaveAttribute("data-density", "compact");
  await expect.poll(() => rowHeight(page)).toBe(28);
  await expect(cell(page)).toBeVisible();
  await openSettings(page);
  await density(page, "보통").click();
  await expect.poll(() => rowHeight(page)).toBe(32);
  expect(errors).toEqual([]);
});
