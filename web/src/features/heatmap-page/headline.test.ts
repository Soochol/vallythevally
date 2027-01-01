import { expect, test } from "vitest";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import { headlineOf, rateWithoutStrongest } from "./headline";

function theme(name: string, rates: readonly number[], weightedRate: number | null = rates.length === 0 ? null : rates.reduce((sum, rate) => sum + rate, 0) / rates.length): HeatmapBoardTheme {
  return {
    id: name,
    name,
    members: rates.map((changeRate, index) => ({ symbol: `${name}${index}`, name: `${name}${index}`, changeRate, tradedMillionWon: 100 })),
    missing: [],
    summary: weightedRate === null ? null : { weightedRate, tradedMillionWon: 1, rising: 0, flat: 0, falling: 0, leader: null },
  } as unknown as HeatmapBoardTheme;
}

const sentence = (...themes: HeatmapBoardTheme[]) => headlineOf(themes)?.map((part) => part.text).join("") ?? null;

test("한 종목만 오른 테마보다 여러 종목이 함께 오른 테마를 말한다", () => {
  const lonely = theme("양자기술", [30, 1, 1, -1]);
  const together = theme("사이버보안", [6, 5, 4, -1]);
  expect(sentence(lonely, together)).toBe("사이버보안은 4종목 중 3종목이 함께 올랐습니다");
  expect(headlineOf([lonely, together])?.filter((part) => part.side)).toEqual([{ text: "사이버보안", side: "up" }]);
});

test("담긴 종목이 모두 올랐으면 모두 올랐다고 말한다", () => {
  expect(sentence(theme("로봇", [3, 2, 1]))).toBe("로봇은 3종목이 모두 올랐습니다");
});

test("서로 상관없는 종목을 모은 신규상장은 말하지 않는다", () => {
  expect(sentence(theme("신규상장", [30, 20, 10]), theme("로봇", [3, 2, 1]))).toBe("로봇은 3종목이 모두 올랐습니다");
});

test("함께 오른 테마가 없으면 가장 많이 내린 테마를 말한다", () => {
  expect(sentence(theme("게임", [-2, -3, -1]), theme("은행", [-1, 0, 0]))).toBe("게임이 가장 많이 내렸습니다");
  expect(sentence(theme("게임", [2]), theme("은행", [0]))).toBe("게임이 가장 많이 올랐습니다");
});

test("움직인 테마가 없으면 문장을 만들지 않는다", () => {
  expect(sentence()).toBeNull();
  expect(sentence(theme("은행", [0, 0, 0]), theme("게임", []))).toBeNull();
});

test("가장 많이 오른 한 종목을 빼고 거래대금으로 가중한 등락률을 센다", () => {
  expect(rateWithoutStrongest(theme("게임", [30, 2, 4]).members)).toBeCloseTo(3);
  expect(rateWithoutStrongest(theme("게임", [30]).members)).toBeNull();
});
