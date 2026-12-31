import { themeItem } from "./fixtures/heatmap-view";
import type { Page } from "@playwright/test";
import { boardOf, parseOrder } from "../dev/fakeHeatmapBoard";
import type { HeatmapThemes } from "../src/api/generated/HeatmapThemes";
import type { HeatmapCatalog } from "../src/api/generated/contract/HeatmapCatalog";
import type { HeatmapCatalogChanges } from "../src/api/generated/contract/HeatmapCatalogChanges";
import { HEATMAP_NAMES, HEATMAP_TABLE, heatmapQuote, QUOTED_AT, type HeatmapTable } from "./fixtures/heatmap-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expect, pollSaved, test, type Scenario } from "./harness";

test.use({ clockStart: "20261221152000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-12-21T09:00:00+09:00") / 1000 };
const UPDATED_AT = Date.parse("2026-12-21T15:20:00+09:00");
const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });

const AUTO_NAMES: Record<string, string> = {
  ...HEATMAP_NAMES,
  "304100": "솔트룩스",
  "417200": "LS머트리얼즈",
  "195940": "HK이노엔",
  "053800": "안랩",
  "263860": "지니언스",
  "141080": "리가켐바이오",
};

const AUTO_TABLE: HeatmapTable = {
  ...HEATMAP_TABLE,
  "010140": { rate: 3.1, traded: 120_000 },
  "009540": { rate: 1.4, traded: 80_000 },
  "042660": { rate: -1.8, traded: 40_000 },
  "304100": { rate: 4.5, traded: 60_000 },
  "417200": { rate: 2.2, traded: 50_000 },
  "195940": { rate: 3.8, traded: 70_000 },
  "053800": { rate: 1.9, traded: 45_000 },
  "263860": { rate: 2.7, traded: 35_000 },
  "141080": { rate: 0.9, traded: 55_000 },
};

const CATALOG_V1: HeatmapCatalog = {
  version: 1,
  updatedAtMs: Date.parse("2026-12-20T15:20:00+09:00"),
  themes: [
    { id: "c-semi", name: "반도체", symbols: ["005930", "000660"] },
    { id: "c-ship", name: "조선", symbols: ["010140", "009540"] },
  ],
};

const CATALOG_V2: HeatmapCatalog = {
  version: 2,
  updatedAtMs: UPDATED_AT,
  themes: [
    { id: "c-semi", name: "반도체", symbols: ["005930", "000660", "304100"] },
    { id: "c-ship", name: "조선", symbols: ["010140", "042660"] },
    { id: "c-bio", name: "유전체", symbols: ["195940", "141080"] },
    { id: "c-sec", name: "사이버보안", symbols: ["053800", "263860"] },
  ],
};

const CHANGES_1_TO_2: HeatmapCatalogChanges = {
  since: 1,
  version: 2,
  updatedAtMs: UPDATED_AT,
  addedThemes: [{ id: "c-bio", name: "유전체", symbols: ["195940", "141080"] }],
  removedThemes: [],
  changedThemes: [
    { name: "반도체", added: ["304100"], removed: [] },
    { name: "조선", added: ["042660"], removed: ["009540"] },
    { name: "신규상장", added: ["417200"], removed: [] },
  ],
  reasons: [
    {
      theme: "유전체",
      symbol: "195940",
      reason: "유전체·정밀의료주로 함께 보도",
      source: { name: "핀포인트뉴스", url: "https://example.com/news/513020" },
    },
    {
      theme: "유전체",
      symbol: "141080",
      reason: "유전체·정밀의료주로 함께 보도",
      source: { name: "핀포인트뉴스", url: "https://example.com/news/513020" },
    },
    {
      theme: "반도체",
      symbol: "304100",
      reason: "AI 반도체 테마로 보도",
    },
  ],
};

interface AutoUpdatePrefStored {
  enabled?: boolean;
  appliedVersion?: number;
  lastPoppedVersion?: number;
}

