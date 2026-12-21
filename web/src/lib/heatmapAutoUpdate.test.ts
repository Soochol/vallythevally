import { describe, expect, test } from "vitest";
import type { HeatmapTheme } from "../api/generated/HeatmapTheme";
import type { CatalogSymbolReason } from "../api/generated/contract/CatalogSymbolReason";
import type { HeatmapCatalog } from "../api/generated/contract/HeatmapCatalog";
import type { HeatmapCatalogChanges } from "../api/generated/contract/HeatmapCatalogChanges";
import {
  applyCatalogChanges,
  applyInitialAutoUpdate,
  collectSummarySymbolCodes,
  DEFAULT_HEATMAP_AUTO_UPDATE_PREF,
  formatAutoUpdateDateTime,
  isSafeHttpsUrl,
  parseHeatmapAutoUpdatePref,
  parseStoredAutoUpdateRecord,
  previewInitialAutoUpdate,
  revertAutoUpdatePatch,
  type AutoUpdateRecord,
} from "./heatmapAutoUpdate";
import { MAX_THEME_SYMBOLS, MAX_THEMES } from "./heatmapThemes";

function seqIds(prefix = "auto") {
  let count = 0;
  return () => `${prefix}-${++count}`;
}

const UPDATED_AT = Date.parse("2026-12-21T15:20:00+09:00");

describe("parseHeatmapAutoUpdatePref", () => {
  test("유효한 객체만 파싱하고 잘못된 값은 기본값으로 내린다", () => {
    expect(parseHeatmapAutoUpdatePref(undefined)).toEqual(DEFAULT_HEATMAP_AUTO_UPDATE_PREF);
    expect(parseHeatmapAutoUpdatePref(null)).toEqual(DEFAULT_HEATMAP_AUTO_UPDATE_PREF);
    expect(parseHeatmapAutoUpdatePref("yes")).toEqual(DEFAULT_HEATMAP_AUTO_UPDATE_PREF);
    expect(parseHeatmapAutoUpdatePref([])).toEqual(DEFAULT_HEATMAP_AUTO_UPDATE_PREF);
    expect(parseHeatmapAutoUpdatePref({ enabled: true, appliedVersion: 5, lastPoppedVersion: 4 })).toEqual({
      enabled: true,
      appliedVersion: 5,
      lastPoppedVersion: 4,
    });
    expect(parseHeatmapAutoUpdatePref({ enabled: "true", appliedVersion: -1, lastPoppedVersion: 1.5 })).toEqual({
      enabled: false,
      appliedVersion: 0,
      lastPoppedVersion: 0,
    });
  });

  test("KST 날짜·시각을 표시 형식으로 포맷한다", () => {
    expect(formatAutoUpdateDateTime(UPDATED_AT)).toBe("12월 21일 15:20");
    expect(formatAutoUpdateDateTime(0)).toBe("");
  });
});

