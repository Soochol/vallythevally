import { describe, expect, test } from "vitest";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import { DEFAULT_SORT } from "../../lib/screener";
import {
  applyResultSnapshot,
  createResultDiffState,
  earliestEnteredExpiryMs,
  expireResultDiff,
  formatEntryAnnouncement,
  isDefaultResultSort,
  orderTrackedRows,
  purgeExited,
} from "./resultDiff";

function row(symbol: string, name: string, patch: Partial<ScreenerRow> = {}): ScreenerRow {
  return {
    symbol,
    name,
    close: 50_000,
    changeRate: 1.0,
    matchedDate: "2026-11-12",
    latestBarDate: "2026-11-12",
    provisional: false,
    ...patch,
  };
}

describe("resultDiff 상태 전이와 정렬", () => {
  test("신규 진입 안내 문구는 한 종목이면 이름을, 여럿이면 종목 수를 적는다", () => {
    const rows = [row("005930", "삼성전자"), row("000660", "SK하이닉스"), row("035420", "NAVER")];
    expect(formatEntryAnnouncement([])).toBe("");
    expect(formatEntryAnnouncement(rows.slice(0, 1))).toBe("신규 진입 1종목 · 삼성전자");
    expect(formatEntryAnnouncement(rows)).toBe("신규 진입 3종목");
  });

  test("첫 실행 기준선은 모든 종목을 정상 상태로 두고 신규·이탈을 0건으로 기록한다", () => {
    const initial = createResultDiffState("screen-1");
    const baseline = applyResultSnapshot(
      initial,
      [row("005930", "삼성전자"), row("000660", "SK하이닉스")],
      { nowMs: 1_000, scopeKey: "screen-1" },
    );

    expect(baseline.initialized).toBe(true);
    expect(baseline.revision).toBe(0);
    expect(baseline.enteredCount).toBe(0);
    expect(baseline.exitedCount).toBe(0);
    expect(baseline.lastEnteredRows).toEqual([]);
    expect(baseline.entries.get("005930")?.status).toEqual({ kind: "active" });
    expect(baseline.entries.get("000660")?.status).toEqual({ kind: "active" });
  });

  test("신규 진입 종목은 기본 정렬에서 최신 진입순으로 맨 위에 배치하고 사용자가 열 정렬을 고르면 그 정렬을 따른다", () => {
    const base = applyResultSnapshot(
      createResultDiffState("s"),
      [
        row("005930", "삼성전자", { close: 70_000, changeRate: 5.0, matchedDate: "2026-11-12" }),
        row("000660", "SK하이닉스", { close: 180_000, changeRate: 3.0, matchedDate: "2026-11-12" }),
      ],
      { nowMs: 1_000, scopeKey: "s" },
    );

    const r1 = applyResultSnapshot(
      base,
      [
        row("005930", "삼성전자", { close: 70_000, changeRate: 5.0, matchedDate: "2026-11-12" }),
        row("000660", "SK하이닉스", { close: 180_000, changeRate: 3.0, matchedDate: "2026-11-12" }),
        row("035420", "NAVER", { close: 210_000, changeRate: 0.5, matchedDate: "2026-11-10" }),
      ],
      { nowMs: 10_000, scopeKey: "s" },
    );

    const r2 = applyResultSnapshot(
      r1,
      [
        row("005930", "삼성전자", { close: 70_000, changeRate: 5.0, matchedDate: "2026-11-12" }),
        row("000660", "SK하이닉스", { close: 180_000, changeRate: 3.0, matchedDate: "2026-11-12" }),
        row("035420", "NAVER", { close: 210_000, changeRate: 0.5, matchedDate: "2026-11-10" }),
        row("035720", "카카오", { close: 45_000, changeRate: -0.2, matchedDate: "2026-11-09" }),
      ],
      { nowMs: 20_000, scopeKey: "s" },
    );

    expect(isDefaultResultSort(DEFAULT_SORT)).toBe(true);
    expect(isDefaultResultSort({ key: "changeRate", descending: true })).toBe(false);

    const defaultOrdered = orderTrackedRows(r2.entries.values(), DEFAULT_SORT);
    expect(defaultOrdered.map((item) => item.row.symbol)).toEqual(["035720", "035420", "000660", "005930"]);
    expect(defaultOrdered[0]?.status.kind).toBe("entered");
    expect(defaultOrdered[1]?.status.kind).toBe("entered");

    const byChangeRate = orderTrackedRows(r2.entries.values(), { key: "changeRate", descending: true });
    expect(byChangeRate.map((item) => item.row.symbol)).toEqual(["005930", "000660", "035420", "035720"]);
    expect(byChangeRate.find((item) => item.row.symbol === "035720")?.status.kind).toBe("entered");
    expect(byChangeRate.find((item) => item.row.symbol === "035420")?.status.kind).toBe("entered");

    const explicitUnpinned = orderTrackedRows(r2.entries.values(), DEFAULT_SORT, { pinNewToTop: false });
    expect(explicitUnpinned.map((item) => item.row.symbol)).toEqual(["000660", "005930", "035420", "035720"]);
  });

  test("이탈 종목은 표 안에 dimmed 상태로 남고, 다음 갱신에서 다시 부합하면 정상 복귀하며, purgeExited 뒤 다시 부합하면 신규 진입으로 맨 위에 올라온다", () => {
    const a = row("005930", "삼성전자", { close: 70_000, changeRate: 2.0, matchedDate: "2026-11-12" });
    const b = row("000660", "SK하이닉스", { close: 180_000, changeRate: 1.0, matchedDate: "2026-11-11" });
    const c = row("035420", "NAVER", { close: 210_000, changeRate: 0.5, matchedDate: "2026-11-10" });

    const base = applyResultSnapshot(createResultDiffState("s"), [a, b, c], { nowMs: 1_000, scopeKey: "s" });

    const afterExit = applyResultSnapshot(base, [a, c], { nowMs: 5_000, scopeKey: "s" });
    expect(afterExit.exitedCount).toBe(1);
    expect(afterExit.lastExitedCount).toBe(1);
    expect(afterExit.entries.size).toBe(3);
    expect(afterExit.entries.get("000660")?.status.kind).toBe("exited");

    const orderedWithExit = orderTrackedRows(afterExit.entries.values(), DEFAULT_SORT);
    expect(orderedWithExit.map((item) => item.row.symbol)).toEqual(["005930", "000660", "035420"]);

    const returned = applyResultSnapshot(
      afterExit,
      [a, { ...b, close: 185_000, changeRate: 3.5 }, c],
      { nowMs: 10_000, scopeKey: "s" },
    );
    expect(returned.exitedCount).toBe(0);
    expect(returned.enteredCount).toBe(0);
    expect(returned.lastEnteredRows).toEqual([]);
    expect(returned.entries.get("000660")?.status).toEqual({ kind: "active" });
    expect(returned.entries.get("000660")?.flash).toEqual({ close: "up", changeRate: "up", seq: 2 });

    const exitedAgain = applyResultSnapshot(returned, [a], { nowMs: 15_000, scopeKey: "s" });
    expect(exitedAgain.exitedCount).toBe(2);

    const purged = purgeExited(exitedAgain);
    expect(purged.exitedCount).toBe(0);
    expect(purged.entries.size).toBe(1);
    expect(purged.entries.has("000660")).toBe(false);
    expect(purgeExited(purged)).toBe(purged);

    const reEnteredAfterPurge = applyResultSnapshot(purged, [a, b], { nowMs: 20_000, scopeKey: "s" });
    expect(reEnteredAfterPurge.enteredCount).toBe(1);
    expect(reEnteredAfterPurge.lastEnteredRows.map((item) => item.symbol)).toEqual(["000660"]);
    expect(reEnteredAfterPurge.entries.get("000660")?.status.kind).toBe("entered");
    expect(orderTrackedRows(reEnteredAfterPurge.entries.values(), DEFAULT_SORT).map((item) => item.row.symbol)).toEqual([
      "000660",
      "005930",
    ]);
  });

  test("종가와 등락률 변화 방향을 행별로 기록하고 변동이 없으면 flash를 비운다", () => {
    const base = applyResultSnapshot(
      createResultDiffState("s"),
      [
        row("005930", "삼성전자", { close: 70_000, changeRate: 1.0 }),
        row("000660", "SK하이닉스", { close: 180_000, changeRate: 2.0 }),
        row("035420", "NAVER", { close: 210_000, changeRate: null }),
      ],
      { nowMs: 1_000, scopeKey: "s" },
    );

    const next = applyResultSnapshot(
      base,
      [
        row("005930", "삼성전자", { close: 71_000, changeRate: 2.4 }),
        row("000660", "SK하이닉스", { close: 179_000, changeRate: 2.0 }),
        row("035420", "NAVER", { close: 210_000, changeRate: 0.5 }),
      ],
      { nowMs: 5_000, scopeKey: "s" },
    );

    expect(next.entries.get("005930")?.flash).toEqual({ close: "up", changeRate: "up", seq: 1 });
    expect(next.entries.get("000660")?.flash).toEqual({ close: "down", changeRate: null, seq: 1 });
    expect(next.entries.get("035420")?.flash).toBeNull();
  });

  test("신규 진입 배지는 다음 두 번의 갱신 또는 60초가 지나면 일반 행으로 전환된다", () => {
    const a = row("005930", "삼성전자");
    const b = row("000660", "SK하이닉스");

    const base = applyResultSnapshot(createResultDiffState("s"), [a], { nowMs: 0, scopeKey: "s" });
    const r1 = applyResultSnapshot(base, [a, b], { nowMs: 10_000, scopeKey: "s" });
    expect(r1.entries.get("000660")?.status.kind).toBe("entered");
    expect(earliestEnteredExpiryMs(r1, 60_000)).toBe(70_000);

    const r2 = applyResultSnapshot(r1, [a, b], { nowMs: 20_000, scopeKey: "s" });
    expect(r2.entries.get("000660")?.status.kind).toBe("entered");

    const r3 = applyResultSnapshot(r2, [a, b], { nowMs: 30_000, scopeKey: "s" });
    expect(r3.entries.get("000660")?.status.kind).toBe("entered");

    const r4 = applyResultSnapshot(r3, [a, b], { nowMs: 40_000, scopeKey: "s" });
    expect(r4.entries.get("000660")?.status.kind).toBe("active");
    expect(r4.enteredCount).toBe(0);

    const notYet = expireResultDiff(r1, 69_999, 60_000);
    expect(notYet).toBe(r1);
    const expiredByTime = expireResultDiff(r1, 70_000, 60_000);
    expect(expiredByTime.entries.get("000660")?.status.kind).toBe("active");
    expect(expiredByTime.enteredCount).toBe(0);
  });

  test("조건식 scopeKey가 바뀌면 이전 이력을 비우고 새 기준선으로 시작한다", () => {
    const base = applyResultSnapshot(createResultDiffState("s1"), [row("005930", "삼성전자")], {
      nowMs: 1_000,
      scopeKey: "s1",
    });
    const entered = applyResultSnapshot(
      base,
      [row("005930", "삼성전자"), row("000660", "SK하이닉스")],
      { nowMs: 2_000, scopeKey: "s1" },
    );
    expect(entered.enteredCount).toBe(1);

    const switched = applyResultSnapshot(entered, [row("035420", "NAVER")], {
      nowMs: 3_000,
      scopeKey: "s2",
    });
    expect(switched.scopeKey).toBe("s2");
    expect(switched.revision).toBe(0);
    expect(switched.enteredCount).toBe(0);
    expect(switched.exitedCount).toBe(0);
    expect(switched.entries.size).toBe(1);
    expect(switched.entries.get("035420")?.status).toEqual({ kind: "active" });
  });

  test("순위만 바뀐 종목은 신규 진입으로 보지 않고 깜빡임도 없으며 순위 아래로 밀려난 종목만 이탈이다", () => {
    const base = applyResultSnapshot(
      createResultDiffState("s"),
      [row("005930", "삼성전자", { ranks: { traded_value: 3 } }), row("000660", "SK하이닉스", { ranks: { traded_value: 40 } })],
      { nowMs: 1_000, scopeKey: "s" },
    );
    const shifted = applyResultSnapshot(
      base,
      [row("005930", "삼성전자", { ranks: { traded_value: 41 } }), row("000660", "SK하이닉스", { ranks: { traded_value: 2 } })],
      { nowMs: 2_000, scopeKey: "s" },
    );
    expect(shifted.enteredCount).toBe(0);
    expect(shifted.exitedCount).toBe(0);
    expect(shifted.lastEnteredRows).toEqual([]);
    expect(shifted.entries.get("005930")).toMatchObject({ status: { kind: "active" }, flash: null });
    expect(shifted.entries.get("000660")).toMatchObject({ status: { kind: "active" }, flash: null });

    const dropped = applyResultSnapshot(shifted, [row("000660", "SK하이닉스", { ranks: { traded_value: 2 } })], { nowMs: 3_000, scopeKey: "s" });
    expect(dropped.exitedCount).toBe(1);
    expect(dropped.entries.get("005930")?.status.kind).toBe("exited");
  });
});