interface SetupOptions {
  initialThemes: HeatmapThemes;
  catalog: HeatmapCatalog;
  changesBySince?: Record<number, HeatmapCatalogChanges>;
  autoUpdatePref?: AutoUpdatePrefStored;
  failCatalog?: boolean;
  failThemePutCount?: number;
}

function setupAutoUpdateEnv(scenario: Scenario, options: SetupOptions) {
  scenario.publicMode.enable(SESSION);
  scenario.documents.saveHeatmapThemes(options.initialThemes);
  if (options.autoUpdatePref) {
    const ui = scenario.documents.uiState();
    scenario.documents.saveUiState({
      ...ui,
      heatmapCatalogAutoUpdate: options.autoUpdatePref,
      revision: ui.revision + 1,
    });
  }
  scenario.on("/v1/session", (request) => {
    if (request.method() !== "GET") return { status: 204 };
    return { body: { ...SESSION, account: "acct-auto-user", catalogEditor: false } };
  });

  const state = {
    catalog: structuredClone(options.catalog),
    changesBySince: structuredClone(options.changesBySince ?? {}),
    failCatalog: options.failCatalog === true,
    failThemePutRemaining: options.failThemePutCount ?? 0,
    catalogGets: 0,
    changesGets: 0,
    themePuts: 0,
  };

  scenario.on("/v1/heatmap/catalog", () => {
    state.catalogGets += 1;
    if (state.failCatalog) {
      return { status: 500, body: { code: "internal", message: "카탈로그 확인 실패" } };
    }
    return { body: state.catalog };
  });

  scenario.on("/v1/heatmap/catalog/changes", (request) => {
    state.changesGets += 1;
    if (state.failCatalog) {
      return { status: 500, body: { code: "internal", message: "변경분 확인 실패" } };
    }
    const since = Number(new URL(request.url()).searchParams.get("since") ?? "0");
    const found = state.changesBySince[since];
    if (found) return { body: found };
    return {
      body: {
        since,
        version: state.catalog.version,
        updatedAtMs: state.catalog.updatedAtMs,
        addedThemes: [],
        removedThemes: [],
        changedThemes: [],
        reasons: [],
      } satisfies HeatmapCatalogChanges,
    };
  });

  scenario.on("/v1/documents/heatmap_themes/main", (request) => {
    if (request.method() === "PUT") {
      state.themePuts += 1;
      if (state.failThemePutRemaining > 0) {
        state.failThemePutRemaining -= 1;
        return { status: 500, body: { code: "internal", message: "임시 저장 실패" } };
      }
    }
    return scenario.publicMode.documents.handle(request)!;
  });

  scenario.on("/api/quotes", (request) => {
    const symbols = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",");
    return { body: symbols.flatMap((symbol) => (AUTO_TABLE[symbol] ? [heatmapQuote(symbol, AUTO_TABLE[symbol])] : [])) };
  });

  scenario.on(
    (url) => /^\/api\/symbols\/[^/]+$/.test(url.pathname),
    (request) => {
      const code = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
      return { body: { code, name: AUTO_NAMES[code] ?? code, market: "kospi", kind: "common", nxtEnabled: false } };
    },
  );

  scenario.on("/api/heatmap/board", (request) => {
    const order = parseOrder(new URL(request.url()).searchParams.get("order")) ?? "rate";
    const stored = (scenario.publicMode.documents.body("heatmap_themes", "main") as HeatmapThemes | undefined) ?? { themes: [], revision: 0 };
    const memberOf = (code: string) => {
      const row = AUTO_TABLE[code];
      return row
        ? { symbol: code, name: AUTO_NAMES[code] ?? code, price: heatmapQuote(code, row).price, changeRate: row.rate, tradedMillionWon: row.traded }
        : null;
    };
    return { body: boardOf(stored, memberOf, order, QUOTED_AT) };
  });

  return {
    state,
    storedThemes: () => (scenario.publicMode.documents.body("heatmap_themes", "main") as HeatmapThemes | undefined)?.themes ?? [],
    storedPref: () =>
      (scenario.publicMode.documents.body("settings", "main") as { heatmapCatalogAutoUpdate?: AutoUpdatePrefStored } | undefined)
        ?.heatmapCatalogAutoUpdate,
  };
}