describe("previewInitialAutoUpdate & applyInitialAutoUpdate", () => {
  test("없는 테마와 없는 종목만 추가하고 내 테마·종목과 순서는 건드리지 않는다", () => {
    const mine: HeatmapTheme[] = [
      { id: "m-2", name: "지주", symbols: ["028260"] },
      { id: "m-1", name: "반도체", symbols: ["000660", "999999"] },
    ];
    const catalog: HeatmapCatalog = {
      version: 3,
      updatedAtMs: UPDATED_AT,
      themes: [
        { id: "c-1", name: "반도체", symbols: ["005930", "000660", "IDX:001"] },
        { id: "c-2", name: "유전체", symbols: ["111111", "222222"] },
      ],
    };
    const reasons: CatalogSymbolReason[] = [
      {
        theme: "유전체",
        symbol: "111111",
        reason: "유전체주로 함께 보도",
        source: { name: "핀포인트뉴스", url: "https://example.com/1" },
      },
      {
        theme: "유전체",
        symbol: "222222",
        reason: "유전체주로 함께 보도",
        source: { name: "핀포인트뉴스", url: "https://example.com/1" },
      },
    ];

    const preview = previewInitialAutoUpdate(mine, catalog, reasons);
    const applied = applyInitialAutoUpdate(mine, catalog, reasons, seqIds());

    expect(preview).toEqual(applied.summary);
    expect(applied.themes).toEqual([
      { id: "m-2", name: "지주", symbols: ["028260"] },
      { id: "m-1", name: "반도체", symbols: ["000660", "999999", "005930"] },
      { id: "auto-1", name: "유전체", symbols: ["111111", "222222"] },
    ]);
    expect(applied.summary.freshThemeCount).toBe(1);
    expect(applied.summary.addedSymbolCount).toBe(3);
    expect(applied.summary.removedSymbolCount).toBe(0);
    expect(applied.summary.documentChanged).toBe(true);
    expect(applied.summary.entries).toEqual([
      {
        theme: "반도체",
        fresh: false,
        added: [{ symbols: ["005930"] }],
        removed: [],
      },
      {
        theme: "유전체",
        fresh: true,
        added: [
          {
            symbols: ["111111", "222222"],
            reason: "유전체주로 함께 보도",
            source: { name: "핀포인트뉴스", url: "https://example.com/1" },
          },
        ],
        removed: [],
      },
    ]);
  });

  test("카탈로그의 모든 테마와 종목을 이미 갖고 있으면 빈 요약과 alreadyReflected false를 반환한다", () => {
    const mine: HeatmapTheme[] = [
      { id: "m-1", name: "반도체", symbols: ["005930", "000660", "999999"] },
      { id: "m-2", name: "유전체", symbols: ["111111", "222222"] },
    ];
    const catalog: HeatmapCatalog = {
      version: 3,
      updatedAtMs: UPDATED_AT,
      themes: [
        { id: "c-1", name: "반도체", symbols: ["005930", "000660"] },
        { id: "c-2", name: "유전체", symbols: ["111111", "222222"] },
      ],
    };

    const preview = previewInitialAutoUpdate(mine, catalog);
    const applied = applyInitialAutoUpdate(mine, catalog, [], seqIds());

    expect(preview).toEqual(applied.summary);
    expect(applied.themes).toEqual(mine);
    expect(applied.summary).toEqual({
      version: 3,
      updatedAtMs: UPDATED_AT,
      freshThemeCount: 0,
      addedSymbolCount: 0,
      removedSymbolCount: 0,
      removedThemeCount: 0,
      entries: [],
      skipped: [],
      documentChanged: false,
      alreadyReflected: false,
    });
  });
});

