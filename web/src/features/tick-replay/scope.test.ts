import { describe, expect, test } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { type WindowId, windowId } from "../../layout/kinds";
import { barInterval } from "../../chart/crosshairSync";
import { DEFAULT_PLAYBACK_PREFS, type GroupReplay, type ReplayMap, type ReplayScopeKey } from "../../stores/replay";
import type { ShownVenue } from "../../lib/venue";
import type { EditableLayout } from "../../stores/layout";
import type { ReplayChartCandidate } from "../surface/workspaceSurface";
import {
  planPhoneReplayLifetime,
  planReplayLifetime,
  preservesTickReplay,
  replayBlockedGroupSymbol,
  replayBlockedReason,
  resolveChartScopeKey,
  resolveOrderLockKey,
  resolveReplayKey,
  scopeKeyOfChart,
} from "./scope";

const SAMSUNG: SymbolCode = "005930";
const cellKey = (id: string): ReplayScopeKey => `cell:${windowId(id)}`;
const combined = "combined" as ShownVenue;
const krx = "krx" as ShownVenue;
const nxt = "nxt" as ShownVenue;
const HYNIX: SymbolCode = "000660";
const KOSPI: SymbolCode = "IDX:KOSPI";

const CELL_A = windowId("cell-a");
const CELL_A5 = windowId("cell-a5");
const CELL_B = windowId("cell-b");
const CELL_FREE_1 = windowId("cell-free-1");
const CELL_FREE_2 = windowId("cell-free-2");
const BOOK_A = windowId("book-a");
const BOOK_B = windowId("book-b");
const BOOK_FREE_1 = windowId("book-free-1");
const BOOK_FREE_2 = windowId("book-free-2");
const BOOK_FREE_OTHER = windowId("book-free-other");

function makeLayout(): EditableLayout {
  const chart = (id: WindowId, link: "a" | "b" | null, period: "1m" | "5m" | "D" = "1m") =>
    ({ id, link, kind: "chart", symbol: SAMSUNG, period, chartSettings: SAVED_CHART_BASE_SETTINGS }) as const;
  return {
    id: "layout-1",
    name: "기본",
    sync: { crosshair: true, scroll: true, crosshairScope: "all" },
    windows: [
      chart(CELL_A, "a"),
      chart(CELL_A5, "a", "5m"),
      chart(CELL_B, "b"),
      chart(CELL_FREE_1, null),
      chart(CELL_FREE_2, null),
      { id: BOOK_A, link: "a", kind: "book" },
      { id: BOOK_B, link: "b", kind: "book" },
      { id: BOOK_FREE_1, link: null, kind: "book" },
      { id: BOOK_FREE_2, link: null, kind: "book" },
      { id: BOOK_FREE_OTHER, link: null, kind: "book" },
    ],
    placement: { v: 1, dock: null, canvas: null },
  };
}

function replay(key: ReplayScopeKey, barCellId: WindowId, symbol: SymbolCode, touched: number, tick = false): GroupReplay {
  const base = { key, barCellId, symbol, prefs: DEFAULT_PLAYBACK_PREFS, touched };
  if (!tick) return { ...base, phase: { kind: "explore", pointed: { symbol, bar: barInterval(1_700_000_000, "1m"), close: null } } };
  return {
    ...base,
    phase: {
      kind: "tick",
      runId: touched,
      target: { date: "20261125", start: { kind: "dayStart" }, autoPlay: false },
      load: { kind: "loading" },
      session: null,
      engine: null,
      isArchive: false,
      control: { playing: false, buffering: false, mode: { kind: "time", speed: 1, skipIdleMs: null }, activeSecond: 0, loadedSpanCount: 0 },
    },
  };
}

const mapOf = (...replays: GroupReplay[]): ReplayMap => new Map(replays.map((r) => [r.key, r]));

