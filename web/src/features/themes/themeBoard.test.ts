import { expect, test } from "vitest";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import { themeRowsOf } from "./themeBoard";

const member = (symbol: string, name: string, changeRate: number) => ({ symbol, name, price: 1_000, changeRate, tradedMillionWon: 100 });
const theme = (id: string, weightedRate: number | null, tradedMillionWon: number, members: HeatmapBoardTheme["members"]): HeatmapBoardTheme => ({
  id,
  name: id,
  summary: { weightedRate, tradedMillionWon, rising: 0, flat: 0, falling: 0, leader: members[0]?.symbol ?? "" },
  members,
  missing: [],
});
const FOUR = [member("1", "가", 1), member("2", "나", 9), member("3", "다", -4), member("4", "라", 5)];

test("오른 테마는 많이 오른 종목부터, 내린 테마는 많이 내린 종목부터 셋을 앞세운다", () => {
  const [up, down] = themeRowsOf([theme("up", 3, 1, FOUR), theme("down", -2, 1, FOUR)], "rate");
  expect(up!.leaders).toBe("나 · 라 · 가");
  expect(down!.leaders).toBe("다 · 가 · 라");
  expect(down!.members.map(({ name }) => name)).toEqual(["나", "라", "가", "다"]);
});

test("등락률순과 거래대금순으로 세우고, 등락률이 없는 테마는 등락률순 맨 뒤에 둔다", () => {
  const themes = [theme("none", null, 50, FOUR), theme("small", 7, 10, FOUR), theme("big", -1, 90, FOUR)];
  expect(themeRowsOf(themes, "rate").map(({ id }) => id)).toEqual(["small", "big", "none"]);
  expect(themeRowsOf(themes, "traded").map(({ id }) => id)).toEqual(["big", "none", "small"]);
});

test("보일 종목이 없는 테마는 뺀다", () => {
  expect(themeRowsOf([theme("empty", null, 0, [])], "rate")).toEqual([]);
});
