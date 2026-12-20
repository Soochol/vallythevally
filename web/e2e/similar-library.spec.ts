import { undoLatestToast } from "./fixtures/toasts";
import type { Page } from "@playwright/test";
import type { PatternBar } from "../src/api/generated/PatternBar";
import type { PatternSimilarRequest } from "../src/api/generated/PatternSimilarRequest";
import type { PatternSimilarResponse } from "../src/api/generated/PatternSimilarResponse";
import type { SimilarPattern } from "../src/api/generated/SimilarPattern";
import type { SimilarPatternInput } from "../src/api/generated/SimilarPatternInput";
import type { SimilarPatternSummary } from "../src/api/generated/SimilarPatternSummary";
import { DEFAULT_LAYOUT_ID, expect, test, withFirstChart, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000" });

function setSamsungChart(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined", period: "D" }),
  });
}

function makeBars(dates: readonly string[]): PatternBar[] {
  return dates.map((date, idx) => ({
    date,
    open: 59000 + idx * 300,
    high: 59900 + idx * 300,
    low: 58700 + idx * 300,
    close: 59600 + idx * 300,
    volume: 1200000 + idx * 40000,
    ma5: 59200 + idx * 250,
    ma20: 57600 + idx * 200,
    ma60: 55000 + idx * 100,
    atr20: 1100,
    vma20: 1000000,
  }));
}

function toSummary(doc: SimilarPattern): SimilarPatternSummary {
  return {
    id: doc.id,
    name: doc.name,
    memo: doc.memo,
    tags: doc.tags,
    code: doc.ref.code,
    stockName: doc.ref.name,
    start: doc.ref.start,
    end: doc.ref.end,
    barCount: doc.ref.barCount,
    frame: doc.ref.frame,
    bars: doc.ref.bars,
    coreStartIndex: doc.ref.coreStartIndex,
    filters: doc.filters,
    bookmarkCount: doc.bookmarks.length,
    snapshotCount: doc.snapshot.length,
    savedLastDay: doc.savedLastDay,
    revision: doc.revision,
    updatedAt: doc.updatedAt,
  };
}

function makeInitialSearchResponse(): PatternSimilarResponse {
  const refBars = makeBars(["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30"]);
  return {
    generation: 30,
    lastDay: "2026-10-30",
    reference: {
      code: "005930",
      name: "삼성전자",
      start: "2026-10-26",
      end: "2026-10-30",
      barCount: 5,
      frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "support20" },
      features: refBars.map((_, i) => ({
        body: 0.55,
        upperTail: 0.1,
        lowerTail: 0.1,
        gap: 0,
        volRatio: 0.2,
        ma5Dist: 0.3 + i * 0.1,
        ma20Dist: 1.5 + i * 0.1,
        dir: "up" as const,
      })),
      bars: refBars,
      coreStartIndex: 0,
    },
    scanned: { total: 11000, passedFrame: 350, aboveMinScore: 2 },
    matches: [
      {
        code: "000660",
        name: "SK하이닉스",
        start: "2026-09-07",
        end: "2026-09-11",
        score: 89,
        components: { body: 90, tail: 86, gap: 84, maPosition: null, volume: null },
        dtwShift: 0,
        dirMismatches: 0,
        frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "support20" },
        bars: makeBars(["2026-09-07", "2026-09-11"]),
        coreStartIndex: 0,
      },
      {
        code: "035420",
        name: "NAVER",
        start: "2026-08-10",
        end: "2026-08-14",
        score: 83,
        components: { body: 84, tail: 82, gap: 80, maPosition: null, volume: null },
        dtwShift: 0,
        dirMismatches: 0,
        frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "support20" },
        bars: makeBars(["2026-08-10", "2026-08-14"]),
        coreStartIndex: 0,
      },
    ],
    elapsedMs: 6,
    cached: false,
  };
}

function makeResearchResponse(): PatternSimilarResponse {
  const base = makeInitialSearchResponse();
  return {
    ...base,
    generation: 31,
    lastDay: "2026-11-06",
    matches: [
      {
        code: "005380",
        name: "현대차",
        start: "2026-11-02",
        end: "2026-11-06",
        score: 91,
        components: { body: 92, tail: 88, gap: 87, maPosition: null, volume: null },
        dtwShift: 0,
        dirMismatches: 0,
        frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "support20" },
        bars: makeBars(["2026-11-02", "2026-11-06"]),
        coreStartIndex: 0,
      },
      base.matches[1]!,
    ],
  };
}

