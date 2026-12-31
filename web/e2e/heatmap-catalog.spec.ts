import { openTheme } from "./fixtures/heatmap-view";
import { toasts, undoLatestToast } from "./fixtures/toasts";
import type { Page } from "@playwright/test";
import { boardOf, parseOrder } from "../dev/fakeHeatmapBoard";
import type { HeatmapThemes } from "../src/api/generated/HeatmapThemes";
import type { CatalogTheme } from "../src/api/generated/contract/CatalogTheme";
import type { HeatmapCatalog } from "../src/api/generated/contract/HeatmapCatalog";
import type { HeatmapCatalogPublish } from "../src/api/generated/contract/HeatmapCatalogPublish";
import { HEATMAP_NAMES, HEATMAP_TABLE, heatmapQuote, QUOTED_AT, type HeatmapTable } from "./fixtures/heatmap-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expect, pollSaved, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const toast = (page: Page) => toasts(page).last();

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

function setupPublicHeatmap(
  scenario: Scenario,
  initial: HeatmapThemes,
  catalog: HeatmapCatalog = SYNTHETIC_CATALOG,
  options: { catalogEditor?: boolean; account?: string } = {},
) {
  scenario.publicMode.enable(SESSION);
  scenario.documents.saveHeatmapThemes(initial);
  const account = options.account ?? "acct-synth-user";
  scenario.on("/v1/session", (request) => {
    if (request.method() !== "GET") return { status: 204 };
    return { body: { ...SESSION, account, catalogEditor: options.catalogEditor === true } };
  });
  let currentCatalog = structuredClone(catalog);
  const publishedPayloads: HeatmapCatalogPublish[] = [];
  let conflictOnce: HeatmapCatalog | null = null;
  scenario.on("/v1/heatmap/catalog", (request) => {
    if (request.method() === "GET") return { body: currentCatalog };
    const payload = request.postDataJSON() as HeatmapCatalogPublish;
    publishedPayloads.push(payload);
    if (conflictOnce !== null) {
      currentCatalog = structuredClone(conflictOnce);
      conflictOnce = null;
      return { status: 409, body: { code: "version_conflict", latest: currentCatalog } };
    }
    if (payload.baseVersion !== currentCatalog.version) {
      return { status: 409, body: { code: "version_conflict", latest: currentCatalog } };
    }
    currentCatalog = {
      version: currentCatalog.version + 1,
      updatedAtMs: Date.parse("2026-12-04T10:00:00+09:00"),
      themes: payload.themes,
    };
    return { body: currentCatalog };
  });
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
  return {
    publishedPayloads,
    getCatalog: () => currentCatalog,
    injectConflictOnce: (latest: HeatmapCatalog) => { conflictOnce = latest; },
  };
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

  await expect(main(page).locator(".hm-theme-item")).toHaveCount(15);
  await pollSaved(() => storedPublicThemes(scenario).length).toBe(15);
  expect(storedPublicThemes(scenario).map((t) => t.id)).not.toContain("t-semi");

  await expect(toast(page)).toContainText("추천 테마 15개를 가져왔습니다.");
  await undoLatestToast(page);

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
  await page.goto("/heatmap?view=list&order=custom");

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
  await openTheme(page, "조선");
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
  await dlg2.getByRole("radio", { name: "전체 바꾸기", exact: true }).click();

  await dlg2.getByRole("button", { name: "전체 바꾸기…" }).click();
  await expect(dlg2).toContainText("내 테마 3개");
  await dlg2.getByRole("button", { name: "내 테마 3개를 바꾸기" }).click();

  await expect(dlg2).toHaveCount(0);
  await expect(main(page).locator(".hm-theme-item")).toHaveCount(1);
  await expect(main(page).getByRole("region", { name: "이차전지 목록" })).toBeVisible();
  await pollSaved(() => storedPublicThemes(scenario).map((t) => t.name)).toEqual(["이차전지"]);

  await undoLatestToast(page);
  await expect(main(page).locator(".hm-theme-item")).toHaveCount(3);
  await pollSaved(() => storedPublicThemes(scenario).map((t) => t.name)).toEqual(["반도체", "지주", "조선"]);
});

test("카탈로그가 미게시(version 0)이거나 로컬 모드이면 추천 카드와 메뉴를 숨긴다", async ({ page, scenario }) => {
  setupPublicHeatmap(scenario, { revision: 0, themes: [] }, { version: 0, updatedAtMs: 0, themes: [] });
  await page.goto("/heatmap?view=list");
  await expect(main(page).getByText("테마가 없습니다")).toBeVisible();
  await expect(main(page).getByRole("group", { name: "서버 추천 테마" })).toHaveCount(0);
});

const SMALL_CATALOG: HeatmapCatalog = {
  version: 5,
  updatedAtMs: Date.parse("2026-12-03T12:00:00+09:00"),
  themes: [
    { id: "t-semi", name: "반도체", symbols: ["005930", "000660"] },
    { id: "t-ship", name: "조선", symbols: ["010140", "009540"] },
  ],
};

