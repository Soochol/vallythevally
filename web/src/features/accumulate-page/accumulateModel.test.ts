import { describe, expect, test } from "vitest";
import type { AccumulateRule } from "../../api/generated/AccumulateRule";
import type { AccumulateRun } from "../../api/generated/AccumulateRun";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import { BROKERS } from "../system-settings/brokers";
import {
  orderKindChoices,
  orderKindSupported,
  settleOrderKind,
  buildRulePreview,
  computeMonthDryRunWon,
  computeReturnRate,
  createEmptyDraft,
  draftToRuleInput,
  formatCycle,
  formatNextRunDateTime,
  formatNextRunDay,
  hasAnyOrderReadyAccount,
  isAccountOrderReady,
  parseTimeToMinute,
  pickUpcomingRule,
  validateRuleDraft,
} from "./accumulateModel";

const READY_ACCOUNT: OrdersAccount = {
  keyId: "k1",
  broker: "kiwoom",
  alias: "키움",
  market: true,
  state: "on",
  accountRef: "acc-1",
  accountTail: "12",
};

const OFF_ACCOUNT: OrdersAccount = {
  keyId: "k2",
  broker: "kis",
  alias: "한투",
  market: false,
  state: "off",
  accountRef: null,
  accountTail: "87",
};

const SAMPLE_RULE: AccumulateRule = {
  id: "r1",
  code: "005930",
  symbolName: "삼성전자",
  accountRef: "acc-1",
  mode: "dry_run",
  basis: "amount",
  amountWon: 100_000,
  quantity: 1,
  carryEnabled: true,
  carryWon: 12_350,
  cycle: "weekly",
  weekdays: ["fri", "mon"],
  monthDay: null,
  atMinute: 545,
  orderKind: "market",
  priceCapWon: 60_000,
  enabled: true,
  totalQuantity: 10,
  totalCostWon: 550_000,
  nextRunAt: Math.floor(Date.parse("2026-11-30T09:05:00+09:00") / 1000),
  createdAt: 1700000000,
  updatedAt: 1700000000,
};

describe("일정과 다음 실행 문구", () => {
  test("매일·매주·매월 주기 문구를 정렬된 요일과 시각으로 만든다", () => {
    expect(formatCycle({ cycle: "daily", weekdays: [], monthDay: null, atMinute: 545 })).toBe("매 영업일 09:05");
    expect(formatCycle({ cycle: "weekly", weekdays: ["fri", "mon", "wed"], monthDay: null, atMinute: 600 })).toBe("매주 월·수·금 10:00");
    expect(formatCycle({ cycle: "monthly", weekdays: [], monthDay: 15, atMinute: 915 })).toBe("매월 15일 15:15");
    expect(formatCycle({ cycle: "monthly", weekdays: [], monthDay: null, atMinute: 545 })).toBe("매월 말일 09:05");
  });

  test("다음 실행 예정 문구가 일시정지·없음·정상 시각을 구분한다", () => {
    const ts = Math.floor(Date.parse("2026-11-30T09:05:00+09:00") / 1000);
    expect(formatNextRunDateTime(ts, false)).toBe("11/30(월) 09:05");
    expect(formatNextRunDateTime(ts, true)).toBe("일시정지 중");
    expect(formatNextRunDateTime(null, false)).toBe("없음");
    expect(formatNextRunDay(ts, true, false)).toBe("11/30(월)");
    expect(formatNextRunDay(ts, false, false)).toBe("—");
    expect(formatNextRunDay(ts, true, true)).toBe("—");
  });

  test("활성 규칙 중 가장 이른 다음 실행 규칙을 고른다", () => {
    const later: AccumulateRule = {
      ...SAMPLE_RULE,
      id: "r2",
      nextRunAt: Math.floor(Date.parse("2026-12-01T09:05:00+09:00") / 1000),
    };
    const disabledEarlier: AccumulateRule = {
      ...SAMPLE_RULE,
      id: "r3",
      enabled: false,
      nextRunAt: Math.floor(Date.parse("2026-11-29T09:05:00+09:00") / 1000),
    };
    expect(pickUpcomingRule([later, disabledEarlier, SAMPLE_RULE])?.id).toBe("r1");
  });
});

describe("수익률과 이번 달 모의 실행 합계", () => {
  test("누적 수량과 현재가로 평단과 수익률을 계산한다", () => {
    expect(computeReturnRate(0, 0, 58_000)).toEqual({ avgWon: null, returnPct: null });
    expect(computeReturnRate(10, 550_000, null)).toEqual({ avgWon: 55_000, returnPct: null });
    const positive = computeReturnRate(10, 500_000, 55_000);
    expect(positive.avgWon).toBe(50_000);
    expect(positive.returnPct).toBeCloseTo(10, 5);
    const negative = computeReturnRate(10, 500_000, 45_000);
    expect(negative.returnPct).toBeCloseTo(-10, 5);
  });

  test("이번 달 모의 실행 합계는 예정 실행만 더하고 수동 미리 보기는 제외한다", () => {
    const baseRun: AccumulateRun = {
      id: 1,
      ruleId: "r1",
      tradingDay: "2026-11-27",
      trigger: "scheduled",
      outcome: "dry_run",
      reason: null,
      code: "005930",
      symbolName: "삼성전자",
      accountRef: "acc-1",
      quantity: 2,
      priceWon: 50_000,
      amountWon: 100_000,
      filledQuantity: 0,
      filledAmountWon: 0,
      commandId: null,
      notified: false,
      createdAt: 1700000000,
      updatedAt: 1700000000,
    };
    const runs: AccumulateRun[] = [
      baseRun,
      { ...baseRun, id: 2, trigger: "manual", amountWon: 999_000 },
      { ...baseRun, id: 3, tradingDay: "2026-10-30", amountWon: 200_000 },
      { ...baseRun, id: 4, outcome: "filled", amountWon: 300_000 },
    ];
    expect(computeMonthDryRunWon(runs, Date.parse("2026-11-30T10:00:00+09:00"))).toBe(100_000);
  });
});