test("기본값은 꺼짐이고 테마 추가 왼쪽에 놓이며 새 카탈로그가 있어도 문서를 쓰지 않는다", async ({ page, scenario }) => {
  const env = setupAutoUpdateEnv(scenario, {
    initialThemes: {
      revision: 100,
      themes: [{ id: "m-semi", name: "반도체", symbols: ["005930"] }],
    },
    catalog: CATALOG_V2,
  });

  await page.goto("/heatmap?view=list");
  await expect(main(page).getByRole("region", { name: "반도체 목록" })).toBeVisible();

  const autoSwitch = main(page).getByRole("switch", { name: "자동 업데이트" });
  const addButton = main(page).getByRole("button", { name: /^테마 추가$/ });
  await expect(autoSwitch).toBeVisible();
  await expect(autoSwitch).toHaveAttribute("aria-checked", "false");

  const [swBox, addBox] = await Promise.all([autoSwitch.boundingBox(), addButton.boundingBox()]);
  expect(swBox).not.toBeNull();
  expect(addBox).not.toBeNull();
  expect(swBox!.x + swBox!.width).toBeLessThanOrEqual(addBox!.x + 2);

  await expect(page.getByRole("dialog", { name: "추천 테마 업데이트" })).toHaveCount(0);
  expect(env.state.themePuts).toBe(0);
  expect(env.storedThemes()).toEqual([{ id: "m-semi", name: "반도체", symbols: ["005930"] }]);
});

test("처음 켤 때 닫으면 꺼짐 유지, 다음 업데이트부터는 유지하며 켜짐, 가져오고 켜기는 빠진 항목만 추가한다", async ({ page, scenario }) => {
  const initial: HeatmapThemes = {
    revision: 100,
    themes: [
      { id: "m-mine", name: "내테마", symbols: ["028260"] },
      { id: "m-semi", name: "반도체", symbols: ["005930"] },
    ],
  };
  const env = setupAutoUpdateEnv(scenario, {
    initialThemes: initial,
    catalog: CATALOG_V1,
  });

  await page.goto("/heatmap?view=list");
  const autoSwitch = main(page).getByRole("switch", { name: "자동 업데이트" });
  await expect(autoSwitch).toHaveAttribute("aria-checked", "false");

  await autoSwitch.click();
  const firstDialog = page.getByRole("dialog", { name: "추천 테마 업데이트" });
  await expect(firstDialog).toBeVisible();
  await expect(firstDialog).toContainText("새 테마 1개, 종목 3개");
  await expect(autoSwitch).toHaveAttribute("aria-checked", "false");

  await firstDialog.getByRole("button", { name: "닫기" }).click();
  await expect(firstDialog).toHaveCount(0);
  await expect(autoSwitch).toHaveAttribute("aria-checked", "false");
  expect(env.state.themePuts).toBe(0);

  await autoSwitch.click();
  await expect(firstDialog).toBeVisible();
  await firstDialog.getByRole("button", { name: "다음 업데이트부터" }).click();
  await expect(firstDialog).toHaveCount(0);
  await expect(autoSwitch).toHaveAttribute("aria-checked", "true");
  expect(env.state.themePuts).toBe(0);
  await pollSaved(() => env.storedPref()).toEqual({ enabled: true, appliedVersion: 1, lastPoppedVersion: 1 });
  expect(env.storedThemes().map((t) => t.name)).toEqual(["내테마", "반도체"]);
});

