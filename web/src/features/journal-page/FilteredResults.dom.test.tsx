// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { FilteredResults } from "./FilteredResults";
import { useJournalStore } from "./journalStore";
import { EMPTY_FILTERS, type JournalTrade } from "./journalTypes";
import { matchTradeFilter } from "./journalEngine";
import { JournalRulesSection } from "./rules/JournalRulesSection";
import { resetDemoRules } from "./rules/useJournalRules";

resetDomAfterEach();
afterEach(() => {
  resetDemoRules();
  useJournalStore.setState({ filters: EMPTY_FILTERS });
});

const trade = (id: string, code: string, net: number) =>
  ({ id, code, name: code, venue: "krx", entryDay: "2026-07-20", exitDay: "2026-07-20", entryMin: 600, exitMin: 610, entryOrd: 1, exitOrd: 2, gross: net, net, cost: 0, qty: 1, styleIdx: 0, entrySlot: 3, buys: [], sells: [], defaultTags: [], defaultMemo: "" }) as unknown as JournalTrade;

describe("고른 매매의 규칙 제안", () => {
  it("규칙을 만든 뒤 남는 조건의 매매로 계산해 규칙 구획과 같은 금액을 보인다", () => {
    const period = [trade("a", "005930", -1_000), trade("b", "000660", -90_000)];
    const filters = { ...EMPTY_FILTERS, sym: "005930", slot: 3 };
    useJournalStore.setState({ filters });
    const picked = period.filter((item) => matchTradeFilter(item, filters, {}, true, new Map()));
    render(<FilteredResults periodTrades={period} filteredTrades={picked} notes={{}} patterns={new Map()} afterCost demo onPick={() => undefined} onShowList={() => undefined} />);
    const offer = screen.getByTestId("journal-rule-offer").querySelector("b")!.textContent;
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "규칙으로 만들기" }));
    });
    const left = period.filter((item) => matchTradeFilter(item, useJournalStore.getState().filters, {}, true, new Map()));
    render(<JournalRulesSection trades={left} periodTradeCount={period.length} notes={{}} patterns={new Map()} afterCost demo today="2026-07-21" onClearFilters={() => undefined} />);
    expect(screen.getByTestId("journal-rule-effect").textContent).toBe(offer);
    expect(offer).toBe("+1,000원");
  });
});
