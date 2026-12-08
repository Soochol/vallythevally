import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { SUPPORTED_KIND_SPECS, type SupportedDocumentKind } from "../src/features/setup-bundle/types";
import { chartPoint, mirror, pickTool } from "./drawing-probe";
import { APP_ORIGIN, BROKER_BROWSER_ARGS, showDirectMeta, storeVaultKey, test as directTest } from "./fixtures/direct-app";
import { FakeFeedHub, showFeedHubMeta } from "./fixtures/feed-hub";
import { showGatewayMeta } from "./fixtures/gateway";
import { ACK_OK } from "./fixtures/kiwoom-direct/synthetic";
import { assertNoForbiddenCopy, PUBLIC_BASE_SESSION, setupPublicOpsSession } from "./fixtures/operator/opsData";
import {
  BIG_POWER,
  createJournalSampleDay,
  installOperatorContextRoutes,
  OPERATOR_CONVERTED_SCREEN,
  OPERATOR_SAMPLE_SCREEN,
  routeOperatorJournalApi,
  startOperatorJournalGateway,
  overlayOperatorDirectSession,
  SAMPLE_WHALE_SNAPSHOT,
  setupOperatorBacktest,
  setupOperatorHeatmap,
  setupOperatorJournalRoutes,
  WHALE_STREAM,
  whaleLayout,
  whaleSubscribes,
} from "./fixtures/operator/parity";
import { Scenario } from "./fixtures/scenario";
import { highResult, readyStatus, screenerScenario } from "./fixtures/screener";
import { ACCOUNT, KEY_ONE, userTail } from "./fixtures/vault-engine";
import { activateWindow, cell, chartOf, expect, pollSaved, test } from "./harness";
import { BASE, cellAt, openOrderWindow, status as orderStatus, win as orderWin } from "./order-window";
import { openScreener, rows as screenerRows, runButton } from "./screener-page";
import { screenAction, sentenceEditor } from "./sentence-editor";
import { openSystemSettings } from "./system-menu";

test.use({ clockStart: "20261118093012", launchOptions: { chromiumSandbox: true, args: BROKER_BROWSER_ARGS } });

const WRITE_METHODS = new Set(["POST", "PUT", "DELETE", "PATCH"]);
const chartSettings = () => ({ v: 1 as const, style: "candle" as const, scale: "normal" as const, indicators: [], compare: [], panels: [] });

const readEditorCode = (page: Page) =>
  page.getByRole("textbox", { name: "전략 코드" }).evaluate((el) => Array.from(el.querySelectorAll(".cm-line"), (line) => line.textContent ?? "").join("\n"));

const layoutTrigger = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: /^레이아웃:/ });
const layoutMenu = (page: Page) => page.getByRole("menu", { name: "레이아웃", exact: true });