test("처음 켤 때 가져오고 켜기를 누르면 내 테마·종목을 지우지 않고 없는 테마와 종목만 추가한다", async ({ page, scenario }) => {
  const env = setupAutoUpdateEnv(scenario, {
    initialThemes: {
      revision: 100,
      themes: [
        { id: "m-mine", name: "내테마", symbols: ["028260"] },
        { id: "m-semi", name: "반도체", symbols: ["005930"] },
      ],
    },
    catalog: CATALOG_V1,
  });

  await page.goto("/heatmap?view=list");
  const autoSwitch = main(page).getByRole("switch", { name: "자동 업데이트" });
  await autoSwitch.click();

  const dialog = page.getByRole("dialog", { name: "추천 테마 업데이트" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "가져오고 켜기" }).click();

  await expect(autoSwitch).toHaveAttribute("aria-checked", "true");
  await pollSaved(() => env.storedThemes().map((t) => [t.name, t.symbols])).toEqual([
    ["내테마", ["028260"]],
    ["반도체", ["005930", "000660"]],
    ["조선", ["010140", "009540"]],
  ]);
  await pollSaved(() => env.storedPref()).toEqual({ enabled: true, appliedVersion: 1, lastPoppedVersion: 1 });
  await expect(dialog).toContainText("새 테마 1개, 종목 3개");
});

test("켜진 상태에서는 5분 주기로 확인해 변경분을 합치고 내가 뺀 종목·지운 테마는 되살리지 않는다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  const env = setupAutoUpdateEnv(scenario, {
    initialThemes: {
      revision: 100,
      themes: [
        { id: "m-semi", name: "반도체", symbols: ["005930"] },
        { id: "m-ship", name: "조선", symbols: ["010140", "009540"] },
      ],
    },
    catalog: CATALOG_V1,
    changesBySince: { 1: CHANGES_1_TO_2 },
    autoUpdatePref: { enabled: true, appliedVersion: 1, lastPoppedVersion: 1 },
  });

  await page.goto("/heatmap?view=list&order=custom");
  await expect(main(page).getByRole("region", { name: "반도체 목록" })).toBeVisible();
  await pollSaved(() => env.state.catalogGets).toBeGreaterThanOrEqual(1);
  expect(env.state.themePuts).toBe(0);

  env.state.catalog = structuredClone(CATALOG_V2);
  await page.clock.fastForward("05:00");

  await pollSaved(() => env.storedThemes().map((t) => [t.name, t.symbols])).toEqual([
    ["반도체", ["005930", "304100"]],
    ["조선", ["010140", "042660"]],
    ["유전체", ["195940", "141080"]],
  ]);
  await pollSaved(() => env.storedPref()).toEqual({ enabled: true, appliedVersion: 2, lastPoppedVersion: 2 });
});

test("두 탭 동시 적용 시 중복이 없고, 저장 실패 시 버전을 올리지 않고 다음 확인에서 재시도한다", async ({ page, context, scenario }) => {
  await page.clock.install({ time: scenario.now });
  const env = setupAutoUpdateEnv(scenario, {
    initialThemes: {
      revision: 100,
      themes: [{ id: "m-semi", name: "반도체", symbols: ["005930"] }],
    },
    catalog: CATALOG_V2,
    changesBySince: { 1: CHANGES_1_TO_2 },
    autoUpdatePref: { enabled: true, appliedVersion: 1, lastPoppedVersion: 1 },
    failThemePutCount: 1,
  });

  await page.goto("/heatmap?view=list");
  await expect(main(page).getByRole("button", { name: "확인 못 함" })).toBeVisible();
  expect(env.storedPref()?.appliedVersion).toBe(1);

  const page2 = await context.newPage();
  await Promise.all([
    page.clock.fastForward("05:00"),
    page2.goto("/heatmap?view=list"),
  ]);

  await pollSaved(() => env.storedPref()?.appliedVersion).toBe(2);
  await expect(themeItem(page, "유전체")).toBeVisible();
  await expect(themeItem(page2, "유전체")).toBeVisible();
  await expect(main(page).getByRole("button", { name: /12월 21일 · 3종목/ })).toBeVisible();
  await expect(main(page2).getByRole("button", { name: /12월 21일 · 3종목/ })).toBeVisible();
  expect(env.storedThemes().map((t) => [t.name, t.symbols])).toEqual([
    ["반도체", ["005930", "304100"]],
    ["유전체", ["195940", "141080"]],
  ]);
  await page2.close();

  await page.reload();
  const statusBtn = main(page).getByRole("button", { name: /12월 21일 · 3종목/ });
  await expect(statusBtn).toBeVisible();
  await statusBtn.click();
  await expect(page.getByRole("dialog", { name: "추천 테마 업데이트" }).getByRole("button", { name: "되돌리기" })).toBeVisible();
});

