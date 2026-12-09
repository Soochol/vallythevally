import type { Page } from "@playwright/test";
import { HEATMAP_TABLE, heatmapQuote, seedHeatmapThemes, type HeatmapTable } from "./fixtures/heatmap-data";
import { expect, pollSaved, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000" });

const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const VALUE_BUTTON: Record<string, string> = { "테마 순서": "정렬", "종목 정렬": "정렬", 배치: "배치", "칸 크기": "칸 크기", "색 범위": "색 범위" };
async function valueGroup(page: Page, name: string) {
  const button = VALUE_BUTTON[name]!;
  const dialog = page.getByRole("dialog", { name: button, exact: true });
  if (!(await dialog.isVisible())) await main(page).getByRole("button", { name: new RegExp(`^${button}`) }).click();
  return dialog.getByRole("group", { name });
}
const overview = (page: Page) => main(page).getByRole("region", { name: "히트맵 요약" });
const tile = (page: Page, code: string) => main(page).locator(`.hm-tile[data-code="${code}"]`);
const table = (): HeatmapTable => structuredClone(HEATMAP_TABLE);
const watched = (scenario: Scenario, code: string) => scenario.live.messages.some((m) => m.type === "watch" && m.symbols.includes(code));

async function countOverviewRenders(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen = new WeakMap<object, unknown>();
    const w = window as unknown as Record<string, unknown>;
    w.__overviewRenders = 0;
    const noop = () => undefined;
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers: new Map(),
      inject: () => 1,
      checkDCE: noop,
      onCommitFiberUnmount: noop,
      onScheduleFiberRoot: noop,
      onPostCommitFiberRoot: noop,
      onCommitFiberRoot: (_id: number, root: { current: unknown }) => {
        type Fiber = { child: Fiber | null; sibling: Fiber | null; return: Fiber | null; stateNode: unknown; memoizedProps: unknown };
        const start = root.current as Fiber;
        let fiber: Fiber | null = start;
        while (fiber) {
          const node = fiber.stateNode;
          if (node instanceof HTMLElement && node.classList.contains("hm-overview")) {
            if (seen.get(node) !== fiber.memoizedProps) {
              w.__overviewRenders = ((w.__overviewRenders as number) ?? 0) + 1;
              seen.set(node, fiber.memoizedProps);
            }
          }
          if (fiber.child) fiber = fiber.child;
          else {
            while (fiber && fiber !== start && !fiber.sibling) fiber = fiber.return;
            fiber = fiber && fiber !== start ? fiber.sibling : null;
          }
        }
      },
    };
  });
}

test("요약 띠가 상승·하락 수와 강한·약한 테마를 보이고 시세 프레임이 와도 다시 그려지지 않는다", async ({ page, scenario }) => {
  const rows = table();
  seedHeatmapThemes(scenario, rows);
  await countOverviewRenders(page);
  await page.goto("/heatmap?view=board");
  await expect(overview(page)).toBeVisible();
  await expect(overview(page)).toContainText("▲2");
  await expect(overview(page)).toContainText("▼2");
  await expect(overview(page)).toContainText("지주");
  await expect(overview(page)).toContainText("반도체");
  await pollSaved(() => watched(scenario, "000660")).toBe(true);

  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.evaluate(() => {
    (window as unknown as Record<string, number>).__overviewRenders = 0;
  });

  rows["000660"] = { rate: 9.2, traded: 200_000 };
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [heatmapQuote("000660", rows["000660"], "realtime")] });
  await expect(tile(page, "000660")).toHaveAccessibleName("SK하이닉스 +9.20%");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  const renders = await page.evaluate(() => (window as unknown as Record<string, number>).__overviewRenders);
  expect(renders).toBe(0);
});

test("칩을 누르면 테마가 확대되고 Esc·전체 테마·뒤로 가기로 풀리며 초점이 그 테마로 돌아간다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=board");
  const chip = overview(page).locator('.hm-chip[data-theme-chip="chips"]');
  await chip.click();
  await expect(page).toHaveURL(/[?&]zoom=chips(&|$)/);
  await expect(chip).toHaveAttribute("aria-current", "true");
  await expect(main(page).getByRole("region", { name: "반도체 확대" })).toBeVisible();
  await expect((await valueGroup(page, "테마 순서")).getByRole("button", { name: "내 순서" })).toBeDisabled();
  await page.keyboard.press("Escape");

  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/[?&]zoom=/);
  await expect(main(page).getByRole("button", { name: "반도체 확대" })).toBeFocused();

  await chip.click();
  await expect(page).toHaveURL(/[?&]zoom=chips(&|$)/);
  await main(page).getByRole("button", { name: "‹ 전체 테마" }).click();
  await expect(page).not.toHaveURL(/[?&]zoom=/);
  await expect(main(page).getByRole("button", { name: "반도체 확대" })).toBeFocused();

  await chip.click();
  await expect(page).toHaveURL(/[?&]zoom=chips(&|$)/);
  await expect(main(page).getByRole("region", { name: "반도체 확대" })).toBeVisible();
  await page.goBack();
  await expect(page).not.toHaveURL(/[?&]zoom=/);
  await expect(main(page).getByRole("button", { name: "반도체 확대" })).toBeFocused();
});