describe("applyCatalogChanges", () => {
  test("사용자 테마·종목 순서를 지키며 추가·제외·새 테마를 합치고 내가 뺀 종목은 되살아나지 않는다", () => {
    const mine: HeatmapTheme[] = [
      { id: "m-ship", name: "조선", symbols: ["009540", "010140"] },
      { id: "m-semi", name: "반도체", symbols: ["005930"] },
    ];
    const changes: HeatmapCatalogChanges = {
      since: 1,
      version: 2,
      updatedAtMs: UPDATED_AT,
      addedThemes: [{ id: "c-bio", name: "유전체", symbols: ["111111", "222222"] }],
      removedThemes: [],
      changedThemes: [
        { name: "반도체", added: ["042700"], removed: [] },
        { name: "조선", added: ["042660"], removed: ["009540"] },
      ],
      reasons: [
        {
          theme: "유전체",
          symbol: "111111",
          reason: "유전체 테마 보도",
          source: { name: "뉴스핌", url: "https://example.com/news" },
        },
        {
          theme: "유전체",
          symbol: "222222",
          reason: "유전체 테마 보도",
          source: { name: "뉴스핌", url: "https://example.com/news" },
        },
        { theme: "반도체", symbol: "042700", reason: "HBM 장비 수주" },
      ],
    };

    const result = applyCatalogChanges(mine, changes, seqIds());
    expect(result.themes).toEqual([
      { id: "m-ship", name: "조선", symbols: ["010140", "042660"] },
      { id: "m-semi", name: "반도체", symbols: ["005930", "042700"] },
      { id: "auto-1", name: "유전체", symbols: ["111111", "222222"] },
    ]);
    expect(result.summary.freshThemeCount).toBe(1);
    expect(result.summary.addedSymbolCount).toBe(4);
    expect(result.summary.removedSymbolCount).toBe(1);
    expect(result.summary.documentChanged).toBe(true);
    expect(result.summary.alreadyReflected).toBe(false);
    expect(result.summary.entries).toEqual([
      {
        theme: "반도체",
        fresh: false,
        added: [{ symbols: ["042700"], reason: "HBM 장비 수주" }],
        removed: [],
      },
      {
        theme: "조선",
        fresh: false,
        added: [{ symbols: ["042660"] }],
        removed: ["009540"],
      },
      {
        theme: "유전체",
        fresh: true,
        added: [
          {
            symbols: ["111111", "222222"],
            reason: "유전체 테마 보도",
            source: { name: "뉴스핌", url: "https://example.com/news" },
          },
        ],
        removed: [],
      },
    ]);
  });

  test("사용자가 지우거나 이름을 바꾼 테마의 변경은 되살리지 않고 건너뜀에 적는다", () => {
    const mine: HeatmapTheme[] = [
      { id: "m-renamed", name: "내 신규상장", symbols: ["005930"] },
    ];
    const changes: HeatmapCatalogChanges = {
      since: 1,
      version: 2,
      updatedAtMs: UPDATED_AT,
      addedThemes: [],
      removedThemes: [],
      changedThemes: [{ name: "신규상장", added: ["123456"], removed: ["999999"] }],
      reasons: [],
    };

    const result = applyCatalogChanges(mine, changes, seqIds());
    expect(result.themes).toEqual(mine);
    expect(result.summary.documentChanged).toBe(false);
    expect(result.summary.alreadyReflected).toBe(false);
    expect(result.summary.skipped).toEqual([{ theme: "신규상장", kind: "missing_mine" }]);
  });

  test("서버에서 삭제한 테마는 고치지 않은 테마만 지우고 종목을 더하거나 뺀 테마는 남긴다", () => {
    const mine: HeatmapTheme[] = [
      { id: "m-untouched", name: "그대로", symbols: ["000660", "005930"] },
      { id: "m-added", name: "종목추가함", symbols: ["010140", "009540", "042660"] },
      { id: "m-removed", name: "종목뺌", symbols: ["086520"] },
    ];
    const changes: HeatmapCatalogChanges = {
      since: 1,
      version: 2,
      updatedAtMs: UPDATED_AT,
      addedThemes: [],
      removedThemes: [
        { id: "c-1", name: "그대로", symbols: ["005930", "000660"] },
        { id: "c-2", name: "종목추가함", symbols: ["010140", "009540"] },
        { id: "c-3", name: "종목뺌", symbols: ["086520", "028260"] },
      ],
      changedThemes: [],
      reasons: [],
    };

    const result = applyCatalogChanges(mine, changes, seqIds());
    expect(result.themes.map((t) => t.name)).toEqual(["종목추가함", "종목뺌"]);
    expect(result.summary.removedThemeCount).toBe(1);
    expect(result.patch.removedThemes).toEqual([
      { theme: { id: "m-untouched", name: "그대로", symbols: ["000660", "005930"] }, prevIndex: 0 },
    ]);
  });

  test("같은 변경분을 두 번 적용해도 테마와 종목이 중복되지 않고 두 번째는 변경 없음이 된다", () => {
    const mine: HeatmapTheme[] = [{ id: "m-1", name: "반도체", symbols: ["005930"] }];
    const changes: HeatmapCatalogChanges = {
      since: 1,
      version: 2,
      updatedAtMs: UPDATED_AT,
      addedThemes: [{ id: "c-bio", name: "유전체", symbols: ["111111", "222222"] }],
      removedThemes: [],
      changedThemes: [{ name: "반도체", added: ["000660"], removed: [] }],
      reasons: [],
    };

    const first = applyCatalogChanges(mine, changes, seqIds("tab1"));
    const second = applyCatalogChanges(first.themes, changes, seqIds("tab2"));

    expect(second.themes).toEqual(first.themes);
    expect(second.summary.documentChanged).toBe(false);
    expect(second.summary.alreadyReflected).toBe(true);
    expect(second.summary.freshThemeCount).toBe(1);
    expect(second.summary.addedSymbolCount).toBe(3);
  });

  test("운영자 작업 공간처럼 이미 최신이 반영된 경우 문서를 바꾸지 않고 요약을 만든다", () => {
    const operatorMine: HeatmapTheme[] = [
      { id: "op-1", name: "반도체", symbols: ["005930", "000660"] },
      { id: "op-2", name: "유전체", symbols: ["111111"] },
    ];
    const changes: HeatmapCatalogChanges = {
      since: 1,
      version: 2,
      updatedAtMs: UPDATED_AT,
      addedThemes: [{ id: "c-2", name: "유전체", symbols: ["111111"] }],
      removedThemes: [{ id: "c-3", name: "옛테마", symbols: ["028260"] }],
      changedThemes: [{ name: "반도체", added: ["000660"], removed: ["099999"] }],
      reasons: [{ theme: "유전체", symbol: "111111", reason: "운영자 추가" }],
    };

    const result = applyCatalogChanges(operatorMine, changes, seqIds());
    expect(result.themes).toEqual(operatorMine);
    expect(result.summary.documentChanged).toBe(false);
    expect(result.summary.alreadyReflected).toBe(true);
    expect(result.summary.freshThemeCount).toBe(1);
    expect(result.summary.addedSymbolCount).toBe(2);
    expect(result.summary.removedSymbolCount).toBe(1);
    expect(result.summary.removedThemeCount).toBe(1);
    expect(result.summary.entries[0]?.added[0]?.reason).toBe("운영자 추가");
  });

  test("테마 100개 상한과 테마당 60종목 상한을 넘으면 초과분을 버리고 건너뜀에 적는다", () => {
    const nearLimitThemes: HeatmapTheme[] = Array.from({ length: MAX_THEMES }, (_, i) => ({
      id: `t-${i}`,
      name: i === 0 ? "반도체" : `테마${i}`,
      symbols: i === 0 ? Array.from({ length: MAX_THEME_SYMBOLS - 1 }, (_, j) => String(100000 + j)) : [],
    }));
    const changes: HeatmapCatalogChanges = {
      since: 1,
      version: 2,
      updatedAtMs: UPDATED_AT,
      addedThemes: [{ id: "c-over", name: "넘치는테마", symbols: ["005930"] }],
      removedThemes: [],
      changedThemes: [{ name: "반도체", added: ["900001", "900002", "900003"], removed: [] }],
      reasons: [],
    };

    const result = applyCatalogChanges(nearLimitThemes, changes, seqIds());
    expect(result.themes).toHaveLength(MAX_THEMES);
    expect(result.themes[0]!.symbols).toHaveLength(MAX_THEME_SYMBOLS);
    expect(result.themes[0]!.symbols.at(-1)).toBe("900001");
    expect(result.summary.skipped).toEqual([
      { theme: "반도체", kind: "symbol_limit", symbols: ["900002", "900003"] },
      { theme: "넘치는테마", kind: "theme_limit" },
    ]);
  });

  test("https가 아닌 URL 출처는 무시하고 종목과 사유만 유지한다", () => {
    const mine: HeatmapTheme[] = [{ id: "m-1", name: "반도체", symbols: ["005930"] }];
    const changes: HeatmapCatalogChanges = {
      since: 1,
      version: 2,
      updatedAtMs: UPDATED_AT,
      addedThemes: [],
      removedThemes: [],
      changedThemes: [{ name: "반도체", added: ["000660", "042700", "403870"], removed: [] }],
      reasons: [
        {
          theme: "반도체",
          symbol: "000660",
          reason: "보도됨",
          source: { name: "위험", url: "javascript:alert(1)" },
        },
        {
          theme: "반도체",
          symbol: "403870",
          reason: "비암호화 링크",
          source: { name: "일반HTTP", url: "http://example.com/news" },
        },
      ],
    };

    const result = applyCatalogChanges(mine, changes, seqIds());
    expect(result.summary.entries[0]!.added).toEqual([
      { symbols: ["000660"], reason: "보도됨" },
      { symbols: ["042700"] },
      { symbols: ["403870"], reason: "비암호화 링크" },
    ]);
  });
});