describe("scopeKeyOfChart", () => {
  test("색이 있으면 link 키, 없으면 cell 키, 휴대폰이면 phone 키다", () => {
    const layout = makeLayout();
    expect(scopeKeyOfChart(layout, CELL_A)).toBe("link:a");
    expect(scopeKeyOfChart(layout, CELL_A5)).toBe("link:a");
    expect(scopeKeyOfChart(layout, CELL_FREE_1)).toBe(cellKey("cell-free-1"));
    expect(scopeKeyOfChart(layout, CELL_A, true)).toBe("phone");
  });
});

describe("resolveReplayKey", () => {
  const layout = makeLayout();

  test("색 있는 창은 자기 색의 키만 따른다", () => {
    const replays = mapOf(replay("link:a", CELL_A, SAMSUNG, 1), replay("link:b", CELL_B, SAMSUNG, 2));
    expect(resolveReplayKey(layout, replays, BOOK_A, SAMSUNG)).toBe("link:a");
    expect(resolveReplayKey(layout, replays, CELL_A5, SAMSUNG)).toBe("link:a");
    expect(resolveReplayKey(layout, replays, BOOK_B, SAMSUNG)).toBe("link:b");
    expect(resolveReplayKey(layout, replays, BOOK_A, HYNIX)).toBeNull();
    expect(resolveReplayKey(layout, replays, undefined, SAMSUNG)).toBeNull();
  });

  test("색 있는 창은 연동 끈 차트의 복기를 따르지 않는다", () => {
    const replays = mapOf(replay(cellKey("cell-free-1"), CELL_FREE_1, SAMSUNG, 1));
    expect(resolveReplayKey(layout, replays, BOOK_A, SAMSUNG)).toBeNull();
    expect(resolveReplayKey(layout, replays, CELL_A, SAMSUNG)).toBeNull();
  });

  test("연동 끈 창은 색 있는 그룹의 복기를 따르지 않는다", () => {
    const replays = mapOf(replay("link:a", CELL_A, SAMSUNG, 1));
    expect(resolveReplayKey(layout, replays, BOOK_FREE_1, SAMSUNG)).toBeNull();
    expect(resolveReplayKey(layout, replays, CELL_FREE_1, SAMSUNG)).toBeNull();
  });

  test("연동 끈 창은 같은 종목의 연동 끈 차트 복기를 따르고 마지막에 만진 것이 이긴다", () => {
    const first = replay(cellKey("cell-free-1"), CELL_FREE_1, SAMSUNG, 1);
    const second = replay(cellKey("cell-free-2"), CELL_FREE_2, SAMSUNG, 2);
    expect(resolveReplayKey(layout, mapOf(first, second), BOOK_FREE_1, SAMSUNG)).toBe(cellKey("cell-free-2"));
    expect(resolveReplayKey(layout, mapOf({ ...first, touched: 3 }, second), BOOK_FREE_1, SAMSUNG)).toBe(cellKey("cell-free-1"));
    expect(resolveReplayKey(layout, mapOf(first, second), BOOK_FREE_1, HYNIX)).toBeNull();
  });

  test("연동 끈 차트는 자기 cell 키를 먼저 따른다", () => {
    const own = replay(cellKey("cell-free-1"), CELL_FREE_1, SAMSUNG, 1);
    const newer = replay(cellKey("cell-free-2"), CELL_FREE_2, SAMSUNG, 9);
    expect(resolveReplayKey(layout, mapOf(own, newer), CELL_FREE_1, SAMSUNG)).toBe(cellKey("cell-free-1"));
    expect(resolveReplayKey(layout, mapOf(own, newer), CELL_FREE_2, SAMSUNG)).toBe(cellKey("cell-free-2"));
    expect(resolveReplayKey(layout, mapOf(newer), CELL_FREE_1, SAMSUNG)).toBe(cellKey("cell-free-2"));
  });

  test("레이아웃에 없는 창은 아무 복기도 따르지 않고 휴대폰은 phone 키만 따른다", () => {
    const replays = mapOf(replay("link:a", CELL_A, SAMSUNG, 1), replay("phone", CELL_A, SAMSUNG, 2));
    expect(resolveReplayKey(layout, replays, windowId("ghost"), SAMSUNG)).toBeNull();
    expect(resolveReplayKey(layout, replays, windowId("ghost"), SAMSUNG, true)).toBe("phone");
    expect(resolveReplayKey(layout, replays, windowId("ghost"), HYNIX, true)).toBeNull();
  });
});

