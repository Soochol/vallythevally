import { describe, expect, it, vi } from "vitest";
import type { PatternBar } from "../../api/generated/PatternBar";
import type { SimilarPattern } from "../../api/generated/SimilarPattern";
import { ApiRequestError } from "../../api/http";
import * as api from "../../api/similarPatterns";
import { windowId } from "../../layout/kinds";
import { useAccountStore } from "../../stores/account";
import { runLatestToastUndo, useSelectionStore, visibleToasts } from "../../stores/selection";
import { useSimilarStore, type SearchSession } from "../../stores/similar";
import { DEFAULT_SIMILAR_FILTERS } from "../../stores/similarExplain";
import {
  buildSimilarPatternInput,
  LOCAL_LIBRARY_KEY,
  nextPatternRevision,
  normalizeTags,
  similarPatternToSummary,
  sortLibraryEntries,
  suggestTagsForSession,
  trimClamped,
  useSimilarLibraryStore,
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

  it("slices by Unicode code points without splitting emoji surrogate pairs and strips NUL bytes", () => {
    const emoji41 = "😀".repeat(41);
    const clamped = trimClamped(emoji41, 40);
    expect(Array.from(clamped)).toHaveLength(40);
    expect(clamped).toBe("😀".repeat(40));
    expect(trimClamped("삼성\u0000전자", 40)).toBe("삼성전자");
  });

  it("retries delete-undo restore with bumped revision on 409 stale_revision and prevents stale refresh from overwriting mutations", async () => {
    vi.restoreAllMocks();
    useAccountStore.setState({ status: { state: "signed_in", user: { id: "u1", email: "a@b.c", name: "u" } } as never });
    const session = makeSession();
    const doc1: SimilarPattern = {
      ...buildSimilarPatternInput(session, { id: "pat-undo", name: "복구 테스트", memo: "", tags: [], revision: 10 }),
      updatedAt: 1000,
    };
    const entry1: LibraryPatternEntry = {
      id: doc1.id,
      source: "account",
      summary: similarPatternToSummary(doc1),
      full: doc1,
    };
    useSimilarLibraryStore.setState({ accountItems: [entry1], localItems: [], loaded: true, loading: false, error: null });

    let capturedUndo: (() => void) | null = null;
    vi.spyOn(useSelectionStore.getState(), "showToast").mockImplementation((_msg, opts) => {
      if (opts && "undo" in opts && opts.undo) {
        capturedUndo = () => opts.undo!.run();
      }
    });
    vi.spyOn(api, "deleteSimilarPattern").mockResolvedValueOnce(undefined);
    const saveSpy = vi.spyOn(api, "saveSimilarPattern");
    saveSpy.mockRejectedValueOnce(new ApiRequestError("stale_revision", "revision 9999999999999"));
    saveSpy.mockImplementationOnce(async (input) => ({ ...input, updatedAt: 2000 }));

    const deleted = await useSimilarLibraryStore.getState().deleteWithUndo("pat-undo", "account");
    expect(deleted).toBe(true);
    expect(useSimilarLibraryStore.getState().accountItems).toHaveLength(0);
    expect(capturedUndo).not.toBeNull();
    capturedUndo!();
    await vi.waitFor(() => {
      expect(useSimilarLibraryStore.getState().accountItems.map((e) => e.id)).toEqual(["pat-undo"]);
    });
    expect(saveSpy).toHaveBeenCalledTimes(2);
    expect(saveSpy.mock.calls[1]?.[0].revision).toBe(10000000000000);

    let resolveFetch!: (rows: ReturnType<typeof similarPatternToSummary>[]) => void;
    vi.spyOn(api, "fetchSimilarPatterns").mockImplementationOnce(
      () => new Promise((r) => { resolveFetch = r; }),
    );
    const refreshPromise = useSimilarLibraryStore.getState().refresh();
    saveSpy.mockImplementationOnce(async (input) => ({ ...input, updatedAt: 3000 }));
    const saved = await useSimilarLibraryStore.getState().saveFromSession(session, {
      mode: "new",
      target: "account",
      name: "새 패턴",
      memo: "",
      tags: [],
    });
    resolveFetch([similarPatternToSummary(doc1)]);
    await refreshPromise;
    expect(useSimilarLibraryStore.getState().accountItems.map((e) => e.id)).toContain(saved.id);
  });

  it("keeps localItems truthful and shows warning toast if localStorage write fails during migration", async () => {
    vi.restoreAllMocks();
    useAccountStore.setState({ status: { state: "signed_in", user: { id: "u1", email: "a@b.c", name: "u" } } as never });
    const baseSession = makeSession();
    const validSession: SearchSession = {
      ...baseSession,
      reference: {
        ...baseSession.reference,
        barCount: 3,
        features: [
          baseSession.reference.features[0]!,
          baseSession.reference.features[0]!,
          baseSession.reference.features[0]!,
        ],
        bars: [bar, bar, bar],
      },
    };
    const localDoc: SimilarPattern = {
      ...buildSimilarPatternInput(validSession, { id: "loc-1", name: "로컬 패턴", memo: "", tags: [], revision: 1 }),
      updatedAt: 1000,
    };
    const key = LOCAL_LIBRARY_KEY;
    const storageMap = new Map<string, string>([[key, JSON.stringify([localDoc])]]);
    const fakeStorage: Storage = {
      get length() { return storageMap.size; },
      clear: () => storageMap.clear(),
      getItem: (k) => storageMap.get(k) ?? null,
      key: (i) => [...storageMap.keys()][i] ?? null,
      removeItem: (k) => { storageMap.delete(k); },
      setItem: (k) => {
        if (k === key) throw new Error("quota exceeded");
      },
    };
    const origWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      value: { localStorage: fakeStorage },
      configurable: true,
    });
    try {
      useSimilarLibraryStore.setState({
        accountItems: [],
        localItems: [{ id: localDoc.id, source: "local", summary: similarPatternToSummary(localDoc), full: localDoc }],
        loaded: true,
        loading: false,
        error: null,
      });
      vi.spyOn(api, "saveSimilarPattern").mockImplementationOnce(async (input) => ({ ...input, updatedAt: 2000 }));
      vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValueOnce([]);
      const toastSpy = vi.spyOn(useSelectionStore.getState(), "showToast").mockImplementation(() => {});
      const result = await useSimilarLibraryStore.getState().migrateLocalToAccount();
      expect(result).toEqual({ migrated: 1, failed: 0 });
      expect(useSimilarLibraryStore.getState().localItems.map((e) => e.id)).toEqual(["loc-1"]);
      expect(toastSpy).toHaveBeenCalledWith(expect.stringContaining("임시 목록"), expect.objectContaining({ tone: "warning" }));
    } finally {
      Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true });
    }
  });

  it("retries refresh and loadFull after 429 retryAt and surfaces error after 3 consecutive 429s", async () => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const limited = () => new ApiRequestError("rate_limited", "요청이 너무 잦습니다", { reason: "rate_limited", retryAt: Math.ceil(Date.now() / 1000) + 1 });
    useAccountStore.setState({ status: { state: "signed_in", user: { id: "u1", email: "a@b.c", name: "u" } } as never });
    const session = makeSession();
    const doc: SimilarPattern = {
      ...buildSimilarPatternInput(session, { id: "pat-429", name: "한도 테스트", memo: "", tags: [], revision: 1 }),
      updatedAt: 1000,
    };
    const sum = similarPatternToSummary(doc);
    try {
      let listCalls = 0;
      vi.spyOn(api, "fetchSimilarPatterns").mockImplementation(async () => {
        listCalls += 1;
        if (listCalls === 1) throw limited();
        return [sum];
      });
      const p1 = useSimilarLibraryStore.getState().refresh();
      await Promise.resolve();
      expect(useSimilarLibraryStore.getState().error).toBeNull();
      expect(useSimilarLibraryStore.getState().loading).toBe(true);
      await vi.advanceTimersByTimeAsync(3_500);
      await p1;
      expect(listCalls).toBe(2);
      expect(useSimilarLibraryStore.getState().error).toBeNull();
      expect(useSimilarLibraryStore.getState().accountItems.map((e) => e.id)).toEqual(["pat-429"]);

      let fullCalls = 0;
      vi.spyOn(api, "fetchSimilarPattern").mockImplementation(async () => {
        fullCalls += 1;
        if (fullCalls === 1) throw limited();
        return doc;
      });
      const p2 = useSimilarLibraryStore.getState().loadFull("pat-429", "account");
      await vi.advanceTimersByTimeAsync(3_500);
      expect((await p2)?.id).toBe("pat-429");
      expect(fullCalls).toBe(2);

      let failCalls = 0;
      vi.spyOn(api, "fetchSimilarPatterns").mockImplementation(async () => {
        failCalls += 1;
        throw limited();
      });
      const p3 = useSimilarLibraryStore.getState().refresh();
      for (let i = 0; i < 3; i += 1) await vi.advanceTimersByTimeAsync(3_500);
      await p3;
      expect(failCalls).toBe(3);
      expect(useSimilarLibraryStore.getState().error).toBe("요청이 너무 잦습니다");
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  const seedSignedInAccountPattern = (id: string, name: string) => {
    vi.restoreAllMocks();
    useSelectionStore.getState().clearToasts();
    useAccountStore.setState({ status: { state: "signed_in", user: { id: "u1", email: "a@b.c", name: "u" } } as never });
    const session = makeSession();
    const doc: SimilarPattern = {
      ...buildSimilarPatternInput(session, { id, name, memo: "", tags: [], revision: 10 }),
      updatedAt: 1000,
    };
    const entry: LibraryPatternEntry = {
      id: doc.id,
      source: "account",
      summary: similarPatternToSummary(doc),
      full: doc,
    };
    useSimilarLibraryStore.setState({ accountItems: [entry], localItems: [], deletingKeys: [], loaded: true, loading: false, error: null });
    return { session, doc };
  };

  it("restores an account pattern via runLatestToastUndo while DELETE is still in flight without detaching the open session", async () => {
    const { session, doc } = seedSignedInAccountPattern("pat-inflight-undo", "진행중 복구");
    const winId = windowId("similar-1");
    useSimilarStore.setState({
      windows: {
        [winId]: {
          session: { ...session, libId: doc.id, libName: doc.name },
          history: [],
          nav: { kind: "ref" },
          status: "idle",
          error: null,
          retryAt: null,
        },
      },
    });

    let resolveDelete!: () => void;
    vi.spyOn(api, "deleteSimilarPattern").mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveDelete = resolve; }),
    );
    const saveSpy = vi.spyOn(api, "saveSimilarPattern").mockImplementationOnce(
      async (input) => ({ ...input, updatedAt: 2000 }),
    );

    try {
      const deletePromise = useSimilarLibraryStore.getState().deleteWithUndo(doc.id, "account");
      expect(useSimilarLibraryStore.getState().accountItems).toHaveLength(0);

      expect(runLatestToastUndo()).toBe(true);
      expect(saveSpy).not.toHaveBeenCalled();

      resolveDelete();
      expect(await deletePromise).toBe(true);
      await vi.waitFor(() => {
        expect(useSimilarLibraryStore.getState().accountItems.map((e) => e.id)).toEqual([doc.id]);
      });
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(useSimilarStore.getState().windows[winId]?.session?.libId).toBe(doc.id);
    } finally {
      useSelectionStore.getState().clearToasts();
      useSimilarStore.setState({ windows: {} });
      vi.restoreAllMocks();
    }
  });

  it("detaches the open session when in-flight undo fails during restore PUT", async () => {
    const { session, doc } = seedSignedInAccountPattern("pat-inflight-put-fail", "복원 실패");
    const winId = windowId("similar-1");
    useSimilarStore.setState({
      windows: {
        [winId]: {
          session: { ...session, libId: doc.id, libName: doc.name },
          history: [],
          nav: { kind: "ref" },
          status: "idle",
          error: null,
          retryAt: null,
        },
      },
    });

    let resolveDelete!: () => void;
    vi.spyOn(api, "deleteSimilarPattern").mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveDelete = resolve; }),
    );
    vi.spyOn(api, "saveSimilarPattern").mockRejectedValueOnce(new Error("복원 실패"));

    try {
      const deletePromise = useSimilarLibraryStore.getState().deleteWithUndo(doc.id, "account");
      expect(runLatestToastUndo()).toBe(true);

      resolveDelete();
      expect(await deletePromise).toBe(true);
      await vi.waitFor(() => {
        expect(useSimilarStore.getState().windows[winId]?.session?.libId).toBeNull();
      });
      expect(useSimilarLibraryStore.getState().accountItems).toHaveLength(0);
      expect(visibleToasts(useSelectionStore.getState()).some((t) => t.tone === "error" && t.text === "패턴을 되돌리지 못했습니다")).toBe(true);
    } finally {
      useSelectionStore.getState().clearToasts();
      useSimilarStore.setState({ windows: {} });
      vi.restoreAllMocks();
    }
  });

  it("rolls back without saving or showing an error toast when an in-flight DELETE rejects after undo", async () => {
    const { doc } = seedSignedInAccountPattern("pat-inflight-fail", "실패중 복구");

    let rejectDelete!: (err: Error) => void;
    vi.spyOn(api, "deleteSimilarPattern").mockImplementationOnce(
      () => new Promise<void>((_resolve, reject) => { rejectDelete = reject; }),
    );
    const saveSpy = vi.spyOn(api, "saveSimilarPattern").mockImplementation(
      async (input) => ({ ...input, updatedAt: 2000 }),
    );

    try {
      const deletePromise = useSimilarLibraryStore.getState().deleteWithUndo(doc.id, "account");
      expect(useSimilarLibraryStore.getState().accountItems).toHaveLength(0);
      expect(runLatestToastUndo()).toBe(true);

      rejectDelete(new Error("삭제 실패"));
      expect(await deletePromise).toBe(false);
      await Promise.resolve();

      expect(useSimilarLibraryStore.getState().accountItems.map((e) => e.id)).toEqual([doc.id]);
      expect(saveSpy).not.toHaveBeenCalled();
      expect(visibleToasts(useSelectionStore.getState()).filter((t) => t.tone === "error")).toHaveLength(0);
    } finally {
      useSelectionStore.getState().clearToasts();
      vi.restoreAllMocks();
    }
  });

  it("rolls back, clears the undo toast, and shows an error toast when DELETE rejects before undo", async () => {
    const { doc } = seedSignedInAccountPattern("pat-fail-no-undo", "실패 취소");

    let rejectDelete!: (err: Error) => void;
    vi.spyOn(api, "deleteSimilarPattern").mockImplementationOnce(
      () => new Promise<void>((_resolve, reject) => { rejectDelete = reject; }),
    );

    try {
      const deletePromise = useSimilarLibraryStore.getState().deleteWithUndo(doc.id, "account");
      expect(useSimilarLibraryStore.getState().accountItems).toHaveLength(0);
      expect(visibleToasts(useSelectionStore.getState()).some((t) => t.undo?.available() === true)).toBe(true);

      rejectDelete(new Error("삭제 실패"));
      expect(await deletePromise).toBe(false);

      expect(useSimilarLibraryStore.getState().accountItems.map((e) => e.id)).toEqual([doc.id]);
      const toasts = visibleToasts(useSelectionStore.getState());
      expect(toasts).toHaveLength(1);
      expect(toasts[0]?.tone).toBe("error");
      expect(toasts[0]?.text).toBe("삭제 실패");
      expect(runLatestToastUndo()).toBe(false);
    } finally {
      useSelectionStore.getState().clearToasts();
      vi.restoreAllMocks();
    }
  });
});
