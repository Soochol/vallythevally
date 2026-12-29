// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { buildRoundTrips, generateDemoTrades } from "./journalEngine";
import { useJournalStore } from "./journalStore";
import { EMPTY_FILTERS, type JournalTrade } from "./journalTypes";
import { JournalWhereSection } from "./JournalWhereSection";

const TWO_TRADES: readonly JournalTrade[] = buildRoundTrips([
  {
    day: "2026-11-27",
    executions: [
      { orderNo: "B1", code: "005930", name: "삼성전자", side: "buy", quantity: 20, price: 70_000, time: "09:05:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
      { orderNo: "S1", code: "005930", name: "삼성전자", side: "sell", quantity: 20, price: 72_000, time: "09:22:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
      { orderNo: "B2", code: "000660", name: "SK하이닉스", side: "buy", quantity: 10, price: 200_000, time: "11:45:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
      { orderNo: "B3", code: "000660", name: "SK하이닉스", side: "buy", quantity: 10, price: 198_000, time: "12:02:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
      { orderNo: "S2", code: "000660", name: "SK하이닉스", side: "sell", quantity: 20, price: 195_000, time: "12:35:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
    ],
  },
]);

beforeEach(() => {
  installDomShims();
  useJournalStore.setState({
    filters: EMPTY_FILTERS,
    afterCost: true,
    notes: {},
  });
});

resetDomAfterEach();

describe("JournalWhereSection", () => {
  it("표본이 8건 미만이면 진입방식 기본 그래프를 분포 스트립으로 자동 전환하고, 제외된 그래프 탭은 제공하지 않는다", () => {
    render(
      <JournalWhereSection
        receiving={false}
        periodTrades={TWO_TRADES}
        patternIndex={new Map()}
        filteredListCount={TWO_TRADES.length}
        onScrollTop={vi.fn()}
        hitHost={null}
        hits={null}
      />,
    );

    expect(screen.getByTestId("journal-chart-ribbon")).toBeTruthy();
    expect(screen.getByTestId("journal-chart-strip")).toBeTruthy();
    expect(screen.queryByTestId("journal-chart-quad")).toBeNull();
    expect(screen.getByTestId("journal-where-style-auto-note")).toBeTruthy();
    expect(screen.getByTestId("journal-chart-mirror")).toBeTruthy();
    expect(screen.getByTestId("journal-where-tags-card")).toBeTruthy();
    expect(screen.queryByTestId("journal-where-symbols-card")).toBeNull();

    expect(screen.queryByRole("button", { name: /시계/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /게이지/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /불릿/ })).toBeNull();
  });

  it("표본이 8건 이상이면 진입방식 기본 그래프를 기대값 지도로 표시하고 탭 전환과 툴팁·필터 연동이 동작한다", () => {
    const richTrades = generateDemoTrades("2026-11-27").slice(0, 12);
    render(
      <JournalWhereSection
        receiving={false}
        periodTrades={richTrades}
        patternIndex={new Map()}
        filteredListCount={richTrades.length}
        onScrollTop={vi.fn()}
        hitHost={null}
        hits={null}
      />,
    );

    expect(screen.getByTestId("journal-chart-quad")).toBeTruthy();
    expect(screen.queryByTestId("journal-where-style-auto-note")).toBeNull();

    const timeCard = screen.getByTestId("journal-where-time-card");
    fireEvent.click(within(timeCard).getByRole("button", { name: "산 시각과 판 시각" }));
    expect(screen.getByTestId("journal-chart-matrix")).toBeTruthy();

    const styleCard = screen.getByTestId("journal-where-style-card");
    fireEvent.click(within(styleCard).getByRole("button", { name: "한 건씩" }));
    expect(screen.getByTestId("journal-chart-strip")).toBeTruthy();

    const holdCard = screen.getByTestId("journal-where-hold-card");
    fireEvent.click(within(holdCard).getByRole("button", { name: "한 건씩" }));
    expect(screen.getByTestId("journal-chart-scatter")).toBeTruthy();

    fireEvent.click(screen.getByTestId("journal-style-card-0"));
    expect(useJournalStore.getState().filters.style).toBe(0);
    fireEvent.click(screen.getByTestId("journal-style-card-0"));
    expect(useJournalStore.getState().filters.style).toBeNull();
  });

  it("리본 세션 호버 시 툴팁을 보이고 클릭 시 시간대·매트릭스·보유 필터를 토글한다", () => {
    render(
      <JournalWhereSection
        receiving={false}
        periodTrades={TWO_TRADES}
        patternIndex={new Map()}
        filteredListCount={TWO_TRADES.length}
        onScrollTop={vi.fn()}
        hitHost={null}
        hits={null}
      />,
    );

    const slot1 = screen.getByTestId("journal-ribbon-slot-1");
    fireEvent.mouseEnter(slot1, { clientX: 200, clientY: 200 });
    expect(screen.getByTestId("journal-where-tooltip").textContent).toContain("장초반");

    fireEvent.mouseLeave(screen.getByTestId("journal-chart-ribbon"));
    expect(screen.queryByTestId("journal-where-tooltip")).toBeNull();

    fireEvent.click(slot1);
    expect(useJournalStore.getState().filters.slot).toBe(1);

    fireEvent.click(screen.getByTestId("journal-mirror-hold-1"));
    expect(useJournalStore.getState().filters.hold).toBe(1);
  });
});