test("백테스트: 전략 실행과 스크리너에서 백테스트로 열기 결과 표시 및 금지어 없음", async ({ page, scenario }) => {
  const { fromScreenRequests } = setupOperatorBacktest(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/backtest");

  await expect(page.getByRole("main", { name: "백테스트", exact: true })).toBeVisible();
  const totalKpi = page.locator('[data-kpi="total"]');
  await expect(totalKpi).not.toHaveAttribute("data-value", "");
  await assertNoForbiddenCopy(page);

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openScreener(page);
  await screenAction(sentenceEditor(page), "백테스트로 열기");

  await expect(page).toHaveURL(/\/backtest$/);
  expect(fromScreenRequests).toHaveLength(1);
  expect(fromScreenRequests[0]).toMatchObject({ name: OPERATOR_SAMPLE_SCREEN.name });
  await expect.poll(() => readEditorCode(page)).toBe(OPERATOR_CONVERTED_SCREEN.source);
  await expect(totalKpi).not.toHaveAttribute("data-value", "");
  await assertNoForbiddenCopy(page);
});

test("매매 복기: 지난 날 체결·포렌식·메모 저장과 새로고침 유지 및 금지어 없음", async ({ page, context, scenario }) => {
  const day = createJournalSampleDay();
  const gateway = await startOperatorJournalGateway(day.fillDays);
  try {
    scenario.publicMode.enable(PUBLIC_BASE_SESSION);
    await showGatewayMeta(context, gateway.url);
    await routeOperatorJournalApi(context, gateway);
    setupOperatorJournalRoutes(scenario, day);

    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto("/journal");

    const periodGroup = page.getByRole("group", { name: "기간 단위" });
    await expect(periodGroup).toBeVisible();
    await periodGroup.getByRole("button", { name: "일", exact: true }).click();
    await page.getByRole("button", { name: "이전 기간" }).click();

    await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");
    const forensicsPanel = page.getByTestId("journal-forensics-panel");
    await expect(forensicsPanel).toBeVisible();
    await expect(forensicsPanel).toContainText("체결 후 최대 상승");
    await expect(forensicsPanel).toContainText("프로그램 순매수");
    await assertNoForbiddenCopy(page);

    const memoInput = page.getByTestId("journal-memo-input");
    const putDone = page.waitForResponse(
      (res) =>
        res.request().method() === "PUT" &&
        new URL(res.url()).pathname === `/v1/documents/journal/${day.pastMonth}` &&
        res.status() === 200,
    );
    await memoInput.fill("운영자 복기 메모");
    await memoInput.blur();
    await putDone;

    await page.reload();
    await expect(periodGroup).toBeVisible();
    await periodGroup.getByRole("button", { name: "일", exact: true }).click();
    await expect.poll(() => gateway.calls("fills_range").some((call) => call.from === call.to)).toBe(true);
    await page.getByRole("button", { name: "이전 기간" }).click();
    await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");
    await expect(page.getByTestId("journal-memo-input")).toHaveValue("운영자 복기 메모");

    const legacyExecutionCalls = scenario.requests
      .map((req) => new URL(req.url()).pathname)
      .filter((pathname) => pathname.startsWith("/api/trading/executions"));
    expect(legacyExecutionCalls).toEqual([]);
    await assertNoForbiddenCopy(page);
  } finally {
    await gateway.close();
  }
});

test("히트맵: 테마에 종목 추가·저장 뒤 서버 공용 카탈로그 게시 성공 및 금지어 없음", async ({ page, scenario }) => {
  const env = setupOperatorHeatmap(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/heatmap?view=list");

  const main = page.getByRole("main", { name: "히트맵", exact: true });
  const semiGroup = main.getByRole("region", { name: "반도체 목록" });
  await expect(semiGroup).toBeVisible();

  await semiGroup.locator(".hm-list-head").hover();
  await semiGroup.getByRole("button", { name: "반도체 종목 추가" }).click();
  const searchBox = semiGroup.getByRole("searchbox", { name: "반도체 종목 검색" });
  await searchBox.fill("SK하이닉스");

  const saveThemes = page.waitForResponse(
    (res) =>
      res.request().method() === "PUT" &&
      new URL(res.url()).pathname === "/v1/documents/heatmap_themes/main" &&
      res.status() === 200,
  );
  await semiGroup.getByRole("button", { name: /SK하이닉스/ }).click();
  await saveThemes;
  await semiGroup.getByRole("button", { name: "종목 추가 닫기" }).click();
  await expect(semiGroup.locator('.hm-list-row[data-code="000660"]')).toBeVisible();
  await assertNoForbiddenCopy(page);

  await main.getByRole("button", { name: /^테마 추가$/ }).click();
  const addPopover = page.getByRole("dialog", { name: "테마 추가" });
  await addPopover.getByRole("button", { name: /서버 공용 테마로 게시/ }).click();

  const publishDialog = page.getByRole("dialog", { name: "서버 공용 테마로 게시" });
  await expect(publishDialog).toBeVisible();
  await publishDialog.getByLabel("메모").fill("운영자 카탈로그 게시");
  await publishDialog.getByRole("button", { name: "v6로 게시" }).click();

  await expect(publishDialog).toHaveCount(0);
  await expect(page.locator(".ui-toast").last()).toContainText("추천 테마를 v6로 게시했습니다");
  expect(env.getCatalog().version).toBe(6);
  expect(env.getCatalog().themes.find((theme) => theme.name === "반도체")?.symbols).toContain("000660");
  await assertNoForbiddenCopy(page);
});

test("고래 창: 허브 스냅샷 수신 시 행과 감시 종목 수를 표시하고 금지어가 없다", async ({ page, context, scenario }) => {
  const hub = await FakeFeedHub.start();
  try {
    setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
    await showFeedHubMeta(context, hub.url);
    await hub.routeApi(context);
    whaleLayout(scenario);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    const whaleWin = page.getByTestId("whale-window");
    await expect(whaleWin).toBeVisible();
    await expect.poll(() => whaleSubscribes(hub).length).toBe(1);

    hub.push(WHALE_STREAM, SAMPLE_WHALE_SNAPSHOT);

    const rows = whaleWin.locator("tbody tr[data-symbol]");
    await expect(rows).toHaveCount(3);
    await expect(whaleWin.getByTestId("whale-watched-count")).toContainText("2,650종목");
    expect(scenario.live.opened).toBe(0);
    await assertNoForbiddenCopy(page);
  } finally {
    await hub.close();
  }
});

test("스크리너: 저장 조건식 실행 시 결과 행이 표시되고 금지어가 없다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
  scenario.documents.saveScreens({ revision: 1, screens: [OPERATOR_SAMPLE_SCREEN] });
  const expectedResult = highResult();
  screenerScenario(scenario, { status: readyStatus(), result: expectedResult });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await openScreener(page);
  await runButton(page).click();
  await expect(screenerRows(page)).toHaveCount(expectedResult.rows.length);
  await expect(screenerRows(page).first()).toBeVisible();
  await assertNoForbiddenCopy(page);
});

test("화면 저장: 레이아웃 저장과 차트 그리기가 같은 계정의 새 컨텍스트에 그대로 나타난다", async ({ page, browser, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  await layoutTrigger(page).click();
  await layoutMenu(page).getByRole("menuitem", { name: "새 이름으로 저장", exact: true }).click();
  await layoutMenu(page).getByRole("textbox", { name: "레이아웃 이름" }).fill("운영 배치");
  await layoutMenu(page).getByRole("button", { name: "저장", exact: true }).click();
  await expect(layoutTrigger(page)).toHaveAccessibleName("레이아웃: 운영 배치");

  let savedLayoutId = "";
  await pollSaved(() => {
    const found = scenario.publicMode.documents
      .ids("layouts")
      .find((id) => (scenario.publicMode.documents.body("layouts", id) as { name?: string } | undefined)?.name === "운영 배치");
    if (found) savedLayoutId = found;
    return found ?? null;
  }).not.toBeNull();
  await pollSaved(() => (scenario.publicMode.documents.body("settings", "main") as { lastLayoutId?: string } | undefined)?.lastLayoutId).toBe(savedLayoutId);

  await pickTool(page, "선", "수직선");
  const point = await chartPoint(page, 0.55, 0.45);
  await page.mouse.click(point.x, point.y);

  await pollSaved(() => Object.keys(((scenario.publicMode.documents.body("drawings", "IDX:001") as { items?: Record<string, unknown> } | undefined)?.items) ?? {}).length).toBe(1);
  await expect.poll(async () => (await mirror(page)).map((item) => item.tool)).toEqual(["vline"]);
  await assertNoForbiddenCopy(page);

  const secondContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await scenario.install(secondContext);
    const secondPage = await secondContext.newPage();
    await secondPage.goto("/");
    await expect(chartOf(cell(secondPage))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await expect(layoutTrigger(secondPage)).toHaveAccessibleName("레이아웃: 운영 배치");
    await expect.poll(async () => (await mirror(secondPage)).map((item) => item.tool)).toEqual(["vline"]);
    await assertNoForbiddenCopy(secondPage);
  } finally {
    await secondContext.close();
  }
});

test("셋업 묶음: 계정 A 내보내기 뒤 계정 B 새 컨텍스트에서 가져오면 문서 종류별 개수가 일치한다", async ({ page, browser, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"], account: "acct-op-a" });
  scenario.documents.saveWatchlists({
    revision: 200,
    lists: [{ id: "wl-op-a", name: "운영 관심", symbols: ["005930", "000660"], groups: [{ id: "g-op-a", name: "핵심", symbols: ["005930", "000660"] }] }],
  });
  scenario.documents.saveLayout({
    id: "layout-op-a",
    name: "운영 레이아웃",
    sync: { crosshair: false, scroll: false, crosshairScope: "all" },
    windows: [{ id: "cell-a", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: chartSettings() }],
    placement: { v: 1, dock: null, canvas: null },
    revision: 201,
  });
  scenario.documents.saveDrawing({
    id: "draw-op-a",
    symbol: "005930",
    tool: "hline",
    points: [{ t: 1_794_186_000, price: 70_000 }],
    text: "운영 지지선",
    style: { color: "#ff6b78", width: 2, dash: "solid", opacity: 1, fill: null },
    locked: false,
    hidden: false,
    periods: null,
    z: 1,
    group: null,
    scope: { kind: "symbol" },
    revision: 202,
  });
  scenario.documents.saveScreens({ revision: 203, screens: [OPERATOR_SAMPLE_SCREEN] });
  scenario.documents.saveHeatmapThemes({
    revision: 204,
    themes: [{ id: "hm-op-a", name: "반도체", symbols: ["005930", "000660"] }],
  });
  scenario.publicMode.documents.read("drawings", "005930");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const journalSeeded = await page.evaluate(async () => {
    const res = await fetch("/v1/documents/journal/2026-11", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        readVersion: 0,
        body: {
          revision: 1,
          entries: [{ accountRef: "acct-op-a", day: "2026-11-18", orderNo: "ord-op-1", code: "005930", memo: "운영 복기", tags: ["돌파"] }],
        },
      }),
    });
    return res.status;
  });
  expect(journalSeeded).toBe(200);

  await openSystemSettings(page);
  const dlgA = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await dlgA.getByRole("tab", { name: "데이터" }).click();

  const downloadPromise = page.waitForEvent("download");
  await dlgA.getByRole("button", { name: "셋업 내보내기" }).click();
  const download = await downloadPromise;
  const bundlePath = await download.path();
  if (bundlePath === null) throw new Error("셋업 묶음 다운로드 경로가 비어 있습니다");
  const exportedRaw = await readFile(bundlePath, "utf8");
  const exportedJson = JSON.parse(exportedRaw) as { version: number; documents: { kind: string; id: string; deleted?: boolean }[] };
  expect(exportedJson.version).toBe(1);

  const exportedCounts = new Map<SupportedDocumentKind, number>();
  for (const doc of exportedJson.documents) {
    if (doc.deleted) continue;
    const spec = SUPPORTED_KIND_SPECS.find((entry) => entry.wireKind === doc.kind);
    if (!spec) continue;
    exportedCounts.set(spec.documentKind, (exportedCounts.get(spec.documentKind) ?? 0) + 1);
  }
  for (const requiredKind of ["watchlists", "layouts", "drawings", "screens", "heatmap_themes", "journal"] as const) {
    expect(exportedCounts.get(requiredKind) ?? 0).toBeGreaterThanOrEqual(1);
  }
  await assertNoForbiddenCopy(page);

  const scenarioB = new Scenario(scenario.now);
  const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    installOperatorContextRoutes(scenarioB, "acct-op-b");
    await scenarioB.install(contextB);
    const pageB = await contextB.newPage();
    await pageB.goto("/");
    await expect(cell(pageB)).toHaveAttribute("aria-busy", "false");

    await openSystemSettings(pageB);
    const dlgB = pageB.getByRole("dialog", { name: "시스템 설정", exact: true });
    await dlgB.getByRole("tab", { name: "데이터" }).click();
    await dlgB.getByLabel("셋업 묶음 파일 선택").setInputFiles({
      name: "operator-setup-a.json",
      mimeType: "application/json",
      buffer: Buffer.from(exportedRaw, "utf8"),
    });

    const preview = dlgB.getByTestId("setup-bundle-preview");
    await expect(preview).toBeVisible();
    const overwriteRadios = preview.getByRole("radio", { name: "덮어쓰기" });
    const overlapCount = await overwriteRadios.count();
    for (let index = 0; index < overlapCount; index += 1) {
      await overwriteRadios.nth(index).click();
    }

    await preview.getByRole("button", { name: "가져오기 실행" }).click();
    const result = dlgB.getByTestId("setup-bundle-result");
    await expect(result).toBeVisible();

    for (const [kind, count] of exportedCounts) {
      const cells = result.locator(`tr[data-result-kind="${kind}"] td`);
      await expect(cells.nth(1)).toHaveText(String(count));
      await expect(cells.nth(2)).toHaveText("0");
      await expect(cells.nth(3)).toHaveText("0");
    }
    await assertNoForbiddenCopy(pageB);
  } finally {
    await contextB.close();
    await scenarioB.close();
  }
});

