import { expect, test } from "vitest";
import type { AccumulateRunRecord } from "../api/generated/contract/AccumulateRunRecord";
import { ruleFromDraft } from "../features/accumulate-page/PublicAccumulatePage";
import { leaseExpiry, newRuleId, newRuns, runText } from "./accumulate";

const run = (ruleId: string, runDate: string): AccumulateRunRecord => ({ ruleId, runDate, atMs: 1, reply: { type: "skipped", reason: "no_lease" } });

test("새 실행 기록만 알림으로 고르고 첫 조회는 알리지 않는다", () => {
  expect(newRuns(null, [run("rule-a", "20261118")])).toEqual([]);
  expect(newRuns([run("rule-a", "20261118")], [run("rule-a", "20261119"), run("rule-a", "20261118")])).toEqual([run("rule-a", "20261119")]);
  expect(runText({ type: "accepted", orderNo: "0000777", duplicate: false })).toBe("주문 접수 0000777");
  expect(runText({ type: "skipped", reason: "order_switch_off" })).toBe("건너뜀 · 주문 꺼짐");
  expect(runText({ type: "refused", error: { code: "rate_limited", manualActionRequired: false } })).toBe("거절 · rate_limited");
});

test("임대 만료는 초 단위이고 규칙 id는 계약의 형식을 지킨다", () => {
  expect(leaseExpiry(1_000_000, 30)).toBe(Math.floor((1_000_000 + 30 * 86_400_000) / 1000));
  expect(newRuleId(() => 0.5)).toMatch(/^rule-[0-9a-z]{8}$/);
});

test("입력에서 규칙을 만들고 계약 범위 밖은 사람이 읽을 문장으로 막는다", () => {
  const draft = { symbol: "005930", account: "1234567890", basisKind: "amount" as const, basisValue: "100000", cycleKind: "weekly" as const, weekdays: 0b101, monthDay: "1", time: "09:30", orderKind: "limit_current" as const, cap: "80000", days: 30 };
  expect(ruleFromDraft(draft, "rule-00000001", 0)).toEqual({ id: "rule-00000001", target: { broker: "kiwoom", brokerAccount: "1234567890" }, symbol: "005930", basis: { kind: "amount", won: 100000 }, cycle: { kind: "weekly", weekdays: 5 }, atMinute: 570, orderKind: "limit_current", priceCapWon: 80000, expiresAtMs: 30 * 86_400_000 });
  expect(ruleFromDraft({ ...draft, cycleKind: "monthly", monthDay: "last", cap: "" }, "rule-00000001", 0)).toMatchObject({ cycle: { kind: "monthly", day: null }, priceCapWon: null });
  expect(ruleFromDraft({ ...draft, symbol: "5930" }, "rule-00000001", 0)).toBe("종목 코드는 숫자 6자리입니다");
  expect(ruleFromDraft({ ...draft, time: "15:30" }, "rule-00000001", 0)).toBe("실행 시각은 09:05~15:15입니다");
  expect(ruleFromDraft({ ...draft, weekdays: 0 }, "rule-00000001", 0)).toBe("요일을 하나 이상 고르세요");
});