describe("resolveOrderLockKey", () => {
  const layout = makeLayout();

  test("색 있는 창은 그 색 키가 켜져 있고 같은 종목이거나 종목이 미정일 때만 잠근다", () => {
    const replays = mapOf(replay("link:a", CELL_A, SAMSUNG, 1));
    expect(resolveOrderLockKey(layout, replays, BOOK_A, SAMSUNG)).toBe("link:a");
    expect(resolveOrderLockKey(layout, replays, BOOK_A, HYNIX)).toBeNull();
    expect(resolveOrderLockKey(layout, replays, BOOK_A, undefined)).toBe("link:a");
    expect(resolveOrderLockKey(layout, replays, BOOK_B, SAMSUNG)).toBeNull();
  });

  test("연동 끈 창은 resolveReplayKey와 같다", () => {
    const replays = mapOf(replay(cellKey("cell-free-1"), CELL_FREE_1, SAMSUNG, 1), replay("link:a", CELL_A, SAMSUNG, 2));
    expect(resolveOrderLockKey(layout, replays, BOOK_FREE_1, SAMSUNG)).toBe(cellKey("cell-free-1"));
    expect(resolveOrderLockKey(layout, replays, BOOK_FREE_1, HYNIX)).toBeNull();
    expect(resolveOrderLockKey(layout, replays, BOOK_FREE_1, undefined)).toBeNull();
  });

  test("색 있는 창은 연동 끈 차트의 복기로 잠기지 않는다", () => {
    const replays = mapOf(replay(cellKey("cell-free-1"), CELL_FREE_1, SAMSUNG, 1));
    expect(resolveOrderLockKey(layout, replays, BOOK_A, SAMSUNG)).toBeNull();
  });

  test("휴대폰은 phone 키가 있으면 잠근다", () => {
    expect(resolveOrderLockKey(layout, mapOf(replay("phone", CELL_A, SAMSUNG, 1)), CELL_A, HYNIX, true)).toBe("phone");
    expect(resolveOrderLockKey(layout, mapOf(), CELL_A, SAMSUNG, true)).toBeNull();
  });
});

