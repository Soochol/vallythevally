import { describe, expect, test } from "vitest";
import type { HeatmapTheme } from "../api/generated/HeatmapTheme";
import type { CatalogTheme } from "../api/generated/contract/CatalogTheme";
import {
  catalogDiff,
  catalogSymbolCount,
  formatCatalogUpdatedDate,
  importCatalogNotices,
  importCatalogThemes,
  isCatalogAvailable,
  isCatalogDiffEmpty,
  parseCatalogSeenVersion,
  previewCatalogImport,
} from "./heatmapCatalog";
import { MAX_THEMES } from "./heatmapThemes";

const CATALOG: readonly CatalogTheme[] = [
  { id: "t-semi", name: "반도체", symbols: ["005930", "000660", "042700"] },
  { id: "t-ship", name: "조선", symbols: ["010140", "009540"] },
  { id: "t-robot", name: "로봇", symbols: ["277810"] },
];

const MINE: readonly HeatmapTheme[] = [
  { id: "my-1", name: "반도체", symbols: ["005930"] },
  { id: "my-2", name: "지주", symbols: ["028260"] },
];

function seqIds() {
  let n = 0;
  return () => `new-${++n}`;
}

describe("importCatalogThemes", () => {
  test("add-new 모드는 이름이 같은 테마를 건너뛰고 새 테마만 새 UUID로 맨 뒤에 붙인다", () => {
    const picked = new Set(["t-semi", "t-ship", "t-robot"]);
    const result = importCatalogThemes(MINE, CATALOG, picked, "add-new", seqIds());

    expect(result.themes).toEqual([
      { id: "my-1", name: "반도체", symbols: ["005930"] },
      { id: "my-2", name: "지주", symbols: ["028260"] },
      { id: "new-1", name: "조선", symbols: ["010140", "009540"] },
      { id: "new-2", name: "로봇", symbols: ["277810"] },
    ]);
    expect(result.themes.map((t) => t.id)).not.toContain("t-ship");
    expect(result.themes.map((t) => t.id)).not.toContain("t-robot");
    expect(result.addedIds).toEqual(["new-1", "new-2"]);
    expect(result.updatedIds).toEqual([]);
    expect(result.report).toEqual({
      mode: "add-new",
      added: ["조선", "로봇"],
      updated: [],
      skipped: ["반도체"],
      overThemeLimit: [],
    });
  });

  test("update-same 모드는 이름이 같은 내 테마의 id와 자리를 유지한 채 종목만 서버 것으로 바꾼다", () => {
    const picked = new Set(["t-semi", "t-ship"]);
    const result = importCatalogThemes(MINE, CATALOG, picked, "update-same", seqIds());

    expect(result.themes).toEqual([
      { id: "my-1", name: "반도체", symbols: ["005930", "000660", "042700"] },
      { id: "my-2", name: "지주", symbols: ["028260"] },
      { id: "new-1", name: "조선", symbols: ["010140", "009540"] },
    ]);
    expect(result.addedIds).toEqual(["new-1"]);
    expect(result.updatedIds).toEqual(["my-1"]);
    expect(result.report).toEqual({
      mode: "update-same",
      added: ["조선"],
      updated: ["반도체"],
      skipped: [],
      overThemeLimit: [],
    });
  });

  test("replace 모드는 기존 테마를 모두 버리고 고른 추천 테마에 새 id를 부여해 대체한다", () => {
    const picked = new Set(["t-semi", "t-robot"]);
    const result = importCatalogThemes(MINE, CATALOG, picked, "replace", seqIds());

    expect(result.themes).toEqual([
      { id: "new-1", name: "반도체", symbols: ["005930", "000660", "042700"] },
      { id: "new-2", name: "로봇", symbols: ["277810"] },
    ]);
    expect(result.addedIds).toEqual(["new-1", "new-2"]);
    expect(result.report).toEqual({
      mode: "replace",
      added: ["반도체", "로봇"],
      updated: [],
      skipped: [],
      overThemeLimit: [],
    });
  });

  test("빈 선택은 어떤 모드에서도 내 테마를 바꾸지 않는다", () => {
    const empty = new Set<string>();
    for (const mode of ["add-new", "update-same", "replace"] as const) {
      const result = importCatalogThemes(MINE, CATALOG, empty, mode, seqIds());
      expect(result.themes).toEqual(MINE);
      expect(result.report.added).toEqual([]);
      expect(result.report.updated).toEqual([]);
      expect(result.report.skipped).toEqual([]);
      expect(result.report.overThemeLimit).toEqual([]);
    }
  });

  test("100테마 상한을 넘으면 남는 테마를 건너뛰고 overThemeLimit에 기록한다", () => {
    const fullMine: HeatmapTheme[] = Array.from({ length: MAX_THEMES - 1 }, (_, i) => ({
      id: `m-${i}`,
      name: `내테마${i}`,
      symbols: [],
    }));
    const picked = new Set(CATALOG.map((t) => t.id));
    const result = importCatalogThemes(fullMine, CATALOG, picked, "add-new", seqIds());

    expect(result.themes).toHaveLength(MAX_THEMES);
    expect(result.report.added).toEqual(["반도체"]);
    expect(result.report.overThemeLimit).toEqual(["조선", "로봇"]);
    expect(importCatalogNotices(result.report)).toEqual([
      "추천 테마 1개를 가져왔습니다.",
      `테마가 ${MAX_THEMES}개를 넘어 건너뜀: 조선, 로봇`,
    ]);
  });

  test("replace 모드에서도 100테마 상한을 초과한 선택은 잘라내고 안내한다", () => {
    const hugeCatalog: CatalogTheme[] = Array.from({ length: MAX_THEMES + 3 }, (_, i) => ({
      id: `c-${i}`,
      name: `추천${i}`,
      symbols: ["005930"],
    }));
    const picked = new Set(hugeCatalog.map((t) => t.id));
    const result = importCatalogThemes(MINE, hugeCatalog, picked, "replace", seqIds());

    expect(result.themes).toHaveLength(MAX_THEMES);
    expect(result.report.added).toHaveLength(MAX_THEMES);
    expect(result.report.overThemeLimit).toEqual(["추천100", "추천101", "추천102"]);
    expect(importCatalogNotices(result.report)).toEqual([
      `내 테마를 추천 테마 ${MAX_THEMES}개로 바꿨습니다.`,
      `테마가 ${MAX_THEMES}개를 넘어 건너뜀: 추천100, 추천101, 추천102`,
    ]);
  });

  test("previewCatalogImport는 3개 모드에서 importCatalogThemes의 report와 일치한다", () => {
    const picked = new Set(["t-semi", "t-ship", "t-robot"]);
    for (const mode of ["add-new", "update-same", "replace"] as const) {
      expect(previewCatalogImport(MINE, CATALOG, picked, mode)).toEqual(
        importCatalogThemes(MINE, CATALOG, picked, mode, seqIds()).report,
      );
    }
  });
});

