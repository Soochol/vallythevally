import type { Page } from "@playwright/test";
import { boardOf, parseOrder } from "../dev/fakeHeatmapBoard";
import type { HeatmapThemes } from "../src/api/generated/HeatmapThemes";
import type { CatalogTheme } from "../src/api/generated/contract/CatalogTheme";
import type { HeatmapCatalog } from "../src/api/generated/contract/HeatmapCatalog";
import { HEATMAP_NAMES, HEATMAP_TABLE, heatmapQuote, QUOTED_AT, type HeatmapTable } from "./fixtures/heatmap-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expect, pollSaved, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const toast = (page: Page) => page.locator(".ui-toast").last();

const SYNTHETIC_CATALOG_THEMES: readonly CatalogTheme[] = [
  { id: "t-semi", name: "반도체", symbols: ["005930", "000660"] },
  { id: "t-ship", name: "조선", symbols: ["010140", "009540"] },
  { id: "t-eco", name: "이차전지", symbols: ["086520"] },
  ...Array.from({ length: 12 }, (_, index) => ({
    id: `t-synth-${index + 1}`,
    name: `추천테마${index + 1}`,
    symbols: ["005930"],
  })),
];

const SYNTHETIC_CATALOG: HeatmapCatalog = {
  version: 5,
  updatedAtMs: Date.parse("2026-12-03T12:00:00+09:00"),
  themes: [...SYNTHETIC_CATALOG_THEMES],
};

const CATALOG_TABLE: HeatmapTable = {
  ...HEATMAP_TABLE,
  "010140": { rate: 3, traded: 120_000 },
  "009540": { rate: 1, traded: 80_000 },
  "042660": { rate: -2, traded: 40_000 },
};

function setupPublicHeatmap(scenario: Scenario, initial: HeatmapThemes, catalog: HeatmapCatalog = SYNTHETIC_CATALOG) {
  scenario.publicMode.enable(SESSION);
  scenario.documents.saveHeatmapThemes(initial);
  scenario.on("/v1/heatmap/catalog", () => ({ body: catalog }));
  scenario.on("/api/quotes", (request) => {
    const symbols = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",");
    return { body: symbols.flatMap((symbol) => (CATALOG_TABLE[symbol] ? [heatmapQuote(symbol, CATALOG_TABLE[symbol])] : [])) };
  });
  scenario.on("/api/heatmap/board", (request) => {
    const order = parseOrder(new URL(request.url()).searchParams.get("order")) ?? "rate";
    const stored = (scenario.publicMode.documents.body("heatmap_themes", "main") as HeatmapThemes | undefined) ?? { themes: [], revision: 0 };
    const memberOf = (code: string) => {
      const row = CATALOG_TABLE[code];
      return row ? { symbol: code, name: HEATMAP_NAMES[code] ?? code, price: heatmapQuote(code, row).price, changeRate: row.rate, tradedMillionWon: row.traded } : null;
    };
    return { body: boardOf(stored, memberOf, order, QUOTED_AT) };
  });
}

const storedPublicThemes = (scenario: Scenario) =>
  (scenario.publicMode.documents.body("heatmap_themes", "main") as HeatmapThemes | undefined)?.themes ?? [];

test("빈 화면에서 서버 추천 테마 전체 가져오기 후 되돌리기로 빈 화면으로 돌아간다", async ({ page, scenario }) => {
  setupPublicHeatmap(scenario, { revision: 0, themes: [] });
  await page.goto("/heatmap?view=list");

  const reco = main(page).getByRole("group", { name: "서버 추천 테마" });
  await expect(reco).toBeVisible();
  await expect(reco).toContainText("15개 · 종목 17 · 12월 3일 갱신");
  await expect(reco).toContainText("외 3개");

  await reco.getByRole("button", { name: "추천 테마 15개 모두 가져오기" }).click();

  await expect(main(page).locator(".hm-list-group")).toHaveCount(15);
  await pollSaved(() => storedPublicThemes(scenario).length).toBe(15);
  expect(storedPublicThemes(scenario).map((t) => t.id)).not.toContain("t-semi");

  await expect(toast(page)).toContainText("추천 테마 15개를 가져왔습니다.");
  await toast(page).getByRole("button", { name: /되돌리기/ }).click();

  await expect(main(page).getByText("테마가 없습니다")).toBeVisible();
  await pollSaved(() => storedPublicThemes(scenario).length).toBe(0);
});