test("한 탭에서 되돌린 뒤 다른 탭의 다음 5분 확인은 같은 버전을 다시 적용하지 않는다", async ({ page, context, scenario }) => {
  await page.clock.install({ time: scenario.now });
  const env = setupAutoUpdateEnv(scenario, {
    initialThemes: {
      revision: 100,
      themes: [{ id: "m-semi", name: "반도체", symbols: ["005930"] }],
    },
    catalog: CATALOG_V1,
    changesBySince: { 1: CHANGES_1_TO_2 },
    autoUpdatePref: { enabled: true, appliedVersion: 1, lastPoppedVersion: 1 },
  });

  const page2 = await context.newPage();
  await page2.goto("/heatmap?view=list");
  await expect(main(page2).getByRole("region", { name: "반도체 목록" })).toBeVisible();
  await pollSaved(() => env.state.catalogGets).toBeGreaterThanOrEqual(2);

  env.state.catalog = structuredClone(CATALOG_V2);
  await page.goto("/heatmap?view=list");

  const dialog = page.getByRole("dialog", { name: "추천 테마 업데이트" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "되돌리기" }).click();
  await expect(dialog).toContainText("이번 업데이트를 되돌렸습니다");
  await pollSaved(() => env.storedThemes().map((t) => [t.name, t.symbols])).toEqual([
    ["반도체", ["005930"]],
  ]);

  const putsAfterUndo = env.state.themePuts;
  const getsAfterUndo = env.state.catalogGets;
  await page2.clock.fastForward("05:00");

  await pollSaved(() => env.state.catalogGets).toBeGreaterThan(getsAfterUndo);
  await expect(main(page2).getByRole("button", { name: /되돌림/ })).toBeVisible();
  expect(env.state.themePuts).toBe(putsAfterUndo);
  expect(env.storedThemes().map((t) => [t.name, t.symbols])).toEqual([
    ["반도체", ["005930"]],
  ]);
  await expect(page2.getByRole("dialog", { name: "추천 테마 업데이트" })).toHaveCount(0);
  await page2.close();
});

test("카탈로그 확인이 진행 중일 때 자동 업데이트를 끄면 응답이 도착해도 꺼짐을 유지하고 테마를 바꾸지 않는다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  const env = setupAutoUpdateEnv(scenario, {
    initialThemes: {
      revision: 100,
      themes: [{ id: "m-semi", name: "반도체", symbols: ["005930"] }],
    },
    catalog: CATALOG_V1,
    changesBySince: { 1: CHANGES_1_TO_2 },
    autoUpdatePref: { enabled: true, appliedVersion: 1, lastPoppedVersion: 1 },
  });

  await page.goto("/heatmap?view=list");
  const autoSwitch = main(page).getByRole("switch", { name: "자동 업데이트" });
  await expect(autoSwitch).toHaveAttribute("aria-checked", "true");
  await pollSaved(() => env.state.catalogGets).toBeGreaterThanOrEqual(2);

  const heldCatalog = scenario.hold("/v1/heatmap/catalog");
  await page.clock.fastForward("05:00");
  await heldCatalog.received;

  await autoSwitch.click();
  await expect(autoSwitch).toHaveAttribute("aria-checked", "false");
  await pollSaved(() => env.storedPref()?.enabled).toBe(false);

  heldCatalog.reply({ body: CATALOG_V2 });
  await page.clock.fastForward("00:01");

  await expect(autoSwitch).toHaveAttribute("aria-checked", "false");
  expect(env.storedPref()?.enabled).toBe(false);
  expect(env.storedPref()?.appliedVersion).toBe(1);
  expect(env.state.changesGets).toBe(0);
  expect(env.state.themePuts).toBe(0);
  expect(env.storedThemes()).toEqual([{ id: "m-semi", name: "반도체", symbols: ["005930"] }]);
  await expect(page.getByRole("dialog", { name: "추천 테마 업데이트" })).toHaveCount(0);
});