async function openSimilarWindow(page: Page) {
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^유사 패턴/ }).click();
  await expect(page.getByTestId("similar-window")).toBeVisible();
}

function installLibraryMock(scenario: Scenario) {
  const store = new Map<string, SimilarPattern>();
  const tombstones = new Map<string, number>();
  let putCount = 0;
  let deleteCount = 0;
  let heldDeleteGate: Promise<void> | null = null;
  let releaseHeldDelete: (() => void) | null = null;

  scenario.on("/api/setup/similar-patterns", (req) => {
    if (req.method() === "GET") {
      return { body: [...store.values()].map(toSummary) };
    }
    return { status: 405, body: { code: "method_not_allowed", message: "method not allowed" } };
  });

  scenario.on((url) => url.pathname.startsWith("/api/setup/similar-patterns/"), async (req) => {
    const id = decodeURIComponent(new URL(req.url()).pathname.split("/").pop()!);
    if (req.method() === "GET") {
      const found = store.get(id);
      if (!found) return { status: 404, body: { error: { code: "not_found", message: "not found", reason: null, retryAt: null, manualActionRequired: false } } };
      return { body: found };
    }
    if (req.method() === "PUT") {
      const body = req.postDataJSON() as SimilarPatternInput;
      const existing = store.get(id);
      const knownRev = Math.max(existing?.revision ?? -1, tombstones.get(id) ?? -1);
      if (knownRev >= 0 && body.revision <= knownRev) {
        return {
          status: 409,
          body: {
            error: {
              code: "stale_revision",
              message: `더 새 편집(revision ${knownRev})이 이미 저장돼 있습니다`,
              reason: null,
              retryAt: null,
              manualActionRequired: false,
            },
          },
        };
      }
      putCount += 1;
      tombstones.delete(id);
      const saved: SimilarPattern = {
        ...body,
        id,
        revision: body.revision,
        updatedAt: 1794200000 + putCount,
      };
      store.set(id, saved);
      return { body: saved };
    }
    if (req.method() === "DELETE") {
      deleteCount += 1;
      const existing = store.get(id);
      tombstones.set(id, Math.max((existing?.revision ?? 0) + 1, Date.now()));
      store.delete(id);
      const gate = heldDeleteGate;
      if (gate) {
        heldDeleteGate = null;
        await gate;
      }
      return { status: 204, body: "" };
    }
    return { status: 405, body: { error: { code: "method_not_allowed", message: "method not allowed", reason: null, retryAt: null, manualActionRequired: false } } };
  });

  const releaseDelete = () => {
    const release = releaseHeldDelete;
    releaseHeldDelete = null;
    heldDeleteGate = null;
    release?.();
  };
  scenario.onClose(releaseDelete);

  return {
    store,
    counts: () => ({ putCount, deleteCount }),
    holdNextDelete: () => {
      releaseDelete();
      heldDeleteGate = new Promise<void>((resolve) => {
        releaseHeldDelete = resolve;
      });
    },
    releaseDelete,
  };
}

