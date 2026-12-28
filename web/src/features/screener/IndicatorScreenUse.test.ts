import { expect, it } from "vitest";
import { sharedNote } from "./IndicatorScreenUse";

it.each([
  [0, 0, null],
  [1, 0, null],
  [0, 1, null],
  [1, 2, "차트 1곳과 조건검색 조건 2개에서 함께 씁니다. 고치면 모두 바뀝니다"],
  [0, 2, "조건검색 조건 2개에서 함께 씁니다. 고치면 모두 바뀝니다"],
  [2, 0, "차트 2곳에서 함께 씁니다. 고치면 모두 바뀝니다"],
])("차트 %i곳과 조건 %i개가 쓰면 실제 수로 알린다", (charts, conditions, said) => {
  expect(sharedNote(charts, conditions)).toBe(said);
});
