import { describe, expect, it } from "vitest";
import type { PatternBar } from "../../api/generated/PatternBar";
import type { SearchSession } from "../../stores/similar";
import { DEFAULT_SIMILAR_FILTERS } from "./explain";
import {
  buildSimilarPatternInput,
  nextPatternRevision,
  normalizeTags,
  similarPatternToSummary,
  sortLibraryEntries,
  suggestTagsForSession,
  trimClamped,
  type LibraryPatternEntry,
} from "./libraryStore";

const bar: PatternBar = {
  date: "2026-11-06",
  open: 59000,
  high: 60500,
  low: 58800,
  close: 60200,
  volume: 1500000,
  ma5: 59500,
  ma20: 58000,
  ma60: 55000,
  atr20: 1100,
  vma20: 1000000,
};

function makeSession(): SearchSession {
  return {
    id: "sess-1",
    reference: {
      code: "005930",
      name: "삼성전자",
      start: "2026-11-02",
      end: "2026-11-06",
      barCount: 5,
      frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "support20" },
      features: [
        { body: 0.6, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0.2, ma5Dist: 0.3, ma20Dist: 1.4, dir: "up" },
      ],
      bars: [bar],
      coreStartIndex: 0,
    },
    market: "kospi",
    filters: DEFAULT_SIMILAR_FILTERS,
    matches: [
      {
        code: "000660",
        name: "SK하이닉스",
        start: "2026-09-07",
        end: "2026-09-11",
        score: 88,
        components: { body: 90, tail: 85, gap: 84, maPosition: null, volume: null },
        dtwShift: 0,
        dirMismatches: 0,
        frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "support20" },
        bars: [bar],
        coreStartIndex: 0,
      },
    ],
    scanned: { total: 1000, passedFrame: 50, aboveMinScore: 1 },
    generation: 10,
    lastDay: "2026-11-06",
    elapsedMs: 5,
    cached: false,
    cursorKey: null,
    scrollTop: 0,
    bookmarks: ["000660@2026-09-11"],
    sort: "score",
    starredOnly: false,
    libId: null,
    libName: null,
    dirty: false,
    snapshotOf: null,
    newAfterDay: null,
    savedExtras: [],
    extraMeta: {},
  };
}

describe("similar libraryStore helpers", () => {
  it("normalizes tags with dedupe, trim, 16-char and 8-tag caps", () => {
    const tags = normalizeTags([
      " 정배열 ",
      "정배열",
      "",
      "아주긴태그이름은열여섯글자까지만유지됩니다",
      "t3",
      "t4",
      "t5",
      "t6",
      "t7",
      "t8",
      "t9",
    ]);
    expect(tags).toHaveLength(8);
    expect(tags[0]).toBe("정배열");
    expect(tags[1]?.length).toBe(16);
  });

  it("builds input with snapshot miniBars, bookmarks, and suggested tags", () => {
    const session = makeSession();
    const suggested = suggestTagsForSession(session);
    expect(suggested).toContain("정배열");
    expect(suggested).toContain("20선 지지");

    const input = buildSimilarPatternInput(session, {
      id: "pat-1",
      name: "삼성전자 5봉 테스트",
      memo: "메모",
      tags: suggested,
      revision: 0,
    });
    expect(input.bookmarks).toEqual([{ code: "000660", end: "2026-09-11", score: 88 }]);
    expect(input.snapshot).toHaveLength(1);
    expect(input.snapshot[0]?.miniBars).toHaveLength(1);

    const summary = similarPatternToSummary({ ...input, updatedAt: 1000 });
    expect(summary.bookmarkCount).toBe(1);
    expect(summary.snapshotCount).toBe(1);
  });

  it("sorts entries by lastOpened descending then updatedAt descending", () => {
    const session = makeSession();
    const makeEntry = (id: string, updatedAt: number): LibraryPatternEntry => {
      const doc = {
        ...buildSimilarPatternInput(session, { id, name: id, memo: "", tags: [], revision: 1 }),
        updatedAt,
      };
      return { id, source: "account", summary: similarPatternToSummary(doc), full: doc };
    };
    const sorted = sortLibraryEntries(
      [makeEntry("a", 100), makeEntry("b", 300), makeEntry("c", 200)],
      { a: 9999 },
    );
    expect(sorted.map((e) => e.id)).toEqual(["a", "b", "c"]);
  });

  it("trims trailing spaces after slicing, prioritizes bookmarked extras in snapshot, caps bookmarks at 30, and increments revisions", () => {
    expect(trimClamped(`${"가".repeat(39)} 나`, 40)).toBe("가".repeat(39));
    expect(normalizeTags([`${"가".repeat(15)} 나`])).toEqual(["가".repeat(15)]);

    const session = makeSession();
    const manyMatches = Array.from({ length: 30 }, (_, i) => ({
      ...session.matches[0]!,
      code: String(100000 + i),
      name: `종목${i}`,
      end: "2026-09-10",
    }));
    const bookmarkedExtra = {
      ...session.matches[0]!,
      code: "999999",
      name: "저장당시종목",
      end: "2026-08-01",
    };
    const manyBookmarks = [
      "999999@2026-08-01" as const,
      ...Array.from({ length: 34 }, (_, i) => `${100000 + i}@2026-09-10` as const),
    ];
    const input = buildSimilarPatternInput(
      { ...session, matches: manyMatches, savedExtras: [bookmarkedExtra], bookmarks: manyBookmarks },
      { id: "pat-cap", name: `${"가".repeat(39)} 나`, memo: "메모", tags: [`${"가".repeat(15)} 나`], revision: nextPatternRevision(100) },
    );
    expect(input.name.endsWith(" ")).toBe(false);
    expect(input.tags[0]?.endsWith(" ")).toBe(false);
    expect(input.bookmarks).toHaveLength(30);
    expect(input.snapshot).toHaveLength(30);
    expect(input.snapshot.some((s) => s.code === "999999")).toBe(true);
    expect(input.revision).toBeGreaterThan(100);
  });
});
