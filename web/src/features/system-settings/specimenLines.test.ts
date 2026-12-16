import { expect, test } from "vitest";
import { DENSITY_SCALE, pairRowHeightPx } from "../../persist/density";
import { ladderLineCaption, listLineCaption, renderedLineCount, SPECIMEN_FRAME_PX, visibleLineCount } from "./specimenLines";

test("보이는 줄 수는 견본 칸 높이를 줄 높이로 나눈 몫의 내림이다", () => {
  expect(visibleLineCount(16)).toBe(12);
  expect(visibleLineCount(21)).toBe(9);
  expect(visibleLineCount(32)).toBe(6);
  expect(visibleLineCount(SPECIMEN_FRAME_PX)).toBe(1);
});

test("관심종목 글은 두 줄 행 높이로 센 줄 수를 적는다", () => {
  const captions = DENSITY_SCALE.map((spec) => listLineCaption(pairRowHeightPx(spec.value)));
  expect(captions).toEqual(["이 높이에 4줄", "이 높이에 4줄", "이 높이에 4줄", "이 높이에 3줄", "이 높이에 3줄", "이 높이에 3줄", "이 높이에 3줄"]);
});

test("10호가 글은 10줄이 다 들어가면 모두 보임이고 아니면 줄 수다", () => {
  expect(ladderLineCaption(16)).toBe("10줄 모두 보임");
  expect(ladderLineCaption(19)).toBe("10줄 모두 보임");
  expect(ladderLineCaption(21)).toBe("이 높이에 9줄");
  expect(ladderLineCaption(32)).toBe("이 높이에 6줄");
});

test("그리는 줄 수는 칸을 채울 만큼이고 견본 종목 수를 넘지 않는다", () => {
  expect(renderedLineCount(46, 10)).toBe(5);
  expect(renderedLineCount(40, 3)).toBe(3);
});
