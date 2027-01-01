import { expect, test } from "vitest";
import type { NewsItem } from "../../api/generated/NewsItem";
import { isAboutSymbol, storiesOfDay } from "./newsStories";

const CODE = "054920";
let seq = 0;
const item = (title: string, over: Partial<NewsItem> = {}): NewsItem => {
  seq += 1;
  return { id: String(seq), date: "2026-12-22", time: "09:00:00", seq: String(seq), pressCode: "01", categoryCode: "01", pressName: "합성언론", title, symbols: [CODE], symbolName: "한빛위드", ...over };
};
const MANY = ["1", "2", "3", "4", CODE];

test.each([
  "코스닥 상승률 상위 50종목",
  "1억원 이상 매수체결 상위 20 종목(코스닥)",
  "인기검색 20종목",
  "외국계 순매수,도 상위종목(코스닥) 수량기준",
  "한빛위드(054920) 소폭 상승세 +3.04%",
  "한빛위드(054920)  +9.00%, 가람전자 +6.68%",
  "30일, 외국인 코스닥에서 한빛위드(+7.34%) 등 순매수",
])("순위표와 등락률만 적은 글은 종목 기사가 아니다: %s", (title) => {
  expect(isAboutSymbol(item(title), CODE)).toBe(false);
});

test("제목에 이름이 있거나 종목이 둘까지만 달린 글은 종목 기사다", () => {
  expect(isAboutSymbol(item("한빛위드·가람전자, 암호 전환 협력", { symbols: MANY }), CODE)).toBe(true);
  expect(isAboutSymbol(item("양자컴퓨팅 전환 속도"), CODE)).toBe(true);
  expect(isAboutSymbol(item("조선 3사 수주 총력전", { symbols: MANY }), CODE)).toBe(false);
  expect(isAboutSymbol(item("코스피 1% 하락 마감"), CODE)).toBe(false);
});

test("줄여 쓴 이름과 공시도 종목 기사로 본다", () => {
  expect(isAboutSymbol(item("삼전닉스 동반 하락", { symbols: MANY, symbolName: "SK하이닉스" }), "000660")).toBe(true);
  expect(isAboutSymbol(item("유형자산 취득결정", { symbols: MANY, pressName: "코스피공시" }), CODE)).toBe(true);
});

test("같은 소식은 먼저 나온 기사에 묶고, 다른 소식과 공시는 따로 둔다", () => {
  const first = item("한빛위드, 양자내성암호 웹 암호화 기술 특허 등록");
  const second = item("한빛위드, 양자내성암호 기반 웹 보안 기술 특허 등록");
  const other = item("한빛위드, 배당 확대 검토");
  const filing = item("한빛위드 특허 등록 양자내성암호 웹 암호화 기술", { pressName: "코스닥공시" });
  const stories = storiesOfDay([filing, other, second, first]);
  expect(stories.map(({ head, rest }) => [head.id, rest.map(({ id }) => id)])).toEqual([
    [filing.id, []],
    [other.id, []],
    [first.id, [second.id]],
  ]);
});
