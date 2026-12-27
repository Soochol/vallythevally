import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { Condition } from "../../api/generated/Condition";
import type { PriceCompareBar } from "../../api/generated/PriceCompareBar";
import type { PriceCompareTest } from "../../api/generated/PriceCompareTest";
import type { PriceField } from "../../api/generated/PriceField";
import type { Screen } from "../../api/generated/Screen";
import { conditionSentence } from "../../lib/screener";
import { formatConditionLabel, formatConditionValue } from "../screener/phoneScreenerModel";
import { checkPastDraft, PAST_MINUTE_REASON } from "../screener/pastEligibility";
import { SentenceCondition } from "../screener/SentenceFields";
import { CONDITION_SHORTCUTS, pickCondition, searchConditionChoices, type ShortcutId } from "./conditionPick";
import { errorText } from "./ConditionFields";
import { addCondition, changeKind, checkCondition, type ConditionDraft, draftOf, editCondition, SAME_VALUE_ERROR, type ScreenDraft } from "./screenForm";

type PriceCondition = Extract<Condition, { kind: "price_compare" }>;
type PriceLine = Extract<ConditionDraft, { kind: "price_compare" }>;

const condition = (
  left: PriceField,
  bar: PriceCompareBar,
  right: PriceField,
  compare: PriceCompareTest,
  period: PriceCondition["period"] = "D",
): PriceCondition => ({ kind: "price_compare", period, recentBars: 1, left, bar, right, test: compare });
const screenOf = (...conditions: Condition[]): Screen => ({ id: "s", name: "s", markets: [], exclude: [], conditions });
const lineOf = (saved: Condition): ConditionDraft => draftOf(screenOf(saved)).conditions[0]!;
const fresh = (): PriceLine => changeKind(addCondition(draftOf(null)), 0, "price_compare").conditions[0] as PriceLine;
const errorsOf = (line: ConditionDraft) => {
  const checked = checkCondition(line);
  return checked.ok ? {} : checked.errors;
};
const savedOf = (draft: ScreenDraft) => draft.conditions.map((line) => {
  const checked = checkCondition(line);
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  return checked.condition;
});
const sentenceText = (line: ConditionDraft) =>
  renderToStaticMarkup(createElement(SentenceCondition, { ids: "t", line, index: 0, onChange: () => {}, onPick: () => {} }))
    .replace(/<svg.*?<\/svg>/g, "")
    .replace(/<p [^]*$/, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("주가 비교 문장", () => {
  const same: PriceCompareBar = { kind: "same" };
  const previous: PriceCompareBar = { kind: "previous" };
  const ago: PriceCompareBar = { kind: "ago", bars: 3 };

  test.each<[PriceCondition, string]>([
    [condition("close", same, "open", { kind: "above" }), "종가가 같은 봉 시가보다 높은"],
    [condition("close", same, "open", { kind: "at_least" }), "종가가 같은 봉 시가보다 높거나 같은"],
    [condition("close", same, "low", { kind: "below" }), "종가가 같은 봉 저가보다 낮은"],
    [condition("low", previous, "close", { kind: "at_most" }), "저가가 직전 봉 종가보다 낮거나 같은"],
    [condition("close", ago, "high", { kind: "equal" }), "종가가 3봉 전 고가와 같은"],
    [condition("high", previous, "low", { kind: "equal" }), "고가가 직전 봉 저가와 같은"],
    [condition("open", previous, "close", { kind: "above_by", pct: 3 }), "시가가 직전 봉 종가보다 3% 이상 높은"],
    [condition("open", previous, "open", { kind: "below_by", pct: 2.5 }), "시가가 직전 봉 시가보다 2.5% 이상 낮은"],
  ])("%#: 저장된 조건과 휴대폰 값이 같은 뜻으로 읽힌다", (saved, claim) => {
    expect(conditionSentence(saved)).toBe(`일봉 최근 1봉 이내에 ${claim} 봉이 있다`);
    expect(formatConditionLabel(lineOf(saved))).toBe("주가 비교");
    expect(formatConditionValue(lineOf(saved))).toBe(claim);
    expect(savedOf(draftOf(screenOf(saved)))).toEqual([saved]);
  });

  test("편집 문장은 기본값과 N봉 전·퍼센트를 순서대로 보인다", () => {
    expect(sentenceText(fresh())).toBe("주가 비교 일봉 최근 1 봉 이내에 종가 가 같은 봉 시가 보다 높은 봉이 있다");
    expect(sentenceText(lineOf(condition("close", ago, "open", { kind: "above_by", pct: 5 })))).toBe(
      "주가 비교 일봉 최근 1 봉 이내에 종가 가 3 봉 전 시가 보다 5 % 이상 높은 봉이 있다",
    );
  });

  test.each([[0.00001, "0.00001"], [2.12345, "2.12345"], [1000.5, "1,000.5"]])("휴대폰 값은 %s%%를 반올림하지 않는다", (pct, shown) => {
    expect(formatConditionValue(lineOf(condition("close", same, "open", { kind: "above_by", pct })))).toBe(`종가가 같은 봉 시가보다 ${shown}% 이상 높은`);
  });

  test("직전 봉과 1봉 전은 저장하고 열어도 서로 바뀌지 않는다", () => {
    const pair = [
      condition("close", previous, "close", { kind: "above" }),
      condition("close", { kind: "ago", bars: 1 }, "close", { kind: "above" }),
    ];
    expect(savedOf(draftOf(screenOf(...pair)))).toEqual(pair);
  });
});

describe("주가 비교 검사", () => {
  test("같은 봉의 같은 값, 0 이하의 퍼센트, 0봉 전을 거절한다", () => {
    expect(errorsOf({ ...fresh(), right: "close" })).toEqual({ compare: SAME_VALUE_ERROR });
    expect(errorsOf({ ...fresh(), test: "above_by", pct: "0" })).toEqual({ pct: "0보다 큰 수를 넣으세요" });
    expect(errorsOf({ ...fresh(), bar: "ago", ago: "0" })).toEqual({ ago: "1 이상의 정수를 넣으세요" });
    expect(errorsOf({ ...fresh(), bar: "previous", right: "close" })).toEqual({});
  });

  test("같은 값 오류만 접두어 없이 보인다", () => {
    expect(errorText("price_compare", "compare", SAME_VALUE_ERROR)).toBe("같은 값끼리는 견줄 수 없습니다. 다른 값이나 앞의 봉을 고르세요.");
    expect(errorText("price_compare", "ago", "1 이상의 정수를 넣으세요")).toBe("몇 봉 전: 1 이상의 정수를 넣으세요");
  });

  test("분봉은 앞선 봉과 최근 봉을 더한 수가 보관 봉을 넘으면 막는다", () => {
    const line: PriceLine = { ...fresh(), period: "1m", bar: "ago", ago: "761" };
    expect(errorsOf(line)).toEqual({});
    expect(errorsOf({ ...line, ago: "762" })).toEqual({ ago: "1분봉에서는 761보다 크게 할 수 없습니다" });
    expect(errorsOf({ ...fresh(), period: "1m", bar: "previous", recentBars: "762" })).toEqual({ recentBars: "1분봉에서는 761보다 크게 할 수 없습니다" });
  });

  test("일·주·월봉은 지난 날짜에 실행하고 분봉은 분봉 이유로 막는다", () => {
    for (const period of ["D", "W", "M"] as const) {
      expect(checkPastDraft(draftOf(screenOf(condition("close", { kind: "same" }, "open", { kind: "above" }, period)))).blocks).toEqual([]);
    }
    const minute = draftOf(screenOf(condition("close", { kind: "same" }, "open", { kind: "above" }, "5m")));
    expect(checkPastDraft(minute).blocks.map((block) => block.reason)).toEqual([PAST_MINUTE_REASON]);
  });
});

describe("바로가기", () => {
  const same: PriceCompareBar = { kind: "same" };
  const previous: PriceCompareBar = { kind: "previous" };
  const bull = condition("close", same, "open", { kind: "above" });
  const bear = condition("close", same, "open", { kind: "below" });
  const gapUp = condition("open", previous, "close", { kind: "above_by", pct: 3 });

  test.each<[string, ShortcutId, PriceCondition[]]>([
    ["양봉", "bull", [bull]],
    ["음봉", "bear", [bear]],
    ["장대양봉", "long_bull", [condition("close", same, "open", { kind: "above_by", pct: 5 })]],
    ["도지", "doji", [condition("close", same, "open", { kind: "equal" })]],
    ["갭상승", "gap_up", [gapUp]],
    ["갭하락", "gap_down", [condition("open", previous, "close", { kind: "below_by", pct: 3 })]],
    ["전일 고가 돌파", "previous_high_breakout", [condition("close", previous, "high", { kind: "above" })]],
    ["전일 저가 이탈", "previous_low_breakdown", [condition("close", previous, "low", { kind: "below" })]],
    ["윗꼬리 없는 양봉", "shaved_bull", [condition("close", same, "high", { kind: "equal" }), bull]],
    ["갭상승 뒤 음봉", "gap_up_bear", [gapUp, bear]],
  ])("%s 조건을 일봉 최근 1봉으로 넣는다", (label, shortcut, expected) => {
    const picked = pickCondition(draftOf(null), { add: "5m" }, { shortcut });
    expect(CONDITION_SHORTCUTS.find((held) => held.id === shortcut)?.label).toBe(label);
    expect(picked.ok && savedOf(picked.draft)).toEqual(expected);
  });

  test("다른 종류를 주가 비교로 바꾸면 일봉 최근 1봉에서 시작한다", () => {
    const start = addCondition(draftOf(null), "W");
    const weekly = editCondition(start, { ...start.conditions[0]!, recentBars: "4" });
    const picked = pickCondition(weekly, { replace: 0 }, { kind: "price_compare" });
    expect(picked.ok && savedOf(picked.draft)).toEqual([bull]);
  });

  const filled = (count: number) => Array.from({ length: count }).reduce<ScreenDraft>((draft) => addCondition(draft), draftOf(null));

  test("두 줄 바로가기는 10개를 넘으면 넣지 않는다", () => {
    const two = { shortcut: "gap_up_bear" } as const;
    expect(pickCondition(filled(9), { add: "D" }, two).ok).toBe(false);
    expect(pickCondition(filled(10), { replace: 3 }, two).ok).toBe(false);
    expect(pickCondition(filled(10), { add: "D" }, { kind: "new_low" }).ok).toBe(false);
    const eight = pickCondition(filled(8), { add: "D" }, two);
    expect(eight.ok && eight.draft.conditions).toHaveLength(10);
  });

  test("한 줄을 두 줄로 바꾸면 그 자리에 두 줄이 들어간다", () => {
    const picked = pickCondition(filled(9), { replace: 3 }, { shortcut: "gap_up_bear" });
    if (!picked.ok) throw new Error("들어가야 한다");
    const saved = savedOf(picked.draft);
    expect(saved).toHaveLength(10);
    expect(saved.slice(3, 5)).toEqual([gapUp, bear]);
    expect(saved[5]?.kind).toBe("new_high");
    expect(new Set(picked.draft.conditions.map((line) => line.key)).size).toBe(10);
  });
});

describe("조건 검색", () => {
  const labels = (query: string, options?: { hints: boolean }) => searchConditionChoices(query, options).map((row) => row.label);
  const hidden = ["장대양봉", "도지", "갭상승", "갭하락", "전일 고가 돌파", "전일 저가 이탈", "윗꼬리 없는 양봉", "갭상승 뒤 음봉"];

  test("가격 묶음은 주가 비교·양봉·음봉까지 보이고 나머지 여덟은 숨긴다", () => {
    const price = ["신고가", "신저가", "값 범위", "등락률", "고점·저점 거리", "주가 비교", "양봉", "음봉"];
    expect(searchConditionChoices("").filter((row) => row.group === "가격").map((row) => row.label)).toEqual(price);
    expect(labels("가격")).toEqual(price);
    for (const name of hidden) expect(labels(""), name).not.toContain(name);
  });

  test.each(hidden)("%s 이름으로 치면 첫 줄로 나온다", (name) => {
    expect(labels(name)[0]).toBe(name);
    expect(labels(name.replaceAll(" ", ""), { hints: true })).toContain(name);
  });

  test("이름 일부만 치면 원래 있던 종류가 숨은 이름보다 먼저 나온다", () => {
    expect(labels("돌파")).toEqual(["거래량 기준봉 고가 돌파", "전일 고가 돌파"]);
    expect(labels("돌파", { hints: true })).toEqual(["거래량 기준봉 고가 돌파", "볼린저 밴드", "호가벽 도달", "전일 고가 돌파"]);
  });

  test("양봉을 치면 첫 줄이 양봉이고 휴대폰은 설명글도 찾는다", () => {
    expect(labels("양봉")).toEqual(["양봉", "장대양봉", "윗꼬리 없는 양봉"]);
    expect(labels("끼리 견줌")).toEqual([]);
    expect(labels("끼리 견줌", { hints: true })).toEqual(["주가 비교"]);
  });
});
