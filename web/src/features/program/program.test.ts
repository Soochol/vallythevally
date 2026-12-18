import { expect, test } from "vitest";
import type { ProgramTradePoint } from "../../api/generated/ProgramTradePoint";
import { boldKeys, EMPTY_PROGRAM_LIVE, eokFromMillionWon, formatEokAmount, historyRows, isHistoryFresherThanLive, isNoProgramData, joinHistoryAndLive, keepProgramHistory, liveRow, MAX_LIVE_PROGRAM_LINES, MAX_PROGRAM_TREND_POINTS, millionWonOf, nonZeroChangeLines, olderBottomOf, reduceProgramLive, rowsOf, trendSparkPoints, widestSoFar, withOlderPoints, type ProgramLine, type ProgramRow } from "./program";

const KST_0905 = Date.parse("2026-11-09T09:05:00+09:00") / 1000;
const point = (time: string, netQuantity: number): ProgramTradePoint => ({ time, price: 70_000, buyQuantity: 10, sellQuantity: 5, netQuantity, buyAmount: 0, sellAmount: 0, netAmount: netQuantity * 70_000_000 });
const row = (key: string, change: number): ProgramRow => ({ key, source: "live", time: "09:00:00", price: null, netQty: 0, netQtyChange: change, netAmountMillionWon: 0, buyQty: 0, sellQty: 0 });
const live = (...rows: ProgramRow[]): ProgramLine[] => rows.map((r) => ({ kind: "row", row: r }));

test("키움의 백만원은 억원으로 바뀐다", () => {
  expect(eokFromMillionWon(100)).toBe(1);
  expect(eokFromMillionWon(-2_550)).toBe(-25.5);
  expect(eokFromMillionWon(5)).toBe(0.05);
});

test("REST의 원 금액은 백만원으로 맞춰 실시간과 같은 단위가 된다", () => {
  expect(historyRows([point("09:00:00", 3)])[0]!.netAmountMillionWon).toBe(210);
});

test("같은 시점의 조회 점과 실시간 줄이 같은 억원 값을 낸다", () => {
  const fromHistory = historyRows([
    { time: "09:05:00", price: 70_000, buyQuantity: 5_000, sellQuantity: 3_000, netQuantity: 2_000, buyAmount: 0, sellAmount: 0, netAmount: 1_050_000_000 },
  ])[0]!;
  const fromLive = liveRow(
    { t: KST_0905, price: 70_000, sellQty: 3_000, sellAmount: 0, buyQty: 5_000, buyAmount: 0, netQty: 2_000, netQtyChange: 2_000, netAmount: 1_050, netAmountChange: 1_050 },
    0,
  );
  expect(millionWonOf("history", 1_050_000_000)).toBe(millionWonOf("live", 1_050));
  expect(formatEokAmount(eokFromMillionWon(fromHistory.netAmountMillionWon))).toBe("10.50억원");
  expect(formatEokAmount(eokFromMillionWon(fromLive.netAmountMillionWon))).toBe("10.50억원");
});

test("조회가 어느 순서로 와도 시각순으로 놓고 증감은 앞 행과의 차다", () => {
  const rows = historyRows([point("09:02:00", 50), point("09:00:00", 10), point("09:01:00", 30)]);
  expect(rows.map((r) => [r.time, r.netQty, r.netQtyChange])).toEqual([["09:00:00", 10, 10], ["09:01:00", 30, 20], ["09:02:00", 50, 20]]);
});

test("조회와 실시간이 겹치면 첫 실시간 행 시각 이상의 조회 행은 버리고 실시간만 남는다", () => {
  const history = historyRows([point("09:03:00", 1), point("09:04:00", 2), point("09:05:00", 3), point("09:06:00", 4)]);
  const first = liveRow({ t: KST_0905, price: 70_000, sellQty: 0, sellAmount: 0, buyQty: 0, buyAmount: 0, netQty: 9, netQtyChange: 6, netAmount: 0, netAmountChange: 0 }, 0);
  expect(first.time).toBe("09:05:00");
  const joined = rowsOf(joinHistoryAndLive(history, live(first)));
  expect(joined.map((r) => [r.source, r.time])).toEqual([["history", "09:03:00"], ["history", "09:04:00"], ["live", "09:05:00"]]);
});

