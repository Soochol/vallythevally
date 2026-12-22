import type { Page } from "@playwright/test";
import type { HeatmapThemes } from "../src/api/generated/HeatmapThemes";
import { boardOf } from "../dev/fakeHeatmapBoard";
import { ATLAS_TILE_CAP } from "../src/features/heatmap-page/atlas";
import { MAX_THEMES, MAX_THEME_SYMBOLS } from "../src/lib/heatmapThemes";
import { HEATMAP_TABLE, heatmapQuote, QUOTED_AT, seedHeatmapThemes, type HeatmapTable } from "./fixtures/heatmap-data";
import { expect, pollSaved, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const VALUE_BUTTON: Record<string, string> = { "테마 순서": "정렬", "종목 정렬": "정렬", 배치: "배치", "칸 크기": "칸 크기", "색 범위": "색 범위", 모양: "모양" };
async function valueGroup(page: Page, name: string) {
  const button = VALUE_BUTTON[name]!;
  const dialog = page.getByRole("dialog", { name: button, exact: true });
  if (!(await dialog.isVisible())) await main(page).getByRole("button", { name: new RegExp(`^${button}`) }).click();
  return dialog.getByRole("group", { name });
}
const atlas = (page: Page) => main(page).getByRole("region", { name: "통합 지도" });
const watched = (scenario: Scenario, code: string) => scenario.live.messages.some((m) => m.type === "watch" && m.symbols.includes(code));

async function countThemeTileRenders(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen = new WeakMap<object, unknown>();
    const counts: Record<string, number> = {};
    const w = window as unknown as Record<string, unknown>;
    w.__atlasTileRenders = counts;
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
          const node: unknown = fiber.stateNode;
          if (node instanceof HTMLElement && node.classList.contains("hm-tile") && node.dataset.code) {
            if (seen.get(node) !== fiber.memoizedProps) {
              const key = `${node.dataset.theme ?? ""}:${node.dataset.code}`;
              counts[key] = (counts[key] ?? 0) + 1;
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

const renderCounts = (page: Page) => page.evaluate(() => ({ ...((window as unknown as { __atlasTileRenders: Record<string, number> }).__atlasTileRenders) }));
const resetCounts = (page: Page) => page.evaluate(() => {
  const counts = (window as unknown as { __atlasTileRenders: Record<string, number> }).__atlasTileRenders;
  for (const key of Object.keys(counts)) delete counts[key];
});
const settled = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

test("통합 지도는 테마 머리와 접힌 칸으로 확대하고 빈 테마를 아래에 두며 테마 순서를 끈다", async ({ page, scenario }) => {
  const rows: HeatmapTable = {
    ...structuredClone(HEATMAP_TABLE),
    "900001": { rate: 0, traded: 50 },
  };
  const themes: HeatmapThemes = {
    revision: 100,
    themes: [
      { id: "chips", name: "반도체", symbols: ["005930", "000660"] },
      { id: "holdings", name: "지주", symbols: ["028260", "086520"] },
      { id: "tiny", name: "소형", symbols: ["900001"] },
      { id: "empty", name: "빈테마", symbols: [] },
    ],
  };
  seedHeatmapThemes(scenario, rows, themes);
  await page.goto("/heatmap?view=board");

  await expect(atlas(page)).toBeVisible();
  await expect((await valueGroup(page, "배치")).getByRole("button", { name: "통합" })).toHaveAttribute("aria-pressed", "true");
  await expect((await valueGroup(page, "테마 순서")).getByRole("button", { name: "내 순서" })).toBeDisabled();
  await page.keyboard.press("Escape");

  const chipsHead = atlas(page).locator('[data-atlas-theme="chips"] .hm-atlas-head');
  await expect(chipsHead).toBeVisible();
  await chipsHead.click();
  await expect(page).toHaveURL(/[?&]zoom=chips(&|$)/);
  await expect(main(page).getByRole("region", { name: "반도체 확대" })).toBeVisible();
  await expect((await valueGroup(page, "배치")).getByRole("button", { name: "테마별" })).toBeDisabled();
  await page.keyboard.press("Escape");

  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/[?&]zoom=/);
  await expect(chipsHead).toBeFocused();

  const tinyAgg = atlas(page).locator('[data-atlas-theme="tiny"][data-atlas-collapsed="true"] .hm-atlas-agg');
  await expect(tinyAgg).toBeVisible();
  await tinyAgg.click();
  await expect(page).toHaveURL(/[?&]zoom=tiny(&|$)/);
  await expect(main(page).getByRole("region", { name: "소형 확대" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/[?&]zoom=/);
  await expect(tinyAgg).toBeFocused();

  const emptyNote = atlas(page).locator(".hm-atlas-empty-list");
  await expect(emptyNote).toContainText("종목이 없는 테마:");
  await emptyNote.getByRole("button", { name: "빈테마" }).click();
  await expect(page).toHaveURL(/[?&]zoom=empty(&|$)/);
  await expect(main(page).getByText("이 테마에 종목이 없습니다").first()).toBeVisible();
  await page.keyboard.press("Escape");

  await (await valueGroup(page, "배치")).getByRole("button", { name: "테마별" }).click();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/[?&]map=themes(&|$)/);
  await expect(main(page).getByRole("region", { name: "반도체 지도" })).toBeVisible();
  await expect((await valueGroup(page, "테마 순서")).getByRole("button", { name: "내 순서" })).toBeEnabled();

  await (await valueGroup(page, "배치")).getByRole("button", { name: "통합" }).click();
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/[?&]map=/);
  await expect(atlas(page)).toBeVisible();
});

test("오른 테마는 0% 선 위에, 내린 테마는 아래에 놓이고 첫 줄이 둘을 한 문장으로 말한다", async ({ page, scenario }) => {
  const themes: HeatmapThemes = {
    revision: 100,
    themes: [
      { id: "falling", name: "은행", symbols: ["086520"] },
      { id: "rising", name: "반도체", symbols: ["005930"] },
    ],
  };
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE), themes);
  await page.goto("/heatmap?view=board");

  await expect(main(page).getByText("반도체가 가장 많이 올랐고 은행이 가장 많이 내렸습니다")).toBeVisible();
  const line = (await atlas(page).locator(".hm-zero-line").boundingBox())!;
  const rising = (await atlas(page).locator('[data-atlas-theme="rising"]').boundingBox())!;
  const falling = (await atlas(page).locator('[data-atlas-theme="falling"]').boundingBox())!;
  expect(rising.y + rising.height).toBeLessThanOrEqual(line.y + 1);
  expect(falling.y).toBeGreaterThanOrEqual(line.y + line.height - 1);
});

test("모양을 전광판으로 바꾸면 칸이 점으로 채워지고 새로 열어도 남는다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  await page.goto("/heatmap?view=board");
  const tile = atlas(page).locator(".hm-tile").first();
  await expect(tile).toHaveCSS("background-image", "none");

  await (await valueGroup(page, "모양")).getByRole("button", { name: "전광판" }).click();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/[?&]look=led(&|$)/);
  await expect(tile).toHaveCSS("background-image", /radial-gradient/);

  await page.goto("/heatmap");
  await expect(main(page).getByRole("button", { name: "모양 전광판" })).toBeVisible();
  await expect(tile).toHaveCSS("background-image", /radial-gradient/);
});