describe("입력 검증과 미리 보기", () => {
  test("금액·수량·요일·시각·상한가 경계를 검증한다", () => {
    const base = { ...createEmptyDraft([READY_ACCOUNT]), code: "005930", symbolName: "삼성전자" };
    expect(validateRuleDraft(base)).toBeNull();
    expect(validateRuleDraft({ ...base, code: "" })).toContain("종목");
    expect(validateRuleDraft({ ...base, accountRef: "" })).toContain("계좌");
    expect(validateRuleDraft({ ...base, amountWon: 999 })).toContain("1,000원");
    expect(validateRuleDraft({ ...base, basis: "quantity", quantity: 0 })).toContain("1주");
    expect(validateRuleDraft({ ...base, cycle: "weekly", weekdays: [] })).toContain("요일");
    expect(validateRuleDraft({ ...base, timeText: "09:04" })).toContain("09:05~15:15");
    expect(validateRuleDraft({ ...base, timeText: "15:16" })).toContain("09:05~15:15");
    expect(validateRuleDraft({ ...base, priceCapText: "0" })).toContain("상한가");
    expect(validateRuleDraft({ ...base, priceCapText: "60000" })).toBeNull();
    expect(parseTimeToMinute("09:05")).toBe(545);
    expect(parseTimeToMinute("15:15")).toBe(915);
  });

  test("계좌 준비 상태와 미리 보기 문구, API 변환을 확인한다", () => {
    expect(isAccountOrderReady(READY_ACCOUNT)).toBe(true);
    expect(isAccountOrderReady(OFF_ACCOUNT)).toBe(false);
    expect(hasAnyOrderReadyAccount([OFF_ACCOUNT])).toBe(false);
    expect(hasAnyOrderReadyAccount([OFF_ACCOUNT, READY_ACCOUNT])).toBe(true);

    const draft = { ...createEmptyDraft([READY_ACCOUNT]), code: "005930", symbolName: "삼성전자" };
    expect(buildRulePreview(draft, 50_000)).toBe("매주 월 09:05에 삼성전자를 100,000원(지금 가격으로 약 2주)씩 시장가로 사는 것으로 모의 기록합니다.");
    const input = draftToRuleInput(draft, { includeMode: true, confirmLive: false });
    expect(input.mode).toBe("dry_run");
    expect(input.atMinute).toBe(545);
    expect(input.confirmLive).toBe(false);
  });
});

describe("호가 방식은 계좌 기능 집합으로 거른다", () => {
  const full = BROKERS.kiwoom.trading;
  const limitOnly: TradingCapabilities = { ...full, prices: ["limit"] };

  test("모든 방식을 지원하면 셋 다 보이고 바꾸지 않는다", () => {
    expect(orderKindChoices(full, "market").map((choice) => choice.kind)).toEqual(["market", "limit_current", "best_limit"]);
    expect(settleOrderKind(full, "best_limit", "kiwoom")).toEqual({ kind: "best_limit", notice: null });
  });

  test("지정가만 지원하면 시장가·최유리는 숨기고 고른 방식은 증권사 이름 없이 현재가 지정가로 바꿔 알린다", () => {
    expect(orderKindChoices(limitOnly, "limit_current")).toEqual([{ kind: "limit_current", supported: true }]);
    expect(settleOrderKind(limitOnly, "best_limit", "kis")).toEqual({ kind: "limit_current", notice: "이 계좌는 최유리 지정가를 지원하지 않아 현재가 지정가로 바꿨습니다" });
    expect(settleOrderKind(limitOnly, "market", "kis").notice).toBe("이 계좌는 시장가를 지원하지 않아 현재가 지정가로 바꿨습니다");
    expect(settleOrderKind(limitOnly, "market", "kiwoom").notice).toBe("이 계좌는 시장가를 지원하지 않아 현재가 지정가로 바꿨습니다");
  });

  test("저장된 규칙이 집합 밖이면 그 방식을 지원 안 함으로 남겨 보여 준다", () => {
    expect(orderKindChoices(limitOnly, "market")).toEqual([
      { kind: "market", supported: false },
      { kind: "limit_current", supported: true },
    ]);
    expect(orderKindSupported(limitOnly, "market")).toBe(false);
  });
});