test("없는 테마 id의 zoom 주소로 열면 전체 화면이 보이고 주소에서 zoom이 빠진다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=board&zoom=no-such-theme");
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]zoom=/);
});

test("확대 화면 옆 목록에서 종목을 빼면 지도에서도 사라지고 되돌리기로 돌아온다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=list&zoom=chips");
  const zoom = main(page).getByRole("region", { name: "반도체 확대" });
  await expect(zoom.locator('.hm-tile[data-code="000660"]')).toBeVisible();
  const sideRow = zoom.locator('.hm-list-row[data-code="000660"]');
  await sideRow.hover();
  await expect(sideRow.locator(".hm-list-rm")).toHaveCount(0);
  await sideRow.click({ button: "right" });
  await page.getByRole("menu", { name: "SK하이닉스 칸 동작" }).getByRole("menuitem", { name: "이 테마에서 빼기" }).click();
  await expect(zoom.locator('.hm-tile[data-code="000660"]')).toHaveCount(0);
  await expect(zoom.locator('.hm-list-row[data-code="000660"]')).toHaveCount(0);

  await page.locator(".ui-toast").last().getByRole("button", { name: /되돌리기/ }).click();
  await expect(zoom.locator('.hm-tile[data-code="000660"]')).toBeVisible();
  await expect(zoom.locator('.hm-list-row[data-code="000660"]')).toBeVisible();
});

test("확대 중 30초 보드가 다시 와도 확대 화면이 유지된다", async ({ page, scenario }) => {
  const rows = table();
  const asked = seedHeatmapThemes(scenario, rows);
  await page.clock.install({ time: scenario.now });
  await page.goto("/heatmap?view=board&zoom=chips");
  const zoom = main(page).getByRole("region", { name: "반도체 확대" });
  await expect(zoom.locator('.hm-tile[data-code="005930"]')).toBeVisible();
  const before = asked.length;

  await page.clock.runFor(35_000);
  await pollSaved(() => asked.length).toBeGreaterThan(before);
  await expect(page).toHaveURL(/[?&]zoom=chips(&|$)/);
  await expect(zoom).toBeVisible();
  await expect(zoom.locator('.hm-tile[data-code="005930"]')).toBeVisible();
});

test("현재가 요청이 끝나기 전에도 타일 카드는 보드의 현재가를 보인다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  const quotes = scenario.hold("/api/quotes");
  await page.goto("/heatmap?view=board&order=custom&size=equal");
  await quotes.received;
  await tile(page, "005930").focus();
  await expect(page.getByRole("tooltip")).toContainText("현재가102,000");
  await tile(page, "086520").focus();
  await expect(page.getByRole("tooltip")).toContainText("현재가96,000");
});

test("지도에서 방향키로 초점이 옮겨 가고 Shift+F10과 터치 길게 누르기로 메뉴가 열린다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.clock.install({ time: scenario.now });
  await page.goto("/heatmap?view=board&order=custom&size=equal");
  const first = tile(page, "005930");
  const second = tile(page, "000660");
  await expect(first).toBeVisible();
  await first.focus();
  await expect(first).toHaveAttribute("tabindex", "0");
  await expect(second).toHaveAttribute("tabindex", "-1");
  await expect(page.getByRole("tooltip")).toContainText("누르기 차트로 · 우클릭 메뉴");

  const firstBox = (await first.boundingBox())!;
  const secondBox = (await second.boundingBox())!;
  await page.keyboard.press(secondBox.x > firstBox.x ? "ArrowRight" : "ArrowDown");
  await expect(second).toBeFocused();
  await expect(second).toHaveAttribute("tabindex", "0");
  await expect(first).toHaveAttribute("tabindex", "-1");

  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  const box = (await second.boundingBox())!;
  await second.dispatchEvent("pointerdown", { pointerType: "touch", clientX: box.x + 10, clientY: box.y + 10 });
  await page.clock.runFor(550);
  await second.dispatchEvent("pointerup", { pointerType: "touch", clientX: box.x + 10, clientY: box.y + 10 });
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page).toHaveURL(/\/heatmap/);
});