describe("planReplayLifetime", () => {
  const candidate = (
    id: WindowId,
    link: "a" | "b" | null,
    period: ReplayChartCandidate["period"],
    symbol: SymbolCode = SAMSUNG,
    locked = false,
  ): ReplayChartCandidate => ({
    id,
    link,
    period,
    symbol,
    locked,
  });

  test("막대 차트가 그대로 분봉 종목 차트면 유지한다", () => {
    const charts = [candidate(CELL_A, "a", "1m"), candidate(CELL_A5, "a", "5m")];
    expect(planReplayLifetime(replay("link:a", CELL_A, SAMSUNG, 1), charts, { a: SAMSUNG })).toEqual({ kind: "keep" });
  });

  test("막대 차트가 닫히거나 분봉이 아니게 되면 같은 그룹 같은 종목의 다른 분봉 차트로 옮긴다", () => {
    const current = replay("link:a", CELL_A, SAMSUNG, 1);
    expect(planReplayLifetime(current, [candidate(CELL_A5, "a", "5m")], { a: SAMSUNG })).toEqual({ kind: "moveBar", cellId: CELL_A5 });
    expect(planReplayLifetime(current, [candidate(CELL_A, "a", "D"), candidate(CELL_A5, "a", "5m")], { a: SAMSUNG })).toEqual({
      kind: "moveBar",
      cellId: CELL_A5,
    });
  });

  test("옮길 차트가 없으면 닫는다", () => {
    const current = replay("link:a", CELL_A, SAMSUNG, 1);
    expect(planReplayLifetime(current, [], { a: SAMSUNG })).toEqual({ kind: "close" });
    expect(planReplayLifetime(current, [candidate(CELL_A, "a", "D")], { a: SAMSUNG })).toEqual({ kind: "close" });
    expect(planReplayLifetime(current, [candidate(CELL_B, "b", "1m")], { a: SAMSUNG })).toEqual({ kind: "close" });
    expect(planReplayLifetime(current, [candidate(CELL_A, "a", "1m", KOSPI)], { a: KOSPI })).toEqual({ kind: "close" });
  });

  test("막대 차트의 색이 바뀌면 같은 색 다른 차트로 옮기거나 닫는다", () => {
    const freeReplay = replay(cellKey("cell-free-1"), CELL_FREE_1, SAMSUNG, 1);
    expect(planReplayLifetime(freeReplay, [candidate(CELL_FREE_1, "b", "1m")], {})).toEqual({ kind: "close" });
    expect(planReplayLifetime(freeReplay, [candidate(CELL_FREE_1, null, "1m")], {})).toEqual({ kind: "keep" });
  });

  test("그룹 종목이 바뀌면 틱은 닫고 탐색은 켠 채 종목만 바꾼다", () => {
    const charts = [candidate(CELL_A, "a", "1m", HYNIX)];
    expect(planReplayLifetime(replay("link:a", CELL_A, SAMSUNG, 1), charts, { a: HYNIX })).toEqual({ kind: "changeSymbol", symbol: HYNIX });
    expect(planReplayLifetime(replay("link:a", CELL_A, SAMSUNG, 1, true), charts, { a: HYNIX })).toEqual({ kind: "close" });
    expect(planReplayLifetime(replay("link:a", CELL_A, SAMSUNG, 1), [candidate(CELL_A, "a", "1m")], { a: HYNIX })).toEqual({ kind: "changeSymbol", symbol: HYNIX });
    expect(planReplayLifetime(replay("link:a", CELL_A, SAMSUNG, 1, true), [candidate(CELL_A, "a", "1m")], { a: HYNIX })).toEqual({ kind: "close" });
  });

  test("고정된 막대 차트가 그룹 종목과 다르면 같은 그룹의 다른 적격 분봉 차트로 옮기거나 닫는다", () => {
    const explore = replay("link:a", CELL_A, SAMSUNG, 1);
    const tick = replay("link:a", CELL_A, SAMSUNG, 1, true);
    const withEligible = [candidate(CELL_A, "a", "1m", HYNIX, true), candidate(CELL_A5, "a", "5m", SAMSUNG)];
    expect(planReplayLifetime(explore, withEligible, { a: SAMSUNG })).toEqual({ kind: "moveBar", cellId: CELL_A5 });
    expect(planReplayLifetime(tick, withEligible, { a: SAMSUNG })).toEqual({ kind: "moveBar", cellId: CELL_A5 });
    expect(planReplayLifetime(explore, [candidate(CELL_A, "a", "1m", HYNIX, true)], { a: SAMSUNG })).toEqual({ kind: "close" });
    expect(planReplayLifetime(explore, [candidate(CELL_A, "a", "1m", SAMSUNG, true)], { a: HYNIX })).toEqual({ kind: "close" });
    expect(
      planReplayLifetime(explore, [candidate(CELL_A, "a", "1m", SAMSUNG, true), candidate(CELL_A5, "a", "5m", SAMSUNG, true)], { a: HYNIX }),
    ).toEqual({ kind: "close" });
    expect(planReplayLifetime(explore, [candidate(CELL_A, "a", "1m", SAMSUNG, true)], { a: SAMSUNG })).toEqual({ kind: "keep" });
  });
});

