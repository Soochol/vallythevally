import { expect, test } from "vitest";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { WINDOW_KIND_LIST, WINDOW_KINDS } from "../../layout/kinds";
import { familyWindowRows, looksForSymbol, matchingWindowRows, nextWindowOption } from "./windowRows";

const stock = (name: string, code: string): SymbolInfo => ({ name, code, kind: "common", market: "kosdaq", nxtEnabled: false });
const names = (query: string) => matchingWindowRows(query).map(({ windowKind }) => WINDOW_KINDS[windowKind].name);

test("창 이름과 별칭으로 창을 찾는다", () => {
  expect(names("차트")).toEqual(["차트"]);
  expect(names("호가")).toEqual(["10호가", "호가주문", "호가 미니 그리드", "장전 동시호가"]);
  expect(names("공시")).toEqual(["뉴스"]);
  expect(names("")).toEqual([]);
});

test("두 글자 이하 영문·숫자는 창 이름의 앞과 맞을 때만 창을 찾는다", () => {
  expect(names("SK")).toEqual([]);
  expect(names("OR")).toEqual([]);
  expect(names("10")).toEqual(["10호가"]);
});

test("맞는 창과 나머지 창을 합치면 모든 창이 한 번씩 나온다", () => {
  const matched = matchingWindowRows("차트");
  const kinds = [...matched, ...familyWindowRows(matched)].map(({ windowKind }) => windowKind);
  expect(kinds).toHaveLength(WINDOW_KIND_LIST.length);
  expect(new Set(kinds)).toEqual(new Set(WINDOW_KIND_LIST));
});

test("입력으로 시작하는 종목이 있거나 초성 결과가 있으면 종목을 찾는 중이다", () => {
  expect(looksForSymbol("차", [stock("현대차", "005380"), stock("차바이오텍", "085660")])).toBe(true);
  expect(looksForSymbol("투자", [stock("우리기술투자", "041190")])).toBe(false);
  expect(looksForSymbol("ㅅㅇ", [stock("두산에너빌리티", "034020")])).toBe(true);
  expect(looksForSymbol("ㅅㅇ", [])).toBe(false);
});

test("창 전체 목록에서 좌우는 이웃한 창으로, 상하는 옆 줄의 가장 가까운 창으로 옮긴다", () => {
  const boxes = [
    { left: 0, width: 60, top: 0 }, { left: 70, width: 100, top: 0 },
    { left: 0, width: 40, top: 50 }, { left: 50, width: 40, top: 50 }, { left: 100, width: 60, top: 50 },
  ];
  expect(nextWindowOption(boxes, 1, "ArrowRight")).toBe(2);
  expect(nextWindowOption(boxes, 2, "ArrowLeft")).toBe(1);
  expect(nextWindowOption(boxes, 0, "ArrowLeft")).toBe(0);
  expect(nextWindowOption(boxes, 4, "ArrowRight")).toBe(4);
  expect(nextWindowOption(boxes, 1, "ArrowDown")).toBe(4);
  expect(nextWindowOption(boxes, 4, "ArrowUp")).toBe(1);
  expect(nextWindowOption(boxes, 0, "ArrowUp")).toBe(2);
  expect(nextWindowOption(boxes, 2, "ArrowDown")).toBe(0);
});