describe("revertAutoUpdatePatch", () => {
  test("자동 업데이트가 바꾼 부분만 되돌리고 이후 사용자가 따로 고친 내용은 유지한다", () => {
    const mine: HeatmapTheme[] = [
      { id: "m-1", name: "반도체", symbols: ["005930", "000660", "042700"] },
      { id: "m-2", name: "사라질테마", symbols: ["028260"] },
      { id: "m-3", name: "지주", symbols: ["086520"] },
    ];
    const changes: HeatmapCatalogChanges = {
      since: 1,
      version: 2,
      updatedAtMs: UPDATED_AT,
      addedThemes: [{ id: "c-new", name: "새테마", symbols: ["111111"] }],
      removedThemes: [{ id: "c-del", name: "사라질테마", symbols: ["028260"] }],
      changedThemes: [{ name: "반도체", added: ["222222"], removed: ["000660"] }],
      reasons: [],
    };

    const applied = applyCatalogChanges(mine, changes, seqIds());
    const afterUserEdit: HeatmapTheme[] = [
      { ...applied.themes[0]!, symbols: [...applied.themes[0]!.symbols, "777777"] },
      ...applied.themes.slice(1),
      { id: "u-new", name: "사용자새테마", symbols: ["888888"] },
    ];

    const reverted = revertAutoUpdatePatch(afterUserEdit, applied.patch);
    expect(reverted).toEqual([
      { id: "m-1", name: "반도체", symbols: ["005930", "000660", "042700", "777777"] },
      { id: "m-2", name: "사라질테마", symbols: ["028260"] },
      { id: "m-3", name: "지주", symbols: ["086520"] },
      { id: "u-new", name: "사용자새테마", symbols: ["888888"] },
    ]);
    expect(collectSummarySymbolCodes(applied.summary)).toEqual(["222222", "000660", "028260", "111111"]);
  });
});

