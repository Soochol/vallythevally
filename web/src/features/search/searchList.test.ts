import { expect, test } from "vitest";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { SearchResult } from "../../api/queries";
import { firstSymbolRows, searchList } from "./searchList";

const info = (code: string, name: string): SymbolInfo => ({ code, name, kind: "common", market: "kospi", nxtEnabled: false });
const samsung = info("005930", "삼성전자");
const naver = info("035420", "NAVER");
const none = { watch: [], recent: [] };

test("빈 입력이면 관심종목 다음에 관심종목이 아닌 최근 본 종목을 고를 수 있다", () => {
  expect(searchList("", { watch: [naver], recent: [samsung, naver] }, undefined)).toEqual({
    rows: [
      { info: naver, group: "watch" },
      { info: samsung, group: "recent" },
    ],
    selectable: true,
    empty: true,
  });
});

test("recentFirst 옵션이면 최근 본 종목을 관심종목보다 먼저 놓고 중복은 최근 본 종목에 남긴다", () => {
  const hynix = info("000660", "SK하이닉스");
  expect(searchList("", { watch: [naver, hynix], recent: [samsung, naver] }, undefined, {}, { recentFirst: true })).toEqual({
    rows: [
      { info: samsung, group: "recent" },
      { info: naver, group: "recent" },
      { info: hynix, group: "watch" },
    ],
    selectable: true,
    empty: true,
  });
});

test("처음 화면은 지금 보는 종목을 뺀 최근 본 종목을 8개까지 보인다", () => {
  const recent = Array.from({ length: 10 }, (_, index) => info(String(100000 + index), `종목${index}`));
  const rows = firstSymbolRows({ watch: [naver], recent }, "100000");
  expect(rows).toEqual(recent.slice(1, 9).map((symbol) => ({ info: symbol, group: "recent" })));
});

test("지금 보는 종목 말고 최근 본 종목이 없으면 처음 화면에 관심종목을 보인다", () => {
  expect(firstSymbolRows({ watch: [samsung, naver], recent: [samsung] }, samsung.code)).toEqual([{ info: naver, group: "watch" }]);
});

test("결과의 검색어가 지금 입력과 같으면 고를 수 있다", () => {
  expect(searchList("NAVER", none, { q: "NAVER", filters: {}, rows: [naver] })).toEqual({
    rows: [{ info: naver, group: "result" }],
    selectable: true,
    empty: false,
  });
});

test("디바운스 중이거나 새 결과를 기다리는 동안 남은 이전 결과는 고를 수 없다", () => {
  expect(searchList("NAVER", none, { q: "삼성전자", filters: {}, rows: [samsung] }).selectable).toBe(false);
});

test("아직 결과가 없으면 빈 목록이다", () => {
  expect(searchList("NAVER", { watch: [samsung], recent: [samsung] }, undefined)).toEqual({ rows: [], selectable: false, empty: false });
});

test("같은 검색어라도 이전 시장·종류의 결과는 고를 수 없다", () => {
  const result = { q: "삼", filters: { market: "kospi" }, rows: [samsung] } satisfies SearchResult;
  expect(searchList("삼", none, result, { market: "kosdaq" }).selectable).toBe(false);
  expect(searchList("삼", none, result, { kind: "etf" }).selectable).toBe(false);
  expect(searchList("삼", none, result).selectable).toBe(false);
  expect(searchList("삼", none, result, { market: "kospi" }).selectable).toBe(true);
});
