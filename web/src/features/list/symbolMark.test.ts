import { expect, test } from "vitest";
import { symbolMarkText } from "./SymbolMark";

test("글자 원은 이름에서 글자·숫자만 앞 두 자를 대문자로 쓰고 지수는 지수, 이름을 모르면 비운다", () => {
  expect(symbolMarkText("005930", "삼성전자")).toBe("삼성");
  expect(symbolMarkText("000660", "SK하이닉스")).toBe("SK");
  expect(symbolMarkText("069500", "KODEX 200")).toBe("KO");
  expect(symbolMarkText("035420", "e-편한")).toBe("E편");
  expect(symbolMarkText("005930", "005930")).toBe("");
  expect(symbolMarkText("IDX:KOSPI", "코스피")).toBe("지수");
});

test("종목명 옆과 검색 줄의 작은 글자 원은 첫 글자만 쓴다", () => {
  expect(symbolMarkText("069500", "KODEX 200", "name")).toBe("K");
  expect(symbolMarkText("005930", "삼성전자", "option")).toBe("삼");
  expect(symbolMarkText("000660", "SK하이닉스", "result")).toBe("S");
});