test("요약 팝오버는 버전당 한 번 자동 열리고 사유·기사 링크·건너뜀·사유 없는 항목을 보이며 다크·화이트 테마에서 닫기·재열기가 동작한다", async ({ page, scenario }) => {
  const env = setupAutoUpdateEnv(scenario, {
    initialThemes: {
      revision: 100,
      themes: [
        { id: "m-semi", name: "반도체", symbols: ["005930"] },
        { id: "m-ship", name: "조선", symbols: ["010140", "009540"] },
      ],
    },
    catalog: CATALOG_V2,
    changesBySince: { 1: CHANGES_1_TO_2 },
    autoUpdatePref: { enabled: true, appliedVersion: 1, lastPoppedVersion: 1 },
  });

  await page.goto("/heatmap?view=list");
  const dialog = page.getByRole("dialog", { name: "추천 테마 업데이트" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("새 테마 1개, 종목 4개");

  const bioGroup = dialog.getByRole("group", { name: "유전체" });
  await expect(bioGroup).toContainText("새 테마");
  await expect(bioGroup).toContainText("HK이노엔, 리가켐바이오");
  await expect(bioGroup).toContainText("유전체·정밀의료주로 함께 보도");
  const link = bioGroup.getByRole("link", { name: "핀포인트뉴스" });
  await expect(link).toHaveAttribute("href", "https://example.com/news/513020");

  const shipGroup = dialog.getByRole("group", { name: "조선" });
  await expect(shipGroup).toContainText("한화오션");
  await expect(shipGroup.locator(".hm-auto-why")).toHaveCount(0);

  const skippedGroup = dialog.getByRole("group", { name: "건너뜀" });
  await expect(skippedGroup).toContainText("신규상장");
  await expect(skippedGroup).toContainText("내가 지우거나 이름을 바꾼 테마라 넣지 않았습니다");

  const darkBg = await dialog.evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  const lightBg = await dialog.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(lightBg).not.toBe(darkBg);
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: "닫기" }).click();
  await expect(dialog).toHaveCount(0);
  await pollSaved(() => env.storedPref()?.lastPoppedVersion).toBe(2);

  await page.reload();
  await expect(themeItem(page, "유전체")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "추천 테마 업데이트" })).toHaveCount(0);

  const statusBtn = main(page).getByRole("button", { name: /12월 21일 · 4종목/ });
  await expect(statusBtn).toBeVisible();
  await statusBtn.click();
  await expect(page.getByRole("dialog", { name: "추천 테마 업데이트" })).toBeVisible();
});

test("되돌리기는 업데이트 변경만 취소하고 스위치는 켜짐을 유지하며 새로고침해도 같은 버전을 다시 넣지 않는다", async ({ page, scenario }) => {
  const env = setupAutoUpdateEnv(scenario, {
    initialThemes: {
      revision: 100,
      themes: [
        { id: "m-semi", name: "반도체", symbols: ["005930"] },
        { id: "m-ship", name: "조선", symbols: ["010140", "009540"] },
      ],
    },
    catalog: CATALOG_V2,
    changesBySince: { 1: CHANGES_1_TO_2 },
    autoUpdatePref: { enabled: true, appliedVersion: 1, lastPoppedVersion: 1 },
  });

  await page.goto("/heatmap?view=list&order=custom");
  const dialog = page.getByRole("dialog", { name: "추천 테마 업데이트" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "되돌리기" }).click();

  await expect(dialog).toContainText("이번 업데이트를 되돌렸습니다");
  await expect(main(page).getByRole("switch", { name: "자동 업데이트" })).toHaveAttribute("aria-checked", "true");
  await expect(main(page).getByRole("button", { name: /되돌림/ })).toBeVisible();
  await pollSaved(() => env.storedThemes().map((t) => [t.name, t.symbols])).toEqual([
    ["반도체", ["005930"]],
    ["조선", ["010140", "009540"]],
  ]);
  await pollSaved(() => env.storedPref()?.appliedVersion).toBe(2);

  await page.reload();
  await expect(main(page).getByRole("region", { name: "반도체 목록" })).toBeVisible();
  await expect(themeItem(page, "유전체")).toHaveCount(0);
  await expect(main(page).getByRole("switch", { name: "자동 업데이트" })).toHaveAttribute("aria-checked", "true");
  expect(env.storedThemes().map((t) => t.name)).toEqual(["반도체", "조선"]);
});

