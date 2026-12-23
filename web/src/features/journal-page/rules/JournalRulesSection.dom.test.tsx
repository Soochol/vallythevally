// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetDomAfterEach } from "../../../test/domSetup";
import type { JournalTrade } from "../journalTypes";
import { JournalRulesSection } from "./JournalRulesSection";
import { resetDemoRules, useJournalRules } from "./useJournalRules";
import { act, renderHook } from "@testing-library/react";
import type { RuleSpec } from "./ruleModel";

resetDomAfterEach();
afterEach(() => resetDemoRules());

const trade = (id: string, code: string, name: string, net: number, entryMin: number) =>
  ({
    id, code, name, venue: "krx", entryDay: "2026-07-20", exitDay: "2026-07-20", entryMin, exitMin: entryMin + 10,
    entryOrd: entryMin, exitOrd: entryMin + 10, gross: net, net, cost: 0, styleIdx: 0, buys: [], sells: [], defaultTags: [], defaultMemo: "",
  }) as unknown as JournalTrade;

const trades = [trade("a", "005930", "삼성전자", 3000, 540), trade("b", "000660", "SK하이닉스", -5000, 840)];

function addRule(spec: RuleSpec) {
  const { result } = renderHook(() => useJournalRules(true));
  act(() => {
    result.current.add(spec);
  });
}

function renderSection(props: { periodTradeCount?: number; onClearFilters?: () => void } = {}) {
  return render(
    <JournalRulesSection
      trades={trades}
      periodTradeCount={props.periodTradeCount ?? trades.length}
      notes={{}}
      patterns={new Map()}
      afterCost
      demo
      today="2026-07-20"
      onClearFilters={props.onClearFilters ?? (() => undefined)}
    />,
  );
}

describe("이렇게 했다면", () => {
  it("규칙의 효과와 근거를 보이고 끄면 결과에서 빠지며 지운 것은 되돌린다", () => {
    addRule({ kind: "symbol", code: "000660" });
    renderSection();
    const row = screen.getByTestId("journal-rule");
    expect(screen.getByTestId("journal-rule-result").textContent).toBe("5,000원더 벌었습니다");
    expect(within(row).getByTestId("journal-rule-effect").textContent).toBe("+5,000원");
    expect(row.textContent).toContain("1건을 뺍니다");
    fireEvent.click(within(row).getByRole("switch"));
    expect(screen.getByTestId("journal-rule-result").textContent).not.toContain("5,000원");
    fireEvent.click(within(row).getByRole("button", { name: /규칙 지우기$/ }));
    expect(screen.queryByTestId("journal-rule")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
    expect(screen.getByTestId("journal-rule")).toBeTruthy();
  });

  it("손해를 보는 규칙은 덜 벌었다고 말하고, 걸러 둔 상태면 조건을 지우게 한다", () => {
    addRule({ kind: "symbol", code: "005930" });
    const onClearFilters = vi.fn();
    renderSection({ periodTradeCount: 5, onClearFilters });
    expect(screen.getByTestId("journal-rule-result").textContent).toBe("3,000원덜 벌었습니다");
    fireEvent.click(screen.getByRole("button", { name: "조건 지우고 모두 계산" }));
    expect(onClearFilters).toHaveBeenCalled();
  });
});