test("통합 지도에서 한 종목의 시세 프레임은 그 종목이 속한 테마 칸만 다시 그린다", async ({ page, scenario }) => {
  const rows = structuredClone(HEATMAP_TABLE);
  const themes: HeatmapThemes = {
    revision: 100,
    themes: [
      { id: "chips", name: "반도체", symbols: ["005930", "000660"] },
      { id: "holdings", name: "지주", symbols: ["005930", "028260", "086520"] },
    ],
  };
  seedHeatmapThemes(scenario, rows, themes);
  await countThemeTileRenders(page);
  await page.goto("/heatmap?view=board");

  await expect(atlas(page).locator('.hm-tile[data-code="005930"]')).toHaveCount(2);
  await expect(atlas(page).locator(".hm-tile")).toHaveCount(5);
  await pollSaved(() => watched(scenario, "005930")).toBe(true);
  await settled(page);
  await resetCounts(page);

  rows["005930"] = { rate: 7.5, traded: 300_000 };
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [heatmapQuote("005930", rows["005930"], "realtime")] });
  await expect(atlas(page).locator('.hm-tile[data-theme="chips"][data-code="005930"]')).toHaveAccessibleName("삼성전자 +7.50%");
  await expect(atlas(page).locator('.hm-tile[data-theme="holdings"][data-code="005930"]')).toHaveAccessibleName("삼성전자 +7.50%");
  await settled(page);

  const sharedCounts = await renderCounts(page);
  expect(sharedCounts).toEqual({ "chips:005930": 1, "holdings:005930": 1 });

  await resetCounts(page);
  rows["000660"] = { rate: -5.5, traded: 200_000 };
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [heatmapQuote("000660", rows["000660"], "realtime")] });
  await expect(atlas(page).locator('.hm-tile[data-theme="chips"][data-code="000660"]')).toHaveAccessibleName("SK하이닉스 −5.50%");
  await settled(page);

  const singleCounts = await renderCounts(page);
  expect(singleCounts).toEqual({ "chips:000660": 1 });
});

