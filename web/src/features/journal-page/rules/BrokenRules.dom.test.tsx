// @vitest-environment happy-dom
import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { resetDomAfterEach } from "../../../test/domSetup";
import type { JournalTrade } from "../journalTypes";
import { BrokenRules } from "./BrokenRules";
import type { RuleSpec } from "./ruleModel";
import { resetDemoRules, useJournalRules } from "./useJournalRules";

resetDomAfterEach();
afterEach(resetDemoRules);

const trade = (id: string, code: string, name: string, net: number, entryMin: number, extra: Partial<JournalTrade> = {}) =>
  ({
    id, code, name, venue: "krx", entryDay: "2026-07-20", exitDay: "2026-07-20", entryMin, exitMin: entryMin + 10, qty: 1,
    entryOrd: entryMin, exitOrd: entryMin + 10, gross: net, net, cost: 0, styleIdx: 0, buys: [], sells: [], defaultTags: [], defaultMemo: "", ...extra,
  }) as unknown as JournalTrade;

const loss = trade("a", "005930", "삼성전자", -50_000, 540);
const again = trade("b", "000660", "SK하이닉스", -30_000, 560);

function show(picked: JournalTrade, specs: readonly RuleSpec[]) {
  const { result } = renderHook(() => useJournalRules(true));
  act(() => specs.forEach((spec) => result.current.add(spec)));
  render(<BrokenRules trade={picked} allTrades={[loss, again]} held={[]} notes={{}} patterns={new Map()} afterCost demo today="2026-07-20" />);
  return screen.queryByTestId("journal-broken-rules")?.textContent;
}

describe("매매마다 어긴 규칙", () => {
  it("같은 날의 매매를 이어 보고 어긴 규칙과 지켰을 때의 차이를 적는다", () => {
    expect(show(again, [{ kind: "cool", minutes: 30 }, { kind: "daily_count", count: 1 }, { kind: "tags", tags: ["추격매수"] }]))
      .toBe("어긴 규칙 잃으면 30분 쉬기, 하루에 1번까지만 사기 지켰다면 +3만");
  });

  it("어긴 규칙이 없으면 지켰다고 적고, 규칙이 없으면 아무것도 적지 않는다", () => {
    expect(show(loss, [{ kind: "cool", minutes: 30 }])).toBe("규칙을 모두 지켰습니다");
    resetDemoRules();
    expect(show(loss, [])).toBeUndefined();
  });

  it("분봉이 없어 확인하지 못한 규칙이 있으면 지켰다고 하지 않는다", () => {
    expect(show(loss, [{ kind: "stop", percent: 1 }])).toBe("자료가 없어 규칙을 모두 확인하지 못했습니다");
  });
});
