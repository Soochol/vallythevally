// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EntryContext } from "../../api/generated/EntryContext";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { buildRoundTrips } from "./journalEngine";
import { buildPatternReadings, classifyEntry, patternIndexOf } from "./journalPatternModel";
import { JournalEntryCard } from "./JournalEntryCard";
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

  it("매매 상세의 진입 자리 카드는 축마다 구간 이름표를 달고, 이름표를 누르면 같은 자리로 거른다", () => {
    const pattern = data("ready");
    const trade = TRADES[1]!;
    const onToggle = vi.fn();
    const { rerender } = render(
      <JournalEntryCard sold periodTrades={[]} patternIndex={new Map()} trade={trade} reading={pattern.readings.get(trade.id)} status="ready" requested={false} afterCost activeKey={null} onRequest={vi.fn()} onRetry={vi.fn()} onToggle={onToggle} />,
    );
    expect(screen.getByTestId("journal-entry-request")).toBeTruthy();
    rerender(<JournalEntryCard sold periodTrades={[]} patternIndex={new Map()} trade={trade} reading={pattern.readings.get(trade.id)} status="ready" requested afterCost activeKey="board|코스닥" onRequest={vi.fn()} onRetry={vi.fn()} onToggle={onToggle} />);
    expect(screen.getByTestId("journal-entry-axis-book").textContent).toContain("자료 받는 대상 아님 · 이 매매는 이 축의 집계에서 뺐습니다");
    expect(screen.getByTestId("journal-entry-axis-intra").textContent).toContain("당일 고저 대비 위치 자료 없음");
    const tag = screen.getByTestId("journal-entry-tag-board");
    expect(tag.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(tag);
    expect(onToggle).toHaveBeenCalledWith("board|코스닥");
    rerender(<JournalEntryCard sold periodTrades={[]} patternIndex={new Map()} trade={trade} reading={undefined} status="ready" requested afterCost activeKey={null} onRequest={vi.fn()} onRetry={vi.fn()} onToggle={onToggle} />);
    expect(screen.getByTestId("journal-entry-state").textContent).toContain("맞는 진입 자리가 없습니다");
  });

  it("진입 자리 카드의 호가 벽 표시는 벽 대응 판정과 같은 1~3호가만 본다", () => {
    const pattern = data("ready");
    const trade = TRADES[0]!;
    const base = pattern.readings.get(trade.id)!;
    const levels = (start: number, step: number): [number, number][] => Array.from({ length: 10 }, (_, k) => [start + step * k, k === 4 ? 1_000 : 100]);
    const context = { ...base.context, book: { state: "measured" as const, askTotal: 1_900, bidTotal: 1_900, asks: levels(70_100, 100), bids: levels(70_000, -100), snapshotAgeMs: 500 } };
    const reading = { context, bins: classifyEntry(context) };
    expect(reading.bins.get("wall")).toBe("벽 없음");
    render(<JournalEntryCard sold periodTrades={[]} patternIndex={new Map()} trade={trade} reading={reading} status="ready" requested afterCost activeKey={null} onRequest={vi.fn()} onRetry={vi.fn()} onToggle={vi.fn()} />);
    expect(screen.getByTestId("journal-entry-book").querySelectorAll("[data-wall]")).toHaveLength(0);
    expect(screen.getByTestId("journal-entry-axis-book").textContent).toContain("호가비 (매도÷매수)");
  });

  it("진입 자리 카드는 원 단위를 한 번만 붙이고, 수정주가가 어긋난 날의 시가·전일 종가는 분차트 가격선에 올리지 않는다", () => {
    const pattern = data("ready");
    const trade = TRADES[0]!;
    const base = pattern.readings.get(trade.id)!.context;
    const context: EntryContext = {
      ...base,
      daily: { ...base.daily, state: "price_basis_mismatch", dayOpen: 35_000, prevClose: 34_500 },
      intraday: { state: "measured", source: "collected", highToEntry: 71_000, lowToEntry: 69_000, vwapToEntry: 70_000, valueWonToEntry: 30_000_000 },
      flow: { state: "measured", source: "collected", programNetWonToEntry: 5_000, programNetWonLast10m: -250_000_000, programNetWonPrev30m: 0, programNetWonDay: null, valueWonDay: null },
    };
    const reading = { context, bins: classifyEntry(context) };
    render(<JournalEntryCard sold periodTrades={[]} patternIndex={new Map()} trade={trade} reading={reading} status="ready" requested afterCost activeKey={null} onRequest={vi.fn()} onRetry={vi.fn()} onToggle={vi.fn()} />);
    const intra = screen.getByTestId("journal-entry-intra");
    expect(intra.textContent).toContain("VWAP");
    expect(intra.textContent).not.toContain("시가");
    expect(intra.textContent).not.toContain("전일 종가");
    const card = screen.getByTestId("journal-entry-card");
    expect(card.textContent).toContain("+5,000원");
    expect(card.textContent).not.toContain("원원");
    expect(card.textContent).toContain("3,000만");
    expect(card.textContent).toContain("−2.5억");
    cleanup();
    const edge: EntryContext = { ...context, intraday: { ...context.intraday, valueWonToEntry: 150_000_000 }, flow: { ...context.flow, programNetWonToEntry: 99_999_999.6 } };
    render(<JournalEntryCard sold periodTrades={[]} patternIndex={new Map()} trade={trade} reading={{ context: edge, bins: classifyEntry(edge) }} status="ready" requested afterCost activeKey={null} onRequest={vi.fn()} onRetry={vi.fn()} onToggle={vi.fn()} />);
    expect(screen.getByTestId("journal-entry-card").textContent).toContain("1.5억");
    expect(screen.getByTestId("journal-entry-card").textContent).toContain("+1.0억");
    expect(screen.getByTestId("journal-entry-card").textContent).not.toContain("10,000만");
    expect(reading.bins.has("vwap")).toBe(false);
  });

  it("데모·불러오는 중에는 표 대신 상태를 적는다", () => {
    const { rerender } = render(<JournalPatternSection periodTrades={TRADES} pattern={data("demo")} filteredListCount={2} onScrollTop={vi.fn()} />);
    expect(screen.getByTestId("journal-pattern-state").textContent).toContain("예시 매매에는 진입 자리 자료가 없습니다");
    rerender(<JournalPatternSection periodTrades={TRADES} pattern={data("loading")} filteredListCount={2} onScrollTop={vi.fn()} />);
    expect(screen.getByTestId("journal-pattern-state").textContent).toContain("계산하는 중");
    expect(screen.queryByTestId("journal-pattern-summary")).toBeNull();
  });
});