test("운영 페이지: 서비스 상태 7개 영역과 수집 현황판 표시, 쓰기 요청 0건 및 금지어 없음", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");

  const rail = page.getByRole("navigation", { name: "페이지 메뉴" });
  const opsLink = rail.getByRole("link", { name: "운영" });
  await expect(opsLink).toBeVisible();
  await opsLink.click();

  await expect(page).toHaveURL(/\/ops$/);
  const main = page.getByRole("main", { name: "운영" });
  for (const title of ["계정", "읽기 한도", "공용 자료", "스크리너 사본", "시세 원천", "AI 보조", "실시간 허브"]) {
    await expect(main.getByRole("region", { name: title })).toBeVisible();
  }
  await assertNoForbiddenCopy(page);

  await main.getByRole("tab", { name: "수집 현황판" }).click();
  await expect(main.getByRole("table", { name: "키별 상태" })).toBeVisible();
  await expect(main.getByRole("region", { name: "디스크 사용량" })).toContainText("800 GB");
  await assertNoForbiddenCopy(page);

  const opsWriteRequests = scenario.requests.filter((req) => {
    const { pathname } = new URL(req.url());
    return (pathname.startsWith("/v1/ops/") || pathname.startsWith("/api/collector/")) && WRITE_METHODS.has(req.method());
  });
  expect(opsWriteRequests).toEqual([]);
});

