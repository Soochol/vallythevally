import { describe, expect, test } from "vitest";
import type { LeadingSector } from "../../api/generated/LeadingSector";
import type { LeadingSectorMember } from "../../api/generated/LeadingSectorMember";
import type { IntradaySector } from "../../api/generated/IntradaySector";
import type { LeadingSectors } from "../../api/generated/LeadingSectors";
import { cardRows, koreanMonthDay, sectorsByNews, shownDay, shownMembers, slippedFromHigh } from "./leadingSectors";

const member = (name: string, changeRate: number, highRate = changeRate, tradedMillionWon = 100): LeadingSectorMember => ({ symbol: name, name, price: 1000, changeRate, highRate, tradedMillionWon });

function sector(name: string, date: string, met: number, tradedMillionWon: number): LeadingSector {
  const star = (order: number) => ({ met: order < met, reason: "이유" });
  return {
    name,
    summary: "소식",
    article: { press: "가나일보", url: "https://news.example/1", date },
    stars: { recent: star(0), settled: star(1), direct: star(2), money: star(3), newMarket: star(4) },
    members: [member("가", 9, 9, tradedMillionWon)],
  };
}

const names = (rows: readonly { readonly name: string }[]) => rows.map((row) => row.name);

describe("shownMembers", () => {
  test("지금 등락률이 높은 순서로 5% 이상인 종목을 다섯까지 보인다", () => {
    expect(names(shownMembers([member("a", 6), member("b", 30), member("c", 7), member("d", 5), member("e", 8), member("f", 9)]))).toEqual(["b", "f", "e", "c", "a"]);
  });

  test("5% 이상이 셋보다 적으면 셋까지만 채운다", () => {
    expect(names(shownMembers([member("a", -2), member("b", 12), member("c", 1), member("d", 0.5)]))).toEqual(["b", "c", "d"]);
  });
});

test("고가가 8% 이상이던 종목의 절반이 지금 5% 아래면 고가에서 밀린 것이다", () => {
  expect(slippedFromHigh([member("a", 4.9, 12), member("b", 11, 12), member("c", 1, 3)])).toBe(true);
  expect(slippedFromHigh([member("a", 4.9, 12), member("b", 11, 12), member("c", 5, 8)])).toBe(false);
  expect(slippedFromHigh([member("a", 1, 3)])).toBe(false);
});

test("그날 나온 소식을 먼저 나누고 별이 많은 순서, 같으면 거래대금이 큰 순서로 놓는다", () => {
  const day = {
    date: "2026-12-29",
    asOf: 1,
    sectors: [sector("작은 별 둘", "2026-12-29", 2, 10), sector("큰 별 둘", "2026-12-29", 2, 90), sector("지난 별 다섯", "2026-12-18", 5, 1), sector("별 넷", "2026-12-29", 4, 1)],
  };
  const { sameDay, earlier } = sectorsByNews(day);
  expect(names(sameDay)).toEqual(["별 넷", "큰 별 둘", "작은 별 둘"]);
  expect(names(earlier)).toEqual(["지난 별 다섯"]);
});

describe("shownDay", () => {
  const rising = (name: string, rate: number, date: string | null): IntradaySector => ({
    name,
    since: 1,
    members: [member("가", rate)],
    reason: date === null ? null : { summary: "소식", press: "가나일보", date, article: { kind: "web", url: "https://news.example/1" } },
  });
  const answer = (settledOn: string | null, intraday: IntradaySector[] | null): LeadingSectors => ({
    today: "2026-12-30",
    isToday: settledOn === "2026-12-30",
    isShownDay: settledOn === "2026-12-30",
    latest: settledOn === null ? null : { date: settledOn, asOf: 1, sectors: [sector("원전", settledOn, 3, 1)] },
    intraday: intraday && { date: "2026-12-30", asOf: 2, sectors: intraday },
  });
  const outline = (day: ReturnType<typeof shownDay>) => day?.groups.map((group) => [group.label, ...group.sectors.map((shown) => `${shown.name}:${shown.news?.label ?? "-"}`)]);

  test("오늘 장중에 오른 섹터가 있으면 지난 분석 대신 평균 상승률 순서로 보인다", () => {
    const day = shownDay(answer("2026-12-29", [rising("로봇", 5, "2026-12-30"), rising("방산", 9, null), rising("반도체", 7, "2026-12-26")]));
    expect([day?.date, day?.isToday, day?.asOf]).toEqual(["2026-12-30", true, 2]);
    expect(outline(day)).toEqual([["장중 주도섹터", "방산:-", "반도체:이어지는 소식(12월 26일)", "로봇:오늘 소식"]]);
  });

  test("장중에 오른 섹터가 없으면 지난 분석을 보이고, 저녁 분석이 나오면 남은 섹터를 아래에 둔다", () => {
    expect(outline(shownDay(answer("2026-12-29", null)))).toEqual([["당일 나온 소식", "원전:-"]]);
    expect(outline(shownDay(answer("2026-12-30", [rising("로봇", 5, "2026-12-30")])))).toEqual([["오늘 나온 소식", "원전:-"], ["장중에 오른 섹터", "로봇:오늘 소식"]]);
    expect(shownDay(answer(null, null))).toBeNull();
  });
});

test("섹터 칸은 폭에 들어가는 만큼 줄마다 고르게 나눈다", () => {
  expect(cardRows([1, 2, 3, 4, 5, 6], 1100, 250, 8).map((row) => row.length)).toEqual([3, 3]);
  expect(cardRows([1, 2, 3, 4, 5], 790, 250, 8).map((row) => row.length)).toEqual([3, 2]);
  expect(cardRows([1, 2], 200, 250, 8).map((row) => row.length)).toEqual([1, 1]);
});

test("날짜는 월과 일로 적는다", () => {
  expect(koreanMonthDay("2026-01-05")).toBe("1월 5일");
});