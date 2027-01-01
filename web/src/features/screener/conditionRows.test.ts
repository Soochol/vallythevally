import { expect, test } from "vitest";
import type { Condition } from "../../api/generated/Condition";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerFunnel } from "../../api/generated/ScreenerFunnel";
import type { ScreenerNearRow } from "../../api/generated/ScreenerNearRow";
import { draftOf } from "../screen-dialog/screenForm";
import { rowCounts } from "./conditionRowModel";
import { conditionSentence, conditionWords, mainNumber, withNumber } from "./conditionWords";
import { dayShape } from "./DayPicture";
import { nearCount, nearText } from "./NearMisses";
import { clauseNumbers, withoutConditions } from "./offConditions";
import { pictureColumnWidth } from "./pictureWidth";

const high = (n: number): Condition => ({ kind: "new_high", period: "D", recentBars: 1, field: "high", n });
const screenOf = (conditions: Condition[], orWithPrevious?: number[]): Screen => ({ id: "s", name: "s", markets: [], exclude: [], conditions, ...(orWithPrevious ? { orWithPrevious } : {}) });
const near = (over: Partial<ScreenerNearRow> = {}): ScreenerNearRow => ({ symbol: "005930", name: "삼성전자", close: 9_500, changeRate: 2.5, latestBarDate: "2026-12-18", tradedMillionWon: 45_000, ...over });

test.each<[Condition, string]>([
  [high(60), "고가가 60일 신고가"],
  [{ kind: "value_range", period: "D", recentBars: 1, field: "traded_value", min: 50_000_000_000, max: null }, "거래대금 500억 이상"],
  [{ kind: "change", period: "D", recentBars: 1, back: 1, minPct: 3, maxPct: null }, "등락률 3% 이상"],
  [{ kind: "rank", by: "traded_value", within: 50 }, "거래대금 순위 50위 안"],
])("조건을 짧은 한 문장으로 적는다: %#", (condition, sentence) => {
  const line = draftOf(screenOf([condition])).conditions[0]!;
  expect(conditionSentence(conditionWords(line))).toBe(sentence);
});

test("문장 속 숫자를 바꾸면 그 칸만 바뀐다", () => {
  const line = draftOf(screenOf([high(60)])).conditions[0]!;
  const words = conditionWords(line);
  expect(mainNumber(words)).toEqual({ field: "n", value: "60", unit: "일" });
  expect(withNumber(line, "n", "120")).toEqual({ ...line, n: "120" });
});

test("조건을 끄면 또는 묶음의 나머지는 그대로 묶여 있다", () => {
  const screen = screenOf([high(20), high(60), high(120), high(240)], [1, 2]);
  expect(clauseNumbers(screen)).toEqual([0, 0, 0, 1]);
  expect(withoutConditions(screen, new Set([0]))).toMatchObject({ conditions: [high(60), high(120), high(240)], orWithPrevious: [1] });
  const split = withoutConditions(screen, new Set([1, 2]));
  expect(split.conditions).toEqual([high(20), high(240)]);
  expect(split.orWithPrevious).toBeUndefined();
  expect(withoutConditions(screen, new Set())).toBe(screen);
});

const funnel: ScreenerFunnel = {
  steps: [
    { first: 0, last: 0, count: 300, without: 40, near: [near()] },
    { first: 1, last: 1, count: 12, without: 300, near: [] },
  ],
};

test("줄마다 그 조건까지 남은 수를 적고 마지막 줄은 목록의 수와 같다", () => {
  const draft = draftOf(screenOf([high(20), high(60)]));
  const [first, second] = draft.conditions;
  expect(rowCounts(draft, [], funnel, 13).get(first!.key)).toEqual({ reached: 300, without: 40 });
  expect(rowCounts(draft, [], funnel, 13).get(second!.key)).toEqual({ reached: 13, without: 300 });
  expect(rowCounts(draft, [first!.key], funnel, 13).get(second!.key)).toEqual({ reached: 13, without: null });
  expect(nearCount(funnel)).toBe(28 + 288);
});

test("모자란 종목은 지금 값과 기준을 함께 적는다", () => {
  expect(nearText({ row: near(), condition: high(60) }, { level: 10_000 })).toEqual({ value: "−5.00%", need: "기준 10,000" });
  expect(nearText({ row: near(), condition: { kind: "change", period: "D", recentBars: 1, back: 1, minPct: 3, maxPct: null } }, null)).toEqual({ value: "+2.50%", need: "기준 3% 이상" });
  expect(nearText({ row: near(), condition: { kind: "value_range", period: "D", recentBars: 1, field: "traded_value", min: 50_000_000_000, max: null } }, null)).toEqual({ value: "450억", need: "기준 500억 이상" });
});

test("그림의 끝점은 지금 가격이고 새 날이면 하루를 밀어 넣는다", () => {
  const line = { symbol: "005930", day: "2026-12-18", lastDay: "2026-12-17", closes: [100, 110, 120], tradedMillionWon: [1, 2, 3], level: null };
  const row = { symbol: "005930", day: "2026-12-18", close: 130, changeRate: 1, tradedMillionWon: 4 };
  expect(dayShape(line, row)?.path).toBe("M0 26L50 14.5L100 3");
  expect(dayShape({ ...line, lastDay: "2026-12-18" }, { ...row, close: 110 })?.path).toBe("M0 26L50 3L100 3");
  expect(dayShape({ ...line, closes: [100], tradedMillionWon: [1] }, row)).toBeNull();
});

test("조건검색 그림은 최소 너비 창에도 들어가고 종목명 66px이 남지 않으면 빠진다", () => {
  expect(pictureColumnWidth(274, 146)).toBe(61);
  expect(pictureColumnWidth(272, 146)).toBe(60);
  expect(pictureColumnWidth(271, 146)).toBeNull();
});

test("그림 칸은 창을 넓혀도 80px에서 멈춘다", () => {
  expect(pictureColumnWidth(312, 146)).toBe(80);
  expect(pictureColumnWidth(900, 146)).toBe(80);
});