test("차단: 비운영자 세션은 /ops 접근 시 작업 영역으로 이동하고 /v1/ops/status는 404를 돌려준다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: [] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/ops");

  await expect(page).toHaveURL(/\/$/);
  const rail = page.getByRole("navigation", { name: "페이지 메뉴" });
  await expect(rail.getByRole("link", { name: "운영" })).toHaveCount(0);

  const statusCode = await page.evaluate(async () => (await fetch("/v1/ops/status")).status);
  expect(statusCode).toBe(404);
  await assertNoForbiddenCopy(page);
});

directTest.describe("주문 길", () => {
  directTest("운영자 직결 주문은 /api/trading/*과 게이트웨이를 거치지 않고 엔진 포트로 나간다", async ({ page, context, scenario, kiwoom, gateway, orderGateway }) => {
    await overlayOperatorDirectSession(context, APP_ORIGIN, gateway);
    await showDirectMeta(context, gateway);

    kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
    kiwoom.apiAnswer = (request) => {
      if (request.apiId === "kt00011") return { body: BIG_POWER };
      if (request.apiId === "kt10000") return { body: ACK_OK("0000999") };
      return undefined;
    };

    await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, false);
    await storeVaultKey(page, KEY_ONE);
    await page.reload();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await activateWindow(page, "호가주문");
    await expect(orderWin(page)).toBeVisible();
    await expect(orderWin(page)).toContainText(`****-**${userTail(ACCOUNT)}`);

    await cellAt(page, "buy", BASE).dblclick();
    await expect(orderStatus(page)).toContainText("접수 · 매수 10 · 70,000원");

    expect(kiwoom.apiRequests.filter((request) => request.apiId === "kt10000")).toHaveLength(1);
    expect(scenario.requests.filter((request) => new URL(request.url()).pathname.startsWith("/api/trading/"))).toEqual([]);
    expect(orderGateway.seen).toEqual([]);
    expect(gateway.gatewayRequests).toEqual([]);
    await expect(orderWin(page).getByTestId("account-label")).toHaveText(`키움 ****-**${userTail(ACCOUNT)}`);
    await assertNoForbiddenCopy(page, undefined, { excludeSelectors: ['[data-testid="account-label"]'] });
  });
});
