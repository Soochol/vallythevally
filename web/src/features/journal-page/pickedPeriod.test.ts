import { beforeEach, describe, expect, test } from "vitest";
import { buildPeriodPnlRows, computeHistoryQueryRange } from "./journalEngine";
import { useJournalStore } from "./journalStore";
import { nearestDay, periodAround, periodLabel, periodOfRange, periodName } from "./pickedPeriod";

const TODAY = "2026-12-11";
const opening = useJournalStore.getState();

describe("매매복기의 직접 고른 기간", () => {
  beforeEach(() => useJournalStore.setState(opening, true));

  test.each([
    [["2026-12-03", "2026-12-03"], { type: "day", anchor: "2026-12-03" }],
    [["2026-08-01", "2026-08-31"], { type: "month", anchor: "2026-08-31" }],
    [["2026-12-01", TODAY], { type: "month", anchor: TODAY }],
    [["2025-01-01", "2025-12-31"], { type: "year", anchor: "2025-12-31" }],
    [["2026-08-03", "2026-10-07"], { type: "range", anchor: "2026-08-03", end: "2026-10-07" }],
  ] as const)("%s", (range, period) => {
    expect(periodOfRange(range, TODAY)).toEqual(period);
  });

  test("같은 길이만큼 옮기고 오늘로 돌아온다", () => {
    const store = useJournalStore.getState();
    store.setPeriod(periodOfRange(["2026-11-02", "2026-11-11"], TODAY));
    store.stepPeriod(-1, TODAY);
    expect(useJournalStore.getState().period).toEqual({ type: "range", anchor: "2026-10-23", end: "2026-11-01" });
    store.jumpToday(TODAY);
    expect(useJournalStore.getState().period).toEqual({ type: "range", anchor: "2026-12-02", end: TODAY });
    store.stepPeriod(1, TODAY);
    expect(useJournalStore.getState().period).toEqual({ type: "range", anchor: "2026-12-02", end: TODAY });
  });

  test("단위를 누르면 고른 기간의 끝 날이 든 단위로 간다", () => {
    const store = useJournalStore.getState();
    store.setPeriod(periodOfRange(["2026-08-03", "2026-10-07"], TODAY));
    store.setPeriodType("month");
    expect(useJournalStore.getState().period).toEqual({ type: "month", anchor: "2026-10-07" });
  });

  test("긴 기간의 손익 표는 달마다 묶어 연다", () => {
    const store = useJournalStore.getState();
    store.setPeriod(periodOfRange(["2026-11-02", "2026-11-11"], TODAY));
    expect(useJournalStore.getState().periodGrain).toBe("day");
    store.setPeriod(periodOfRange(["2024-12-12", TODAY], TODAY));
    expect(useJournalStore.getState().periodGrain).toBe("month");
  });

  test("이름은 다른 탭과 같고 체결은 산 날을 찾을 만큼 앞에서부터 묻는다", () => {
    const period = periodOfRange(["2026-08-03", "2026-10-07"], TODAY);
    expect(periodLabel(period, ["2026-08-03", "2026-10-07"], TODAY)).toBe("8.3 – 10.7");
    expect(periodLabel(period, ["2026-09-12", TODAY], TODAY)).toBe("최근 3개월");
    expect(computeHistoryQueryRange(period, TODAY)).toEqual(["2026-07-20", "2026-10-07"]);
  });

  test("앞뒤가 잘린 달은 일부라고 표시한다", () => {
    const rows = buildPeriodPnlRows({
      trades: [], periodType: "range", grain: "month", range: ["2026-08-20", "2026-10-31"], today: TODAY,
      afterCost: true, showEmpty: true, sortKey: "time", sortDir: 1,
    });
    expect(rows.map(({ startDay, flag }) => [startDay, flag])).toEqual([["2026-08-01", "partial"], ["2026-09-01", null], ["2026-10-01", null]]);
  });
});

test("손익 기준에 적는 기간 이름은 오늘이 든 날과 주를 따로 부르고 지난 기간은 날짜로 적는다", () => {
  const today = "2026-12-11";
  expect(periodName({ type: "day", anchor: today }, [today, today], today)).toBe("오늘");
  expect(periodName({ type: "week", anchor: today }, ["2026-12-07", "2026-12-11"], today)).toBe("이번 주");
  expect(periodName({ type: "week", anchor: "2026-12-04" }, ["2026-11-30", "2026-12-04"], today)).not.toBe("이번 주");
  expect(periodName({ type: "month", anchor: "2026-10-31" }, ["2026-10-01", "2026-10-31"], today)).toBe("10월");
  expect(periodName({ type: "month", anchor: "2025-10-31" }, ["2025-10-01", "2025-10-31"], today)).toContain("2025");
  expect(periodName({ type: "all", anchor: today }, ["2016-01-01", today], today)).toBe("전체");
});

describe("매매가 없는 기간", () => {
  test("가장 가까운 매매일을 찾고 기간 단위는 그대로 둔다", () => {
    expect(nearestDay(["2026-11-20", "2026-12-08", "2026-12-24"], ["2026-12-14", "2026-12-18"])).toBe("2026-12-08");
    expect(nearestDay([], ["2026-12-14", "2026-12-18"])).toBeNull();
    expect(periodAround({ type: "month", anchor: TODAY }, "2026-11-20")).toEqual({ type: "month", anchor: "2026-11-20" });
    expect(periodAround({ type: "range", anchor: TODAY, end: TODAY }, "2026-11-20")).toEqual({ type: "week", anchor: "2026-11-20" });
  });
});