test("카탈로그 확인 실패 시 내 테마를 유지하고 확인 못 함에서 지금 다시 확인으로 복구한다", async ({ page, scenario }) => {
  const env = setupAutoUpdateEnv(scenario, {
    initialThemes: {
      revision: 100,
      themes: [{ id: "m-semi", name: "반도체", symbols: ["005930"] }],
    },
    catalog: CATALOG_V2,
    changesBySince: { 1: CHANGES_1_TO_2 },
    autoUpdatePref: { enabled: true, appliedVersion: 1, lastPoppedVersion: 1 },
    failCatalog: true,
  });

  await page.goto("/heatmap?view=list");
  const failBtn = main(page).getByRole("button", { name: "확인 못 함" });
  await expect(failBtn).toBeVisible();
  await expect(page.getByRole("dialog", { name: "추천 테마 업데이트" })).toHaveCount(0);
  expect(env.storedThemes()).toEqual([{ id: "m-semi", name: "반도체", symbols: ["005930"] }]);

  await failBtn.click();
  const dialog = page.getByRole("dialog", { name: "추천 테마 업데이트" });
  await expect(dialog).toContainText("추천 테마를 확인하지 못했습니다");

  env.state.failCatalog = false;
  await dialog.getByRole("button", { name: "지금 다시 확인" }).click();

  await pollSaved(() => env.storedThemes().map((t) => [t.name, t.symbols])).toEqual([
    ["반도체", ["005930", "304100"]],
    ["유전체", ["195940", "141080"]],
  ]);
  await expect(dialog).toContainText("새 테마 1개, 종목 3개");
  await expect(main(page).getByRole("button", { name: /12월 21일 · 3종목/ })).toBeVisible();
});

test("휴대폰 폭에서는 스위치가 보기 설정 시트 안에 있고 업데이트 토스트의 보기로 요약 시트를 연다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  setupAutoUpdateEnv(scenario, {
    initialThemes: {
      revision: 100,
      themes: [{ id: "m-semi", name: "반도체", symbols: ["005930"] }],
    },
    catalog: CATALOG_V2,
    changesBySince: { 1: CHANGES_1_TO_2 },
    autoUpdatePref: { enabled: true, appliedVersion: 1, lastPoppedVersion: 1 },
  });

  await page.goto("/heatmap?view=list");
  await expect(main(page).getByRole("switch", { name: "자동 업데이트" })).toHaveCount(0);

  const toastBanner = page.locator(".hm-auto-toast");
  await expect(toastBanner).toBeVisible();
  await expect(toastBanner).toContainText("추천 테마에서 3종목을 가져왔습니다");
  await toastBanner.getByRole("button", { name: "보기" }).click();

  const summarySheet = page.getByRole("dialog", { name: "추천 테마 업데이트" });
  await expect(summarySheet).toBeVisible();
  await expect(summarySheet).toContainText("유전체");
  await summarySheet.getByRole("button", { name: "닫기" }).click();
  await expect(summarySheet).toHaveCount(0);

  await page.getByRole("banner").getByRole("button", { name: "보기 설정" }).click();
  const settingsSheet = page.getByRole("dialog", { name: "보기 설정" });
  await expect(settingsSheet).toBeVisible();
  const mobileSwitch = settingsSheet.getByRole("switch", { name: "자동 업데이트" });
  await expect(mobileSwitch).toBeVisible();
  await expect(mobileSwitch).toHaveAttribute("aria-checked", "true");
});

