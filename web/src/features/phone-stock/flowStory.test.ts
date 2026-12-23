import { expect, test } from "vitest";
import { flowLeadOf, flowRidgesOf, yearRangeStoryOf } from "./flowStory";

const lead = (availableCount: number, buyCount: number, sellCount: number) => flowLeadOf({ availableCount, totalCount: 5, buyCount, sellCount });

test("사는 쪽과 파는 쪽 가운데 많은 쪽을 문장으로 말한다", () => {
  expect(lead(5, 4, 1)).toBe("다섯 가운데 넷이 사고 있습니다");
  expect(lead(5, 1, 3)).toBe("다섯 가운데 셋이 팔고 있습니다");
  expect(lead(4, 2, 2)).toBe("자료가 있는 넷 가운데 사는 쪽과 파는 쪽이 같습니다");
  expect(lead(0, 0, 0)).toBe("아직 들어온 수급 자료가 없습니다");
});

test("산 그림은 산 쪽을 위로, 판 쪽을 아래로 그리고 빈 칸은 0에 둔다", () => {
  expect(flowRidgesOf([1, null, -0.5])).toEqual({
    up: "M0 1L0 0.000L1 1.000L2 1.000L2 1Z",
    down: "M0 1L0 1.000L1 1.000L2 1.500L2 1Z",
  });
});

test("52주 가격대에서 가까운 끝을 기준으로 말한다", () => {
  expect(yearRangeStoryOf(200, 100, 176)).toEqual({ percent: 76, lead: "52주 가격대의 위쪽 24%에 있습니다" });
  expect(yearRangeStoryOf(200, 100, 120)?.lead).toBe("52주 가격대의 아래쪽 20%에 있습니다");
  expect(yearRangeStoryOf(200, 100, 230)?.lead).toBe("52주 가격대의 맨 위에 있습니다");
  expect(yearRangeStoryOf(200, 100, 90)?.lead).toBe("52주 가격대의 맨 아래에 있습니다");
  expect(yearRangeStoryOf(100, 100, 100)).toBeNull();
});