describe("importCatalogNotices", () => {
  test("건너뛴 테마가 5개 이상이면 앞 4개와 외 N개로 줄인다", () => {
    const notices = importCatalogNotices({
      mode: "add-new",
      added: ["신규"],
      updated: [],
      skipped: ["가", "나", "다", "라", "마", "바"],
      overThemeLimit: [],
    });
    expect(notices).toEqual([
      "추천 테마 1개를 가져왔습니다.",
      "이름이 같은 테마가 있어 건너뜀: 가, 나, 다, 라 외 2개",
    ]);
  });

  test("갱신만 있을 때 갱신 안내 문구를 만든다", () => {
    const notices = importCatalogNotices({
      mode: "update-same",
      added: [],
      updated: ["반도체", "조선"],
      skipped: [],
      overThemeLimit: [],
    });
    expect(notices).toEqual(["추천 테마 2개를 갱신했습니다."]);
  });
});

describe("catalogDiff", () => {
  test("추가·삭제·종목 변경·순서 변경을 이름으로 비교한다", () => {
    const before: CatalogTheme[] = [
      { id: "1", name: "반도체", symbols: ["005930", "000660"] },
      { id: "2", name: "조선", symbols: ["010140", "009540"] },
      { id: "3", name: "지주", symbols: ["028260"] },
      { id: "4", name: "유지", symbols: ["035420"] },
    ];
    const after: CatalogTheme[] = [
      { id: "a", name: "반도체", symbols: ["005930", "042700"] },
      { id: "b", name: "조선", symbols: ["009540", "010140"] },
      { id: "c", name: "유지", symbols: ["035420"] },
      { id: "d", name: "로봇", symbols: ["277810"] },
    ];
    const diff = catalogDiff(before, after);
    expect(diff.added.map((t) => t.name)).toEqual(["로봇"]);
    expect(diff.removed.map((t) => t.name)).toEqual(["지주"]);
    expect(diff.changed).toEqual([
      { name: "반도체", plus: ["042700"], minus: ["000660"], moved: false },
      { name: "조선", plus: [], minus: [], moved: true },
    ]);
    expect(isCatalogDiffEmpty(diff)).toBe(false);
    expect(isCatalogDiffEmpty(catalogDiff(before, before))).toBe(true);
  });
});

describe("카탈로그 표시 도우미", () => {
  test("version 0이거나 테마가 없으면 비가용으로 판정한다", () => {
    expect(isCatalogAvailable(undefined)).toBe(false);
    expect(isCatalogAvailable({ version: 0, updatedAtMs: 0, themes: [] })).toBe(false);
    expect(isCatalogAvailable({ version: 1, updatedAtMs: 1000, themes: [] })).toBe(false);
    expect(isCatalogAvailable({ version: 1, updatedAtMs: 1000, themes: [...CATALOG] })).toBe(true);
  });

  test("KST 날짜와 종목 수 합계를 계산한다", () => {
    const dec3Kst = Date.parse("2026-12-03T15:30:00+09:00");
    expect(formatCatalogUpdatedDate(dec3Kst)).toBe("12월 3일");
    expect(formatCatalogUpdatedDate(0)).toBe("");
    expect(catalogSymbolCount(CATALOG)).toBe(6);
  });

  test("heatmapCatalogSeen 버전 파싱은 양의 정수만 받아들인다", () => {
    expect(parseCatalogSeenVersion(12)).toBe(12);
    expect(parseCatalogSeenVersion(0)).toBe(0);
    expect(parseCatalogSeenVersion(-3)).toBe(0);
    expect(parseCatalogSeenVersion(1.5)).toBe(0);
    expect(parseCatalogSeenVersion("12")).toBe(0);
    expect(parseCatalogSeenVersion(undefined)).toBe(0);
  });
});