test("휴대폰에서 종목 한 장이 덮는 동안 자동 업데이트 확인이 없고 닫으면 다시 확인한다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install({ time: scenario.now });
  const env = setupAutoUpdateEnv(scenario, {
    initialThemes: {
      revision: 100,
      themes: [{ id: "m-semi", name: "반도체", symbols: ["005930"] }],
    },
    catalog: CATALOG_V1,
    autoUpdatePref: { enabled: true, appliedVersion: 1, lastPoppedVersion: 1 },
  });
  await page.goto("/heatmap?view=list");
  await pollSaved(() => env.state.catalogGets).toBeGreaterThanOrEqual(1);
  await page.locator(".hm-list-phone-stock").first().click();
  await expect(page.getByTestId("phone-stock-sheet")).toHaveAttribute("data-phase", "open");
  const covered = env.state.catalogGets;
  await page.clock.fastForward("05:00");
  await page.waitForLoadState("networkidle");
  await page.clock.fastForward("05:00");
  await page.waitForLoadState("networkidle");
  expect(env.state.catalogGets).toBe(covered);
  await page.getByRole("button", { name: "종목 닫기", exact: true }).click();
  await expect(page.getByTestId("phone-stock-sheet")).toHaveCount(0);
  await pollSaved(() => env.state.catalogGets).toBeGreaterThan(covered);
});

test("다른 계정의 localStorage v2 기록이 있어도 현재 계정은 v2 자동 업데이트를 건너뛰지 않는다", async ({ page, scenario }) => {
  const otherAccountRecord = {
    summary: {
      version: 2,
      updatedAtMs: UPDATED_AT,
      freshThemeCount: 1,
      addedSymbolCount: 1,
      removedSymbolCount: 0,
      removedThemeCount: 0,
      entries: [{ theme: "다른계정테마", fresh: true, added: [{ symbols: ["005930"] }], removed: [] }],
      skipped: [],
      documentChanged: true,
      alreadyReflected: false,
    },
    patch: {
      addedThemeIds: ["other-1"],
      addedSymbolsByTheme: [],
      removedSymbolsByTheme: [],
      removedThemes: [],
    },
    undone: false,
  };
  await page.addInitScript((recordJson) => {
    localStorage.setItem("vally.heatmapAutoUpdateRecord.v1:acct-other", recordJson);
  }, JSON.stringify(otherAccountRecord));

  const env = setupAutoUpdateEnv(scenario, {
    initialThemes: {
      revision: 100,
      themes: [{ id: "m-semi", name: "반도체", symbols: ["005930"] }],
    },
    catalog: CATALOG_V2,
    changesBySince: { 1: CHANGES_1_TO_2 },
    autoUpdatePref: { enabled: true, appliedVersion: 1, lastPoppedVersion: 1 },
  });

  await page.goto("/heatmap?view=list");

  await pollSaved(() => env.storedThemes().map((t) => [t.name, t.symbols])).toEqual([
    ["반도체", ["005930", "304100"]],
    ["유전체", ["195940", "141080"]],
  ]);
  await pollSaved(() => env.storedPref()?.appliedVersion).toBe(2);
  expect(env.state.themePuts).toBeGreaterThanOrEqual(1);

  const dialog = page.getByRole("dialog", { name: "추천 테마 업데이트" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("새 테마 1개, 종목 3개");

  const storedKeys = await page.evaluate(() => ({
    other: localStorage.getItem("vally.heatmapAutoUpdateRecord.v1:acct-other"),
    mine: localStorage.getItem("vally.heatmapAutoUpdateRecord.v1:acct-auto-user"),
    unscoped: localStorage.getItem("vally.heatmapAutoUpdateRecord.v1"),
  }));
  expect(storedKeys.other).toBe(JSON.stringify(otherAccountRecord));
  expect(storedKeys.mine).not.toBeNull();
  expect((JSON.parse(storedKeys.mine!) as { summary: { version: number } }).summary.version).toBe(2);
  expect(storedKeys.unscoped).toBeNull();
});
