// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EntryContext } from "../../api/generated/EntryContext";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { buildRoundTrips } from "./journalEngine";
import { buildPatternReadings, patternIndexOf } from "./journalPatternModel";
import { JournalPatternSection, type JournalPatternData } from "./JournalPatternSection";
import { useJournalStore } from "./journalStore";
import { EMPTY_FILTERS } from "./journalTypes";

const TRADES = buildRoundTrips([
  {
    day: "2026-11-27",
    executions: [
      { orderNo: "B1", code: "005930", name: "삼성전자", side: "buy", quantity: 20, price: 70_000, time: "09:05:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
      { orderNo: "S1", code: "005930", name: "삼성전자", side: "sell", quantity: 20, price: 72_000, time: "09:22:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
      { orderNo: "B2", code: "247540", name: "에코프로비엠", side: "buy", quantity: 10, price: 200_000, time: "11:45:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
      { orderNo: "S2", code: "247540", name: "에코프로비엠", side: "sell", quantity: 10, price: 195_000, time: "12:35:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
    ],
  },
]);

function pickCondition(axis: string, condition: string) {
  fireEvent.click(screen.getByRole("combobox", { name: axis }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: condition }));
}

function contextOf(orderNo: string, code: string, price: number, market: "kospi" | "kosdaq"): EntryContext {
  return {
    day: "2026-11-27",
    orderNo,
    code,
    name: code,
    time: "09:05:00",
    price,
    daily: { state: "symbol_not_collected", dayOpen: null, prevOpen: null, prevClose: null, recentCloses: [], ma5: null, ma20: null, ma60: null, ma120: null, prevMa20: null, prevMa60: null, prevMa120: null, vah: null, poc: null, val: null, high52w: null, low52w: null, high60d: null, low60d: null, low5d: null },
    size: { state: "measured", marketCapWon: 5e12, capBasis: "current_shares", avgValueWon20d: 2e10, market },
    volume: { state: "measured", prevVolume: 1, avgVolume20d: 1, intradayState: "out_of_retention", source: null, volumeToEntry: null, prevVolumeToSameTime: null, rankState: "before_collection", valueRankToEntry: null, rankedStocks: null },
    market: { state: "measured", indexCode: "001", indexPrevClose: 100, indexMa20: 90, indexMa5: 101, indexMa5Prev: 100, intradayState: "out_of_retention", source: null, indexChangePctAtEntry: null },
    intraday: { state: "out_of_retention", source: null, highToEntry: null, lowToEntry: null, vwapToEntry: null, valueWonToEntry: null },
    flow: { state: "before_collection", source: null, programNetWonToEntry: null, programNetWonLast10m: null, programNetWonPrev30m: null, programNetWonDay: null, valueWonDay: null },
    book: { state: "symbol_not_collected", askTotal: null, bidTotal: null, asks: [], bids: [], snapshotAgeMs: null },
  };
}

function data(status: JournalPatternData["status"]): JournalPatternData {
  const readings = buildPatternReadings(TRADES, [contextOf("B1", "005930", 70_000, "kospi"), contextOf("B2", "247540", 200_000, "kosdaq")]);
  return { readings, index: patternIndexOf(readings), status, retry: vi.fn() };
}

beforeEach(() => {
    installDomShims();
  useJournalStore.setState({ filters: EMPTY_FILTERS, afterCost: true, notes: {} });
});

resetDomAfterEach();

describe("JournalPatternSection", () => {
  it("잰 매매가 없는 축은 비었다고 적고, 구간 줄을 누르면 거르기에 조건 구간을 건다", () => {
    render(<JournalPatternSection periodTrades={TRADES} pattern={data("ready")} filteredListCount={2} onScrollTop={vi.fn()} />);
    const openAxis = (id: string) => fireEvent.click(screen.getByTestId(`journal-pattern-tab-${id}`));
    expect(screen.getByTestId("journal-pattern-coverage-daily").textContent).toContain("측정 0 / 2건");
    expect(screen.getByTestId("journal-pattern-axis-daily").textContent).toContain("이 기간에 잰 매매가 없습니다");
    openAxis("intra");
    expect(screen.queryByTestId("journal-pattern-axis-daily")).toBeNull();
    expect(screen.getByTestId("journal-pattern-coverage-intra").textContent).toContain("분봉 보관 기간 밖 2건");
    openAxis("flow");
    expect(screen.getByTestId("journal-pattern-coverage-flow").textContent).toContain("자료 받기 전 2건");
    openAxis("book");
    expect(screen.getByTestId("journal-pattern-coverage-book").textContent).toContain("자료 받는 대상 아님 2건");
    openAxis("size");
    fireEvent.click(screen.getByTestId("journal-pattern-row-board-1"));
    expect(useJournalStore.getState().filters.pattern).toBe("board|코스닥");
    expect(screen.getByTestId("journal-pattern-hint").textContent).toContain("시장 구분 코스닥 · 1매매");
    expect(screen.getByTestId("journal-pattern-row-board-0").textContent).toContain("1");
  });

  it("분포의 점에 올리면 그 매매의 진입일·값·손익이 뜬다", () => {
    render(<JournalPatternSection periodTrades={TRADES} pattern={data("ready")} filteredListCount={2} onScrollTop={vi.fn()} />);
    fireEvent.click(screen.getByTestId("journal-pattern-tab-size"));
    const dot = screen.getByTestId("journal-pattern-strip-size").querySelector("circle")!;
    fireEvent.pointerMove(dot);
    const tip = document.querySelector(".tip-drop")!;
    expect(tip.textContent).toContain("삼성전자");
    expect(tip.textContent).toContain("진입일 2026-11-27");
    expect(tip.querySelector('[data-tone="up"]')).not.toBeNull();
    fireEvent.pointerLeave(dot);
    expect(document.querySelector(".tip-drop")).toBeNull();
  });

  it("두 조건 겹쳐 보기의 칸을 누르면 두 구간을 함께 걸고, 고른 조건이 겹치면 서로 바꾼다", () => {
    render(<JournalPatternSection periodTrades={TRADES} pattern={data("ready")} filteredListCount={2} onScrollTop={vi.fn()} />);
    pickCondition("세로 조건", "시장 구분");
    pickCondition("가로 조건", "시가총액");
    expect(screen.getByTestId("journal-pattern-cross-measured").textContent).toContain("함께 측정된 2매매");
    expect(screen.getByTestId("journal-pattern-cross-0-0").tagName).toBe("TD");
    fireEvent.click(screen.getByTestId("journal-pattern-cross-1-1"));
    expect(useJournalStore.getState().filters.pattern).toBe("board|코스닥&cap|중대형 1~10조");
    expect(screen.getByTestId("journal-pattern-hint").textContent).toContain("시장 구분 코스닥 × 시가총액 중대형 1~10조 · 1매매");
    expect(screen.getByTestId("journal-pattern-cross-1-1").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("journal-pattern-cross-0-1").textContent).toContain("1건");
    pickCondition("세로 조건", "시가총액");
    expect(screen.getByRole("combobox", { name: "가로 조건" }).getAttribute("data-value")).toBe("board");
    const pressed = screen.getByTestId("journal-pattern-cross-1-1");
    expect(pressed.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(pressed);
    expect(useJournalStore.getState().filters.pattern).toBeNull();
  });

  it("데모·불러오는 중에는 표 대신 상태를 적는다", () => {
    const { rerender } = render(<JournalPatternSection periodTrades={TRADES} pattern={data("demo")} filteredListCount={2} onScrollTop={vi.fn()} />);
    expect(screen.getByTestId("journal-pattern-state").textContent).toContain("예시 매매에는 진입 자리 자료가 없습니다");
    rerender(<JournalPatternSection periodTrades={TRADES} pattern={data("loading")} filteredListCount={2} onScrollTop={vi.fn()} />);
    expect(screen.getByTestId("journal-pattern-state").textContent).toBe("계산 중");
    expect(screen.queryByTestId("journal-pattern-summary")).toBeNull();
  });
});