test("폴백 과거일 조회 뒤에 오늘 실시간 행이 오면 과거일 행을 전량 버려 날짜가 섞이지 않는다", () => {
  const history = historyRows([point("09:00:00", 10), point("09:04:00", 20)]);
  const first = liveRow({ t: KST_0905, price: 70_000, sellQty: 0, sellAmount: 0, buyQty: 0, buyAmount: 0, netQty: 5, netQtyChange: 5, netAmount: 0, netAmountChange: 0 }, 0);
  expect(keepProgramHistory(history, null, true)).toHaveLength(2);
  expect(keepProgramHistory(history, first.time, true)).toEqual([]);
  expect(rowsOf(joinHistoryAndLive(history, live(first), true)).map((r) => [r.source, r.time])).toEqual([["live", "09:05:00"]]);
});

test("실시간 행이 없으면 조회 행을 모두 둔다", () => {
  const history = historyRows([point("09:03:00", 1)]);
  expect(joinHistoryAndLive(history, [])).toHaveLength(1);
});

test("끊김 줄은 실시간 쪽에 있어도 조회 행을 자르는 기준이 아니다", () => {
  const history = historyRows([point("09:03:00", 1)]);
  const lines = joinHistoryAndLive(history, [{ kind: "gap", key: "gap-0", time: "09:04:00" }]);
  expect(lines.map((l) => l.kind)).toEqual(["row", "gap"]);
});

test("보이는 행의 증감 크기 상위 10%만 굵게 한다", () => {
  const rows = Array.from({ length: 20 }, (_, i) => row(`r${i}`, (i + 1) * (i % 2 ? -1 : 1)));
  expect([...boldKeys(rows)].sort()).toEqual(["r18", "r19"]);
});

test("행이 열 개보다 적어도 가장 큰 증감 하나는 굵고 증감이 모두 0이면 굵은 행이 없다", () => {
  expect([...boldKeys([row("a", 1), row("b", -7), row("c", 3)])]).toEqual(["b"]);
  expect(boldKeys([row("a", 0), row("b", 0)]).size).toBe(0);
  expect(boldKeys([]).size).toBe(0);
});

test("열 너비는 지금까지 본 최댓값에서 줄지 않는다", () => {
  const first = widestSoFar([0, 0, 0], ["09:00:00", "70,000", "+1,234"]);
  expect(widestSoFar(first, ["09:00:01", "7,000", "+5"])).toEqual([8, 6, 6]);
  expect(widestSoFar(first, ["09:00:01", "170,000", "+5"])).toEqual([8, 7, 6]);
});

test("자료 없음은 조회가 비고 실시간 행도 없을 때다", () => {
  expect(isNoProgramData([], [])).toBe(true);
  expect(isNoProgramData([], [{ kind: "gap", key: "g", time: "09:00:00" }])).toBe(true);
  expect(isNoProgramData([], live(row("a", 1)))).toBe(false);
  expect(isNoProgramData(historyRows([point("09:00:00", 1)]), [])).toBe(false);
});

test("순매수 증감이 0인 행은 빼고 끊김 줄과 0이 아닌 행만 남긴다", () => {
  const lines: ProgramLine[] = [
    { kind: "row", row: row("a", 10) },
    { kind: "row", row: row("b", 0) },
    { kind: "gap", key: "g", time: "09:01:00" },
    { kind: "row", row: row("c", -5) },
    { kind: "row", row: row("d", 0) },
  ];
  expect(nonZeroChangeLines(lines).map((line) => (line.kind === "gap" ? line.key : line.row.key))).toEqual(["a", "g", "c"]);
});

test("실시간 프로그램 상태는 행과 추이 길이를 상한 안에 유지하면서 첫 시각과 최신 값을 보존한다", () => {
  let state = EMPTY_PROGRAM_LIVE;
  for (let i = 0; i < MAX_LIVE_PROGRAM_LINES + 50; i++) {
    state = reduceProgramLive(state, {
      type: "row",
      row: { t: KST_0905 + i, price: 70_000, sellQty: 0, sellAmount: 0, buyQty: i, buyAmount: 0, netQty: i * 10, netQtyChange: 10, netAmount: i, netAmountChange: 1 },
    });
  }
  expect(state.firstLiveTime).toBe("09:05:00");
  expect(state.latest?.netQty).toBe((MAX_LIVE_PROGRAM_LINES + 49) * 10);
  expect(state.lines.length).toBeLessThanOrEqual(MAX_LIVE_PROGRAM_LINES);
  expect(state.droppedLines).toBe(50);
  expect(state.trend.length).toBeLessThanOrEqual(MAX_PROGRAM_TREND_POINTS);
  expect(trendSparkPoints(Array.from({ length: 2_000 }, (_, i) => Math.sin(i / 10) * 100), 200).length).toBeLessThanOrEqual(200);
});

