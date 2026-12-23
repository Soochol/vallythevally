// @vitest-environment happy-dom
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchBarsPage, fetchJumpPage } from "../../../api/bars";
import { resetDomAfterEach } from "../../../test/domSetup";
import type { JournalTrade } from "../journalTypes";
import { JournalRulesSection } from "./JournalRulesSection";
import { resetDemoRules, useJournalRules } from "./useJournalRules";
import type { RuleSpec } from "./ruleModel";

vi.mock("../../../api/bars", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchBarsPage: vi.fn(),
  fetchJumpPage: vi.fn(),
}));

resetDomAfterEach();
afterEach(() => {
  resetDemoRules();
  vi.mocked(fetchBarsPage).mockReset();
  vi.mocked(fetchJumpPage).mockReset();
});

const trade = (id: string, code: string, day: string, tags: readonly string[] = []) =>
  ({ id, code, name: code, venue: "krx", entryDay: day, exitDay: day, entryMin: 600, exitMin: 610, entryOrd: Number(day.replaceAll("-", "")), exitOrd: Number(day.replaceAll("-", "")), gross: -1000, net: -1000, cost: 0, qty: 1, styleIdx: 0, entrySlot: 3, buys: [], sells: [], defaultTags: tags, defaultMemo: "" }) as unknown as JournalTrade;

function renderWithRules(trades: readonly JournalTrade[], specs: readonly RuleSpec[]) {
  const { result } = renderHook(() => useJournalRules(false));
  act(() => {
    for (const spec of specs) result.current.add(spec);
  });
  render(<JournalRulesSection trades={trades} periodTradeCount={trades.length} notes={{}} patterns={new Map()} afterCost demo={false} today="2026-12-23" onClearFilters={() => undefined} />);
}

describe("분봉이 없는 매매 안내", () => {
  it("상한을 넘었어도 다른 규칙이 뺀 매매는 실제 손익으로 둔 수에 넣지 않는다", async () => {
    vi.mocked(fetchBarsPage).mockResolvedValue({ bars: [], nextBefore: null } as never);
    vi.mocked(fetchJumpPage).mockResolvedValue({ bars: [], nextBefore: null } as never);
    const trades = Array.from({ length: 130 }, (_, index) =>
      trade(`t${index}`, "005930", new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10), index < 10 ? ["x"] : []));
    renderWithRules(trades, [{ kind: "tag", tag: "x" }, { kind: "stop", percent: 1 }]);
    await waitFor(() => expect(screen.getByTestId("journal-rule-missing").textContent).toContain("120건"), { timeout: 10_000 });
    expect(screen.queryByTestId("journal-rule-capped")).toBeNull();
  }, 20_000);

  it("봉 받기에 실패하면 계산 중에 머물지 않고 받은 매매의 결과와 남은 건수를 알린다", async () => {
    vi.mocked(fetchJumpPage).mockImplementation(async (query) => {
      if (query.symbol === "000660") throw new Error("down");
      return { bars: [], nextBefore: null } as never;
    });
    renderWithRules([trade("a", "005930", "2026-07-20"), trade("b", "000660", "2026-07-20")], [{ kind: "stop", percent: 1 }]);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("1건"), { timeout: 10_000 });
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("계산 중입니다");
    expect(document.body.textContent).not.toContain("분봉을 받아 계산하고 있습니다");
  }, 20_000);
});