test("사용 중 화면에서 골라 담기 add-new와 replace 확인·되돌리기가 동작한다", async ({ page, scenario }) => {
  setupPublicHeatmap(scenario, {
    revision: 100,
    themes: [
      { id: "mine-semi", name: "반도체", symbols: ["005930"] },
      { id: "mine-hold", name: "지주", symbols: ["028260"] },
    ],
  });
  await page.goto("/heatmap?view=list");

  await expect(main(page).getByRole("region", { name: "반도체 목록" })).toBeVisible();
  await main(page).getByRole("button", { name: /^테마 추가$/ }).click();
  const pop = page.getByRole("dialog", { name: "테마 추가" });
  await pop.getByRole("button", { name: /서버에서 가져오기/ }).click();

  const dlg = page.getByRole("dialog", { name: "서버 추천 테마 가져오기" });
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText("이미 있음 · 건너뜀");

  await dlg.getByRole("button", { name: "모두 해제" }).click();
  await dlg.getByRole("searchbox", { name: "추천 테마 찾기" }).fill("조선");
  await dlg.getByRole("checkbox", { name: "조선" }).check();
  await dlg.getByRole("button", { name: "1개 가져오기" }).click();

  await expect(dlg).toHaveCount(0);
  await expect(main(page).getByRole("region", { name: "조선 목록" })).toBeVisible();
  await pollSaved(() => storedPublicThemes(scenario).map((t) => [t.name, t.symbols])).toEqual([
    ["반도체", ["005930"]],
    ["지주", ["028260"]],
    ["조선", ["010140", "009540"]],
  ]);

  await main(page).getByRole("button", { name: /^테마 추가$/ }).click();
  await page.getByRole("dialog", { name: "테마 추가" }).getByRole("button", { name: /서버에서 가져오기/ }).click();
  const dlg2 = page.getByRole("dialog", { name: "서버 추천 테마 가져오기" });
  await dlg2.getByRole("button", { name: "모두 해제" }).click();
  await dlg2.getByRole("checkbox", { name: "이차전지" }).check();
  await dlg2.getByRole("radio", { name: /전체 바꾸기/ }).check();

  await dlg2.getByRole("button", { name: "전체 바꾸기…" }).click();
  await expect(dlg2).toContainText("내 테마 3개");
  await dlg2.getByRole("button", { name: "내 테마 3개를 바꾸기" }).click();

  await expect(dlg2).toHaveCount(0);
  await expect(main(page).locator(".hm-list-group")).toHaveCount(1);
  await expect(main(page).getByRole("region", { name: "이차전지 목록" })).toBeVisible();
  await pollSaved(() => storedPublicThemes(scenario).map((t) => t.name)).toEqual(["이차전지"]);

  await toast(page).getByRole("button", { name: /되돌리기/ }).click();
  await expect(main(page).locator(".hm-list-group")).toHaveCount(3);
  await pollSaved(() => storedPublicThemes(scenario).map((t) => t.name)).toEqual(["반도체", "지주", "조선"]);
});

test("카탈로그가 미게시(version 0)이거나 로컬 모드이면 추천 카드와 메뉴를 숨긴다", async ({ page, scenario }) => {
  setupPublicHeatmap(scenario, { revision: 0, themes: [] }, { version: 0, updatedAtMs: 0, themes: [] });
  await page.goto("/heatmap?view=list");
  await expect(main(page).getByText("테마가 없습니다")).toBeVisible();
  await expect(main(page).getByRole("group", { name: "서버 추천 테마" })).toHaveCount(0);
});