test("잘린 이력은 가장 오래된 기준 행의 증감을 0으로 두고 다음 행부터 실제 증감을 계산한다", () => {
  const rows = historyRows([point("14:02:00", 50_030), point("14:00:00", 50_000), point("14:01:00", 50_010)], true);
  expect(rows.map((r) => [r.time, r.netQty, r.netQtyChange])).toEqual([
    ["14:00:00", 50_000, 0],
    ["14:01:00", 50_010, 10],
    ["14:02:00", 50_030, 20],
  ]);
  const visible = rowsOf(nonZeroChangeLines(rows.map((r) => ({ kind: "row", row: r }))));
  expect(visible.map((r) => r.time)).toEqual(["14:01:00", "14:02:00"]);
});

test("같은 시각·값의 실시간 스냅샷 재수신과 과거 시각 역행은 중복 행을 만들지 않는다", () => {
  const tick = { t: KST_0905, price: 70_000, sellQty: 5, sellAmount: 1, buyQty: 10, buyAmount: 2, netQty: 5, netQtyChange: 5, netAmount: 1, netAmountChange: 1 };
  let state = reduceProgramLive(EMPTY_PROGRAM_LIVE, { type: "row", row: tick });
  state = reduceProgramLive(state, { type: "row", row: tick });
  state = reduceProgramLive(state, { type: "row", row: { ...tick, t: KST_0905 - 5, netQty: 2, netQtyChange: 2 } });
  expect(rowsOf(state.lines)).toHaveLength(1);
  expect(state.latest?.netQty).toBe(5);
});

test("오늘 이력이 실시간 스냅샷보다 최신이면 과거 스냅샷이 오늘 이력을 덮어쓰지 않는다", () => {
  const past = historyRows([point("09:00:00", 10), point("09:05:00", 30), point("09:06:00", 60)]);
  const live = reduceProgramLive(EMPTY_PROGRAM_LIVE, {
    type: "row",
    row: { t: KST_0905, price: 70_000, sellQty: 0, sellAmount: 0, buyQty: 30, buyAmount: 0, netQty: 30, netQtyChange: 20, netAmount: 0, netAmountChange: 0 },
  });
  expect(isHistoryFresherThanLive(past, live, false)).toBe(true);
  expect(isHistoryFresherThanLive(past, live, true)).toBe(false);
});

test("이전 묶음은 첫 묶음보다 이르거나 같은 시각의 새 행만 붙고 증감은 이어진 누적으로 다시 계산된다", () => {
  const base = [point("09:02:00", 30), point("09:01:00", 20)];
  const older = [point("09:03:00", 99), point("09:01:00", 20), point("09:00:30", 15), point("09:00:00", 10)];
  const merged = withOlderPoints(base, older);
  expect(merged.map((p) => p.time)).toEqual(["09:00:30", "09:00:00", "09:02:00", "09:01:00"]);
  expect(historyRows(merged, false).map((r) => [r.time, r.netQtyChange])).toEqual([["09:00:00", 10], ["09:00:30", 5], ["09:01:00", 5], ["09:02:00", 10]]);
  expect(withOlderPoints(base, [])).toBe(base);
  expect(withOlderPoints([], older)).toBe(older);
});

test("다음 커서가 있으면 더 받고, 같은 커서가 되돌아오거나 커서 없이 잘렸으면 끊김, 아니면 끝이다", () => {
  expect(olderBottomOf({ nextCursor: "c2", truncated: true })).toEqual({ kind: "more", cursor: "c2" });
  expect(olderBottomOf({ nextCursor: "c2", truncated: true }, "c2")).toEqual({ kind: "cut" });
  expect(olderBottomOf({ truncated: true })).toEqual({ kind: "cut" });
  expect(olderBottomOf({})).toEqual({ kind: "end" });
  expect(olderBottomOf(undefined)).toEqual({ kind: "end" });
});
