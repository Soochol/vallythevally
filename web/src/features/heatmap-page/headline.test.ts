import { expect, test } from "vitest";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import { headlineOf, themeExtremes } from "./headline";

function theme(name: string, weightedRate: number | null): HeatmapBoardTheme {
  return {
    id: name,
    name,
    members: [],
    missing: [],
    summary: weightedRate === null ? null : { weightedRate, tradedMillionWon: 1, rising: 0, flat: 0, falling: 0, leader: null },
  } as unknown as HeatmapBoardTheme;
}

const sentence = (...themes: HeatmapBoardTheme[]) => headlineOf(themes)?.map((part) => part.text).join("") ?? null;

test("가장 많이 오른 테마와 내린 테마를 한 문장으로 말한다", () => {
  expect(sentence(theme("반도체", -5), theme("전자결제", 16), theme("은행", 0.1))).toBe("전자결제가 가장 많이 올랐고 반도체가 가장 많이 내렸습니다");
  expect(headlineOf([theme("게임", 2), theme("증권", -1)])?.filter((part) => part.side)).toEqual([{ text: "게임", side: "up" }, { text: "증권", side: "down" }]);
});

test("한쪽으로만 움직였거나 테마가 하나면 그대로 말한다", () => {
  expect(sentence(theme("게임", 2), theme("은행", 0))).toBe("내린 테마 없이 게임이 가장 많이 올랐습니다");
  expect(sentence(theme("게임", -2), theme("은행", -1))).toBe("오른 테마 없이 게임이 가장 많이 내렸습니다");
  expect(sentence(theme("게임", 2), theme("은행", null))).toBe("게임이 올랐습니다");
});

test("테마가 하나뿐이면 약한 테마는 없다", () => {
  expect(themeExtremes([theme("게임", 2), theme("은행", null)])).toEqual({ strongest: { name: "게임", rate: 2 }, weakest: null });
  expect(themeExtremes([theme("게임", 2), theme("은행", -1)])?.weakest?.name).toBe("은행");
  expect(themeExtremes([theme("은행", null)])).toBeNull();
});

test("움직인 테마가 없으면 문장을 만들지 않는다", () => {
  expect(sentence()).toBeNull();
  expect(sentence(theme("은행", 0), theme("게임", null))).toBeNull();
});