test("패턴 저장·스냅숏 불러오기·오늘 시장에서 다시 찾기(NEW/저장 당시)·삭제 되돌리기를 검증한다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  const lib = installLibraryMock(scenario);
  const searches: PatternSimilarRequest[] = [];
  scenario.on("/api/patterns/similar", (req) => {
    const body = req.postDataJSON() as PatternSimilarRequest;
    searches.push(body);
    return {
      body: body.ref.kind === "features" ? makeResearchResponse() : makeInitialSearchResponse(),
    };
  });

  await page.goto("/");
  await openSimilarWindow(page);

  await page.getByTestId("similar-empty-recent-5").click();
  await expect(page.getByTestId("similar-result-count")).toContainText("2건");
  expect(searches).toHaveLength(1);

  await page.locator('[data-case-key="000660@2026-09-11"]').getByTestId("similar-row-star").click();

  await page.getByTestId("similar-save-btn").click();
  await expect(page.getByTestId("similar-save-modal")).toBeVisible();
  await page.getByTestId("similar-save-name").fill("정배열 20선 눌림");
  await page.getByTestId("similar-save-memo").fill("눌림 뒤 거래량 줄며 양봉");
  await page.getByTestId("similar-save-tag-input").fill("눌림목");
  await page.getByTestId("similar-save-tag-input").press("Enter");
  await page.getByTestId("similar-save-submit").click();

  await expect(page.getByTestId("similar-save-modal")).toHaveCount(0);
  await expect(page.getByTestId("similar-library-trigger")).toContainText("저장된 패턴 1");
  expect(lib.counts().putCount).toBe(1);

  const savedId = [...lib.store.keys()][0]!;

  await page.getByTestId("similar-library-trigger").click();
  await expect(page.getByTestId("similar-library-popover")).toBeVisible();
  await expect(page.getByTestId(`similar-lib-card-${savedId}`)).toContainText("정배열 20선 눌림");
  await expect(page.getByTestId(`similar-lib-card-${savedId}`)).toContainText("눌림 뒤 거래량 줄며 양봉");
  const libraryPopover = page.getByTestId("similar-library-popover");
  await expect(libraryPopover.locator(".pop-frame")).toHaveCount(1);
  await expect(libraryPopover.locator(".pop-frame-title")).toContainText("저장된 패턴");
  await expect(page.getByTestId(`similar-lib-card-${savedId}`)).toHaveClass(/win-card/);
  expect(await page.getByTestId(`similar-lib-card-${savedId}`).evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("0px");

  await page.getByTestId(`similar-lib-load-${savedId}`).click();
  await expect(page.getByTestId("similar-library-popover")).toHaveCount(0);
  await expect(page.getByTestId("similar-snapshot-banner")).toContainText("저장 당시 결과예요");
  expect(searches).toHaveLength(1);

  await page.getByTestId("similar-save-btn").click();
  await expect(page.getByTestId("similar-save-overwrite")).toBeVisible();
  await page.getByTestId("similar-save-name").fill("정배열 20선 눌림 v2");
  await page.getByTestId("similar-save-overwrite").click();
  await expect(page.getByTestId("similar-save-modal")).toHaveCount(0);
  expect(lib.counts().putCount).toBe(2);
  expect(lib.store.get(savedId)?.name).toBe("정배열 20선 눌림 v2");

  await page.getByTestId("similar-research-today").click();
  await expect.poll(() => searches.length).toBe(2);
  expect(searches[1]?.ref.kind).toBe("features");
  await expect(page.getByTestId("similar-new-banner")).toContainText("저장 뒤 새로 생긴 사례 1건");
  await expect(page.locator('[data-case-key="005380@2026-11-06"]')).toContainText("NEW");
  await expect(page.locator('[data-case-key="000660@2026-09-11"]')).toContainText("저장 당시");

  await page.getByTestId("similar-library-trigger").click();
  await page.getByRole("button", { name: "#눌림목" }).click();
  lib.holdNextDelete();
  await page.getByTestId(`similar-lib-delete-${savedId}`).click();
  await expect.poll(() => lib.counts().deleteCount).toBe(1);
  await expect(page.getByTestId(`similar-lib-card-${savedId}`)).toHaveCount(0);

  await undoLatestToast(page);
  lib.releaseDelete();
  await expect.poll(() => lib.counts().putCount).toBe(3);
  await expect(page.getByTestId(`similar-lib-card-${savedId}`)).toBeVisible();
});

test("이 브라우저에만 저장한 패턴은 마이그레이션 띠로 계정에 옮길 수 있다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  const lib = installLibraryMock(scenario);
  scenario.on("/api/patterns/similar", () => ({ body: makeInitialSearchResponse() }));

  await page.goto("/");
  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  await expect(page.getByTestId("similar-result-count")).toContainText("2건");

  await page.getByTestId("similar-save-btn").click();
  await page.getByTestId("similar-save-name").fill("브라우저 로컬 패턴");
  await page.getByTestId("similar-save-target-local").click();
  await page.getByTestId("similar-save-submit").click();
  await expect(page.getByTestId("similar-save-modal")).toHaveCount(0);
  expect(lib.counts().putCount).toBe(0);

  await page.getByTestId("similar-library-trigger").click();
  await expect(page.getByTestId("similar-migrate-banner")).toContainText("이 브라우저의 패턴 1개를 계정으로 옮기기");
  await page.getByTestId("similar-migrate-btn").click();

  await expect.poll(() => lib.counts().putCount).toBe(1);
  await expect(page.getByTestId("similar-migrate-banner")).toHaveCount(0);
  await expect(page.getByTestId("similar-library-list")).toContainText("브라우저 로컬 패턴");
  await expect(page.getByTestId("similar-library-list")).toContainText("동기화");
});