test("운영자는 내 히트맵 diff를 확인하고 메모와 함께 게시할 수 있고 일반 사용자는 운영자 메뉴를 보지 않는다", async ({ page, scenario }) => {
  const env = setupPublicHeatmap(
    scenario,
    {
      revision: 100,
      themes: [
        { id: "mine-semi", name: "반도체", symbols: ["005930", "028260"] },
        { id: "mine-eco", name: "이차전지", symbols: ["086520"] },
      ],
    },
    SMALL_CATALOG,
    { catalogEditor: true, account: "acct-op" },
  );
  await page.goto("/heatmap?view=list");

  await expect(main(page).getByRole("region", { name: "반도체 목록" })).toBeVisible();
  await main(page).getByRole("button", { name: /^테마 추가$/ }).click();
  const pop = page.getByRole("dialog", { name: "테마 추가" });
  await expect(pop).toContainText("운영자");
  await pop.getByRole("button", { name: /서버 공용 테마로 게시/ }).click();

  const dlg = page.getByRole("dialog", { name: "서버 공용 테마로 게시" });
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText("+ 추가 1");
  await expect(dlg).toContainText("− 삭제 1");
  await expect(dlg).toContainText("~ 변경 1");

  await dlg.getByRole("button", { name: "반도체 변경 종목 보기" }).click();
  await expect(dlg).toContainText("+ 삼성물산");
  await expect(dlg).toContainText("− SK하이닉스");

  await dlg.getByLabel("메모").fill("12월 정리");
  await dlg.getByRole("button", { name: "v6으로 게시" }).click();

  await expect(dlg).toHaveCount(0);
  await expect(toast(page)).toContainText("추천 테마를 v6으로 게시했습니다 · 12월 정리.");
  expect(env.publishedPayloads).toHaveLength(1);
  expect(env.publishedPayloads[0]).toMatchObject({
    baseVersion: 5,
    note: "12월 정리",
  });
  expect(env.getCatalog().version).toBe(6);

  await main(page).getByRole("button", { name: /^테마 추가$/ }).click();
  await page.getByRole("dialog", { name: "테마 추가" }).getByRole("button", { name: /서버 공용 테마로 게시/ }).click();
  const sameDlg = page.getByRole("dialog", { name: "서버 공용 테마로 게시" });
  await expect(sameDlg).toContainText("바뀐 것이 없습니다");
  await expect(sameDlg.getByRole("button", { name: "v7로 게시" })).toBeDisabled();
});

test("운영자 게시 시 409 충돌이 나면 최신 버전으로 diff를 다시 그리고 재시도할 수 있다", async ({ page, scenario }) => {
  const env = setupPublicHeatmap(
    scenario,
    {
      revision: 100,
      themes: [
        { id: "mine-semi", name: "반도체", symbols: ["005930", "000660"] },
        { id: "mine-ship", name: "조선", symbols: ["010140", "009540"] },
        { id: "mine-eco", name: "이차전지", symbols: ["086520"] },
      ],
    },
    SMALL_CATALOG,
    { catalogEditor: true, account: "acct-op" },
  );
  env.injectConflictOnce({
    version: 6,
    updatedAtMs: Date.parse("2026-12-04T09:50:00+09:00"),
    themes: [
      ...SMALL_CATALOG.themes,
      { id: "t-other", name: "다른운영자테마", symbols: ["028260"] },
    ],
  });
  await page.goto("/heatmap?view=list");

  await main(page).getByRole("button", { name: /^테마 추가$/ }).click();
  await page.getByRole("dialog", { name: "테마 추가" }).getByRole("button", { name: /서버 공용 테마로 게시/ }).click();
  const dlg = page.getByRole("dialog", { name: "서버 공용 테마로 게시" });
  await dlg.getByRole("button", { name: "v6으로 게시" }).click();

  await expect(dlg).toContainText("다른 곳에서 먼저 게시했습니다(v6)");
  await expect(dlg).toContainText("다른운영자테마");
  await expect(dlg.getByRole("button", { name: "v7로 게시" })).toBeEnabled();

  await dlg.getByRole("button", { name: "v7로 게시" }).click();
  await expect(dlg).toHaveCount(0);
  await expect(toast(page)).toContainText("추천 테마를 v7로 게시했습니다.");
  expect(env.publishedPayloads.map((payload) => payload.baseVersion)).toEqual([5, 6]);
});

test("일반 사용자는 운영자 메뉴를 보지 않고, 카탈로그 갱신 점은 대화상자를 열면 해제되며 화면 상태에 저장된다", async ({ page, scenario }) => {
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, heatmapCatalogSeen: 4, revision: ui.revision + 1 });
  setupPublicHeatmap(
    scenario,
    {
      revision: 100,
      themes: [{ id: "mine-semi", name: "반도체", symbols: ["005930"] }],
    },
    SMALL_CATALOG,
    { catalogEditor: false },
  );
  await page.goto("/heatmap?view=list");

  const addBtn = main(page).getByRole("button", { name: /^테마 추가$/ });
  await expect(addBtn).toHaveAttribute("data-catalog-updated", "true");
  await expect(addBtn.locator("[data-catalog-dot]")).toHaveCount(1);

  await addBtn.click();
  const pop = page.getByRole("dialog", { name: "테마 추가" });
  await expect(pop).toContainText("12월 3일 갱신");
  await expect(pop.getByText("운영자", { exact: true })).toHaveCount(0);
  await expect(pop.getByRole("button", { name: /서버 공용 테마로 게시/ })).toHaveCount(0);

  await pop.getByRole("button", { name: /서버에서 가져오기/ }).click();
  await expect(page.getByRole("dialog", { name: "서버 추천 테마 가져오기" })).toBeVisible();
  await page.keyboard.press("Escape");

  await expect(addBtn).not.toHaveAttribute("data-catalog-updated", "true");
  await expect(addBtn.locator("[data-catalog-dot]")).toHaveCount(0);
  await pollSaved(() => (scenario.publicMode.documents.body("settings", "main") as { heatmapCatalogSeen?: number } | undefined)?.heatmapCatalogSeen).toBe(5);
});