function makeValidStoredRecord(): AutoUpdateRecord {
  const mine: HeatmapTheme[] = [
    { id: "m-1", name: "반도체", symbols: ["005930", "000660"] },
    { id: "m-2", name: "사라질테마", symbols: ["028260"] },
  ];
  const changes: HeatmapCatalogChanges = {
    since: 1,
    version: 2,
    updatedAtMs: UPDATED_AT,
    addedThemes: [{ id: "c-bio", name: "유전체", symbols: ["111111"] }],
    removedThemes: [{ id: "c-del", name: "사라질테마", symbols: ["028260"] }],
    changedThemes: [
      { name: "반도체", added: ["222222"], removed: ["000660"] },
      { name: "없는테마", added: ["333333"], removed: [] },
    ],
    reasons: [
      {
        theme: "유전체",
        symbol: "111111",
        reason: "유전체주로 보도",
        source: { name: "핀포인트뉴스", url: "https://example.com/news/1" },
      },
    ],
  };
  const applied = applyCatalogChanges(mine, changes, seqIds());
  return {
    summary: applied.summary,
    patch: applied.patch,
    undone: false,
    redoSource: { kind: "changes", changes },
  };
}

describe("parseStoredAutoUpdateRecord", () => {
  test("유효한 레코드는 changes와 initial redoSource 모두 왕복 파싱된다", () => {
    const changesRecord = makeValidStoredRecord();
    expect(parseStoredAutoUpdateRecord(JSON.parse(JSON.stringify(changesRecord)))).toEqual(changesRecord);

    const initialRecord: AutoUpdateRecord = {
      ...changesRecord,
      redoSource: {
        kind: "initial",
        catalog: {
          version: 2,
          updatedAtMs: UPDATED_AT,
          themes: [{ id: "c-bio", name: "유전체", symbols: ["111111"] }],
        },
        reasons: [
          {
            theme: "유전체",
            symbol: "111111",
            reason: "유전체주로 보도",
            source: { name: "핀포인트뉴스", url: "https://example.com/news/1" },
          },
        ],
      },
    };
    expect(parseStoredAutoUpdateRecord(JSON.parse(JSON.stringify(initialRecord)))).toEqual(initialRecord);

    const withoutRedo: AutoUpdateRecord = {
      summary: changesRecord.summary,
      patch: changesRecord.patch,
      undone: true,
    };
    expect(parseStoredAutoUpdateRecord(JSON.parse(JSON.stringify(withoutRedo)))).toEqual(withoutRedo);
  });

  test("중첩된 summary, entries, added, skipped, patch, redoSource 필드가 손상되면 null을 반환한다", () => {
    const base = makeValidStoredRecord();
    const clone = (): Record<string, unknown> => JSON.parse(JSON.stringify(base)) as Record<string, unknown>;

    const badSummaryVersion = clone();
    (badSummaryVersion.summary as Record<string, unknown>).version = 1.5;
    expect(parseStoredAutoUpdateRecord(badSummaryVersion)).toBeNull();

    const badEntry = clone();
    (badEntry.summary as { entries: unknown[] }).entries = [{ theme: "유전체", fresh: "yes", added: [], removed: [] }];
    expect(parseStoredAutoUpdateRecord(badEntry)).toBeNull();

    const badAddedSymbols = clone();
    (badAddedSymbols.summary as { entries: { added: unknown[] }[] }).entries[0]!.added = [{ symbols: [123] }];
    expect(parseStoredAutoUpdateRecord(badAddedSymbols)).toBeNull();

    const badSkippedKind = clone();
    (badSkippedKind.summary as { skipped: unknown[] }).skipped = [{ theme: "없는테마", kind: "unknown_kind" }];
    expect(parseStoredAutoUpdateRecord(badSkippedKind)).toBeNull();

    const badSkippedSymbols = clone();
    (badSkippedSymbols.summary as { skipped: unknown[] }).skipped = [{ theme: "반도체", kind: "symbol_limit", symbols: [1] }];
    expect(parseStoredAutoUpdateRecord(badSkippedSymbols)).toBeNull();

    const badPatchPrevIndex = clone();
    (badPatchPrevIndex.patch as { removedThemes: { prevIndex: number }[] }).removedThemes[0]!.prevIndex = -1;
    expect(parseStoredAutoUpdateRecord(badPatchPrevIndex)).toBeNull();

    const badPatchRemovedSymbol = clone();
    (badPatchRemovedSymbol.patch as { removedSymbolsByTheme: { removed: unknown[] }[] }).removedSymbolsByTheme[0]!.removed = [
      { code: "000660", prevIndex: 0.5 },
    ];
    expect(parseStoredAutoUpdateRecord(badPatchRemovedSymbol)).toBeNull();

    const badPatchAddedThemeId = clone();
    (badPatchAddedThemeId.patch as { addedThemeIds: unknown[] }).addedThemeIds = [42];
    expect(parseStoredAutoUpdateRecord(badPatchAddedThemeId)).toBeNull();

    const badRedoChanges = clone();
    (badRedoChanges.redoSource as { changes: Record<string, unknown> }).changes.since = -2;
    expect(parseStoredAutoUpdateRecord(badRedoChanges)).toBeNull();

    const badRedoInitial = clone();
    badRedoInitial.redoSource = {
      kind: "initial",
      catalog: { version: 2, updatedAtMs: UPDATED_AT, themes: [{ id: "c-1", name: "반도체", symbols: [999] }] },
      reasons: [],
    };
    expect(parseStoredAutoUpdateRecord(badRedoInitial)).toBeNull();
  });

  test("summary 또는 redoSource의 출처 URL이 https가 아니면 거부한다", () => {
    expect(isSafeHttpsUrl("https://example.com/a")).toBe(true);
    expect(isSafeHttpsUrl("http://example.com/a")).toBe(false);
    expect(isSafeHttpsUrl("javascript:alert(1)")).toBe(false);

    const base = makeValidStoredRecord();
    for (const badUrl of ["http://example.com/news/1", "javascript:alert(1)", "data:text/html,hi"]) {
      const badSummarySource = JSON.parse(JSON.stringify(base)) as {
        summary: { entries: { added: { source?: { name: string; url: string } }[] }[] };
      };
      const entryWithSource = badSummarySource.summary.entries.find((e) => e.added.some((g) => g.source !== undefined))!;
      entryWithSource.added.find((g) => g.source !== undefined)!.source!.url = badUrl;
      expect(parseStoredAutoUpdateRecord(badSummarySource)).toBeNull();

      const badRedoChangesSource = JSON.parse(JSON.stringify(base)) as {
        redoSource: { kind: "changes"; changes: { reasons: { source?: { name: string; url: string } }[] } };
      };
      badRedoChangesSource.redoSource.changes.reasons[0]!.source!.url = badUrl;
      expect(parseStoredAutoUpdateRecord(badRedoChangesSource)).toBeNull();

      const badRedoInitialSource = {
        summary: base.summary,
        patch: base.patch,
        undone: false,
        redoSource: {
          kind: "initial",
          catalog: { version: 2, updatedAtMs: UPDATED_AT, themes: [] },
          reasons: [{ theme: "유전체", symbol: "111111", reason: "사유", source: { name: "출처", url: badUrl } }],
        },
      };
      expect(parseStoredAutoUpdateRecord(badRedoInitialSource)).toBeNull();
    }
  });
});