test("테마 100개×종목 60개 보드에서 통합 지도 종목 칸 수가 상한 이하이고 시세 프레임은 해당 칸만 다시 그린다", async ({ page, scenario }) => {
  const table: HeatmapTable = {};
  const names = new Map<string, string>();
  const themeList: HeatmapThemes["themes"] = [];

  for (let t = 0; t < MAX_THEMES; t += 1) {
    const symbols: string[] = [];
    const baseTraded = Math.round(500_000 / Math.pow(t + 1, 1.35));
    for (let s = 0; s < MAX_THEME_SYMBOLS; s += 1) {
      const code = String(300_000 + t * MAX_THEME_SYMBOLS + s);
      symbols.push(code);
      names.set(code, `종목${t}-${s}`);
      table[code] = {
        rate: Math.round(((((t * 17 + s * 31) % 21) - 10) * 0.65) * 100) / 100,
        traded: Math.max(100, Math.round(baseTraded / (s + 1))),
      };
    }
    themeList.push({ id: `t-${t}`, name: `테마${t + 1}`, symbols });
  }

  const doc: HeatmapThemes = { revision: 100, themes: themeList };
  scenario.documents.saveHeatmapThemes(doc);
  scenario.on("/api/quotes", (request) => {
    const symbols = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",");
    return { body: symbols.flatMap((symbol) => (table[symbol] ? [heatmapQuote(symbol, table[symbol])] : [])) };
  });
  scenario.on("/api/heatmap/board", () => {
    const memberOf = (code: string) => {
      const row = table[code];
      return row ? { symbol: code, name: names.get(code) ?? code, price: heatmapQuote(code, row).price, changeRate: row.rate, tradedMillionWon: row.traded } : null;
    };
    return { body: boardOf(scenario.documents.heatmapThemes(), memberOf, "rate", QUOTED_AT) };
  });

  await countThemeTileRenders(page);
  const startMs = Date.now();
  await page.goto("/heatmap?view=board");
  await expect(atlas(page).locator(".hm-atlas-cell")).toHaveCount(MAX_THEMES);
  const firstRenderMs = Date.now() - startMs;

  const tileCount = await atlas(page).locator(".hm-tile").count();
  const collapsedCount = await atlas(page).locator('[data-atlas-collapsed="true"]').count();
  expect(tileCount).toBeGreaterThan(0);
  expect(tileCount).toBeLessThanOrEqual(ATLAS_TILE_CAP);
  expect(collapsedCount).toBeGreaterThan(0);

  const target = "300000";
  await expect(atlas(page).locator(`.hm-tile[data-code="${target}"]`)).toHaveCount(1);
  await pollSaved(() => watched(scenario, target)).toBe(true);
  await settled(page);
  await resetCounts(page);

  table[target] = { rate: 11.25, traded: table[target]!.traded };
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [heatmapQuote(target, table[target]!, "realtime")] });
  await expect(atlas(page).locator(`.hm-tile[data-code="${target}"]`)).toHaveAccessibleName("종목0-0 +11.25%");
  await settled(page);

  const counts = await renderCounts(page);
  expect(counts).toEqual({ [`t-0:${target}`]: 1 });
  test.info().annotations.push({
    type: "atlas-perf",
    description: JSON.stringify({ cap: ATLAS_TILE_CAP, firstRenderMs, tileCount, collapsedCount, quoteRenders: Object.keys(counts).length }),
  });
});