describe("replayBlockedGroupSymbol", () => {
  const layout = makeLayout();

  test("연동 차트가 다른 종목으로 고정돼 있으면 그룹 종목 코드를 돌려준다", () => {
    expect(replayBlockedGroupSymbol(layout, CELL_A, { a: HYNIX }, [CELL_A])).toBe(HYNIX);
    expect(replayBlockedGroupSymbol(layout, CELL_A, { a: SAMSUNG }, [CELL_A])).toBeNull();
    expect(replayBlockedGroupSymbol(layout, CELL_A, { a: HYNIX }, [])).toBeNull();
    expect(replayBlockedGroupSymbol(layout, CELL_FREE_1, { a: HYNIX }, [CELL_FREE_1])).toBeNull();
    expect(replayBlockedGroupSymbol(layout, BOOK_A, { a: HYNIX }, [BOOK_A])).toBeNull();
    expect(replayBlockedGroupSymbol(layout, windowId("ghost"), { a: HYNIX }, [CELL_A])).toBeNull();
    expect(replayBlockedReason("SK하이닉스")).toBe("연동 종목(SK하이닉스)과 달라 복기할 수 없습니다. 종목 고정을 풀거나 연동을 끄세요.");
  });

  test("resolveChartScopeKey는 고정 불일치 데스크톱 차트에서 null을 돌려주고 그 밖에는 차트 스코프 키를 돌려준다", () => {
    expect(resolveChartScopeKey(layout, CELL_A, { a: HYNIX }, [CELL_A])).toBeNull();
    expect(resolveChartScopeKey(layout, CELL_A, { a: SAMSUNG }, [CELL_A])).toBe("link:a");
    expect(resolveChartScopeKey(layout, CELL_A, { a: HYNIX }, [])).toBe("link:a");
    expect(resolveChartScopeKey(layout, CELL_FREE_1, { a: HYNIX }, [CELL_FREE_1])).toBe(cellKey("cell-free-1"));
    expect(resolveChartScopeKey(layout, CELL_A, { a: HYNIX }, [CELL_A], true)).toBe("phone");
  });
});

describe("planPhoneReplayLifetime", () => {
  test("휴대폰 차트가 없어지면 닫고 종목이 바뀌면 탐색은 종목만 바꾼다", () => {
    const chart: ReplayChartCandidate = { id: CELL_A, link: null, period: "1m", symbol: SAMSUNG, locked: false };
    expect(planPhoneReplayLifetime(replay("phone", CELL_A, SAMSUNG, 1), chart)).toEqual({ kind: "keep" });
    expect(planPhoneReplayLifetime(replay("phone", CELL_A, SAMSUNG, 1), null)).toEqual({ kind: "close" });
    expect(planPhoneReplayLifetime(replay("phone", CELL_A, SAMSUNG, 1), { ...chart, symbol: HYNIX })).toEqual({ kind: "changeSymbol", symbol: HYNIX });
    expect(planPhoneReplayLifetime(replay("phone", CELL_A, SAMSUNG, 1, true), { ...chart, symbol: HYNIX })).toEqual({ kind: "close" });
  });
});

describe("preservesTickReplay", () => {
  test("같은 종목·거래소의 분봉 전환만 틱 복기를 보존한다", () => {
    const prev = { symbol: SAMSUNG, venue: combined };
    expect(preservesTickReplay(prev, { symbol: SAMSUNG, venue: combined, period: "3m" })).toBe(true);
    expect(preservesTickReplay(prev, { symbol: SAMSUNG, venue: krx, period: "1m" })).toBe(false);
    expect(preservesTickReplay(prev, { symbol: SAMSUNG, venue: nxt, period: "1m" })).toBe(false);
    expect(preservesTickReplay(prev, { symbol: HYNIX, venue: combined, period: "1m" })).toBe(false);
    expect(preservesTickReplay(prev, { symbol: SAMSUNG, venue: combined, period: "D" })).toBe(false);
    expect(preservesTickReplay(null, { symbol: SAMSUNG, venue: combined, period: "1m" })).toBe(false);
  });
});
