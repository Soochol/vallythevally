import { expect, test } from "vitest";
import { DEFAULT_OVERVIEW, type OverviewState, fundParams, overviewParams, parseDesktopView } from "./desktopUrl";

const parse = (search: string) => parseDesktopView(new URLSearchParams(search));

test("처음 주소는 기본 조건의 ETF 전체다", () => {
  expect(parse("")).toEqual({ page: "overview", state: DEFAULT_OVERVIEW, startAt: null });
  expect(overviewParams(DEFAULT_OVERVIEW).toString()).toBe("");
});

test("고른 조건은 주소로 쓰고 다시 읽어도 같다", () => {
  const state: OverviewState = { window: "20", stock: "005930", flowWindow: "1", flowScope: "all", flowTheme: "채권", query: "반도체", kind: "passive", sort: "cap" };
  expect(parse(overviewParams(state).toString())).toEqual({ page: "overview", state, startAt: null });
  expect(parse(fundParams("444200", "091160").toString())).toEqual({ page: "fund", code: "444200", compareWith: "091160", startAt: null });
});

test("알 수 없는 값은 기본값으로 읽는다", () => {
  expect(parse("win=7&flow=daily&scope=x&theme=&style=x&sort=top5")).toEqual({ page: "overview", state: DEFAULT_OVERVIEW, startAt: null });
});

test.each([
  ["code=444200&tab=holdings", { page: "fund", code: "444200", compareWith: null, startAt: null }],
  ["code=444200&tab=history", { page: "fund", code: "444200", compareWith: null, startAt: "changes" }],
  ["code=444200&tab=shares", { page: "fund", code: "444200", compareWith: null, startAt: "cash" }],
  ["code=444200&tab=similar", { page: "fund", code: "444200", compareWith: null, startAt: "similar" }],
  ["tab=overlap&basket=444200,091160", { page: "fund", code: "444200", compareWith: "091160", startAt: "similar" }],
  ["tab=overlap&basket=444200,091160,426030&cmp=444200:426030", { page: "fund", code: "444200", compareWith: "426030", startAt: "similar" }],
  ["tab=flows&win=20", { page: "overview", state: { ...DEFAULT_OVERVIEW, flowWindow: "20" }, startAt: "flows" }],
  ["tab=flows", { page: "overview", state: { ...DEFAULT_OVERVIEW, flowWindow: "5" }, startAt: "flows" }],
  ["tab=reverse&stock=005930", { page: "overview", state: { ...DEFAULT_OVERVIEW, stock: "005930" }, startAt: "stock" }],
  ["tab=accumulation&win=20&sel=000660", { page: "overview", state: { ...DEFAULT_OVERVIEW, window: "20", stock: "000660" }, startAt: null }],
  ["tab=overlap", { page: "overview", state: DEFAULT_OVERVIEW, startAt: null }],
])("휴대폰이나 예전 주소 %s도 맞는 자리로 연다", (search, view) => {
  expect(parse(search)).toEqual(view);
});
