import { expect, test } from "vitest";
import { HEALTHY_STATUS, OPS_NOW } from "../../test/opsSample";
import { modelName, storyRowsToday, storySpendingText } from "./storyUse";

test("오늘 쓴 양은 한국 날짜로 가르고 입력과 출력을 더한다", () => {
  const today = (rows: Parameters<typeof storyRowsToday>[0]) => storyRowsToday(rows, OPS_NOW);
  expect(storySpendingText(HEALTHY_STATUS.storyUse, today)).toBe("$0.52 · 181,000토큰 · 9번");
  expect(storySpendingText(HEALTHY_STATUS.storyUse)).toBe("$0.60 · 191,000토큰 · 10번");
  expect(storySpendingText({ state: "unknown" })).toBe("알 수 없음");
});

test("모르는 모델은 이름을 그대로 둔다", () => {
  expect(["claude-haiku-5-5", "claude-sonnet-5-6", "other"].map(modelName)).toEqual(["하이쿠", "소넷", "other"]);
});
