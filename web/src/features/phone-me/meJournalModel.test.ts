import { describe, expect, it } from "vitest";
import { buildRoundTrips } from "../journal-page/journalEngine";
import type { PatternConditionId, PatternIndex } from "../journal-page/journalPatternConditions";
import { PATTERN_MIN_TRADES } from "../journal-page/journalPatternModel";
import type { StoredDayExecutions } from "../journal-page/journalTypes";
import { buildMeJournalSummaryView, buildTimeContextMatrix, filterJournalTrades } from "./meJournalModel";

function makeRoundTripDay(day: string, count: number, startHour = 9): StoredDayExecutions {
  const executions: StoredDayExecutions["executions"][number][] = [];
  for (let i = 0; i < count; i += 1) {
    const code = String(100000 + i).padStart(6, "0");
    const win = i % 4 !== 0;
    const buyPrice = 10_000;
    const sellPrice = win ? 10_500 : 9_700;
    const mm = String((i * 2) % 50).padStart(2, "0");
    const sellMm = String(((i * 2) % 50) + 1).padStart(2, "0");
    const hh = String(startHour).padStart(2, "0");
    executions.push(
      {
        orderNo: `B-${day}-${i}`,
        code,
        name: `종목${i}`,
        side: "buy",
        quantity: 10,
        price: buyPrice,
        time: `${hh}:${mm}:00`,
        venue: "krx",
        mfePct: null,
        maePct: null,
        fillAt: null,
      },
      {
        orderNo: `S-${day}-${i}`,
        code,
        name: `종목${i}`,
        side: "sell",
        quantity: 10,
        price: sellPrice,
        time: `${hh}:${sellMm}:00`,
        venue: "krx",
        mfePct: null,
        maePct: null,
        fillAt: null,
      },
    );
  }
  return { day, executions };
}

describe("meJournalModel", () => {
  it("8건 미만 칸은 숫자를 감추고 8건 이상 칸은 승률을 드러낸다", () => {
    const trades = buildRoundTrips([
      makeRoundTripDay("2026-11-26", PATTERN_MIN_TRADES, 9),
      makeRoundTripDay("2026-11-27", PATTERN_MIN_TRADES - 1, 10),
    ]);
    const emptyPattern: PatternIndex = new Map();
    const matrix = buildTimeContextMatrix(trades, emptyPattern, true);

    expect(matrix.minTrades).toBe(PATTERN_MIN_TRADES);
    const openRow = matrix.rows.find((row) => row.id === "open");
    const morningRow = matrix.rows.find((row) => row.id === "morning");
    const openSingle = openRow?.cells.find((cell) => cell.colKey === "0");
    const morningSingle = morningRow?.cells.find((cell) => cell.colKey === "0");

    expect(openSingle?.count).toBe(PATTERN_MIN_TRADES);
    expect(openSingle?.hidden).toBe(false);
    expect(openSingle?.winRate).toBe(75);

    expect(morningSingle?.count).toBe(PATTERN_MIN_TRADES - 1);
    expect(morningSingle?.hidden).toBe(true);
  });

  it("진입 맥락 패턴 색인이 있으면 패턴 조건 열로 교차표를 만든다", () => {
    const trades = buildRoundTrips([makeRoundTripDay("2026-11-26", PATTERN_MIN_TRADES, 9)]);
    const patternIndex = new Map<string, ReadonlyMap<PatternConditionId, string>>();
    for (const trade of trades) {
      patternIndex.set(trade.id, new Map<PatternConditionId, string>([["vwap", "시가↑ · VWAP↑"]]));
    }

    const matrix = buildTimeContextMatrix(trades, patternIndex, true);
    expect(matrix.source).toBe("pattern");
    expect(matrix.contextName).toBe("시가 · VWAP");
    const openRow = matrix.rows.find((row) => row.id === "open");
    const vwapUp = openRow?.cells.find((cell) => cell.colKey === "시가↑ · VWAP↑");
    expect(vwapUp?.count).toBe(PATTERN_MIN_TRADES);
    expect(vwapUp?.hidden).toBe(false);
  });

  it("일별 달력과 날짜·칸 필터가 기간 매매와 일치한다", () => {
    const trades = buildRoundTrips([
      makeRoundTripDay("2026-11-26", 2, 9),
      makeRoundTripDay("2026-11-27", 3, 10),
    ]);
    const view = buildMeJournalSummaryView({
      period: { type: "month", anchor: "2026-11-27" },
      allTrades: trades,
      today: "2026-11-27",
      afterCost: true,
      patternIndex: new Map(),
    });

    expect(view.summary.count).toBe(5);
    const day26 = view.calendar.weeks.flat().find((cell) => cell?.day === "2026-11-26");
    const day27 = view.calendar.weeks.flat().find((cell) => cell?.day === "2026-11-27");
    expect(day26?.count).toBe(2);
    expect(day27?.count).toBe(3);

    expect(filterJournalTrades(view.orderedTrades, { kind: "day", day: "2026-11-26" }, view.matrix)).toHaveLength(2);
    const morningCell = view.matrix.rows.find((row) => row.id === "morning")?.cells.find((cell) => cell.colKey === "0");
    const cellFilter = {
      kind: "cell" as const,
      key: morningCell!.key,
      label: "10–11시 × 단발",
    };
    expect(filterJournalTrades(view.orderedTrades, cellFilter, view.matrix)).toHaveLength(3);

    const shiftedTrades = buildRoundTrips([
      makeRoundTripDay("2026-10-15", 4, 9),
      makeRoundTripDay("2026-11-26", 2, 9),
      makeRoundTripDay("2026-11-27", 3, 10),
    ]);
    const shiftedView = buildMeJournalSummaryView({
      period: { type: "month", anchor: "2026-11-27" },
      allTrades: shiftedTrades,
      today: "2026-11-27",
      afterCost: true,
      patternIndex: new Map(),
    });
    expect(filterJournalTrades(shiftedView.orderedTrades, cellFilter, shiftedView.matrix)).toHaveLength(3);
  });

  it("F29: 5~7개 구간 패턴 조건에서도 5번째 이후 구간의 매매가 누락되지 않는다", () => {
    const trades = buildRoundTrips([makeRoundTripDay("2026-11-26", PATTERN_MIN_TRADES + 2, 9)]);
    const patternIndex = new Map<string, ReadonlyMap<PatternConditionId, string>>();
    trades.forEach((trade, idx) => {
      const bin = idx === 0 ? "저점권 0–20" : "고점권 80–100";
      patternIndex.set(trade.id, new Map<PatternConditionId, string>([["pos", bin]]));
    });

    const matrix = buildTimeContextMatrix(trades, patternIndex, true);
    expect(matrix.source).toBe("pattern");
    expect(matrix.columns).toHaveLength(5);
    expect(matrix.columns[4]?.key).toBe("고점권 80–100");
    const openRow = matrix.rows.find((row) => row.id === "open");
    const fifthBinCell = openRow?.cells.find((cell) => cell.colKey === "고점권 80–100");
    expect(fifthBinCell?.count).toBe(PATTERN_MIN_TRADES + 1);
    expect(fifthBinCell?.hidden).toBe(false);
    const totalCount = matrix.rows.reduce(
      (sum, row) => sum + row.cells.reduce((rowSum, cell) => rowSum + cell.count, 0),
      0,
    );
    expect(totalCount).toBe(trades.length);
  });
});
