import { readFile } from "node:fs/promises";
import { beforeAll, expect, test } from "vitest";
import init, * as script from "../../wasm/script/script.js";
import type { BacktestSource } from "../../api/generated/BacktestSource";
import { locate, periodIn, setPeriod, setStart, startIn } from "./codeText";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
});

function analyzed(source: string) {
  const analysis = script.analyze(source);
  if (!analysis.ok) throw new Error(analysis.diagnostics.map((d) => d.message).join("\n"));
  return { located: locate(source, analysis.source as BacktestSource), start: analysis.strategy.start };
}

const BODY = "buy(when=close > open)\n";

test.each([
  ["작은따옴표 start", `strategy('x', start='2015-01-02')\n${BODY}`],
  ["이스케이프 따옴표와 #가 든 이름", `strategy("a\\"#b", period="1D")\n${BODY}`],
  ["이름 문자열 안의 start=", `strategy("start=\\"2001-01-01\\"", period="1D")\n${BODY}`],
  ["여러 줄 주석", `strategy(\n    "x",  # 이름\n    # start="2015-01-01",\n    period="1W",  # 주기\n)\n${BODY}`],
  ["여러 줄 start와 주석", `strategy(\n    "x",\n    start="2015-01-02",  # 시작\n    period="1W",\n)\n${BODY}`],
  ["끝 쉼표 없는 마지막 start 앞의 주석", `strategy(\n    "x",\n    period="1W",  # 주기\n    # 메모\n    start="2015-01-02"\n)\n${BODY}`],
  ["끝 쉼표 뒤 줄 주석", `strategy(\n    "x",\n    period="1W",  # 주기\n)\n${BODY}`],
  ["삼중따옴표 이름 속 start=", `strategy("""a"b start="2001-01-01" """, start=\'\'\'2015-01-02\'\'\')\n${BODY}`],
])("%s도 시작일을 바꾸고 지운 뒤 그대로 컴파일되며 주석을 남긴다", (_, source) => {
  const before = analyzed(source);
  const set = setStart(before.located, "2021-12-02");
  const after = analyzed(set.source);
  expect(after.start).toBe("2021-12-02");
  expect(startIn(after.located)).toBe("2021-12-02");
  const cleared = setStart(after.located, null);
  const plain = analyzed(cleared.source);
  expect(plain.start).toBeNull();
  expect(startIn(plain.located)).toBeNull();
  for (const comment of source.match(/# [^\n]*/g) ?? []) {
    if (!comment.includes("start=")) expect(cleared.source).toContain(comment);
  }
  expect(startIn(before.located)).toBe(before.start);
});

test("끝 쉼표 뒤에 넣은 start는 그 줄의 주석을 끌고 가지 않는다", () => {
  const source = `strategy(\n    "x",\n    period="1W",  # 주기\n)\n${BODY}`;
  expect(setStart(analyzed(source).located, "2021-12-02").source).toBe(`strategy(\n    "x",\n    period="1W",  # 주기\n    start="2021-12-02",\n)\n${BODY}`);
});

test("끝 쉼표 strategy에 start를 넣은 뒤 주기를 넣어도 쉼표가 겹치지 않고 컴파일된다", () => {
  const source = `strategy(\n    "x",\n)\n${BODY}`;
  const started = analyzed(setStart(analyzed(source).located, "2021-12-02").source);
  const weekly = setPeriod(started.located, "1W");
  const after = analyzed(weekly.source);
  expect(after.start).toBe("2021-12-02");
  expect(periodIn(after.located)).toBe("1W");
  expect(periodIn(weekly)).toBe("1W");
});

test.each([
  ['buy(when=close > tf("5m", close))', "분봉 `tf`는 차트 지표에서만 씁니다."],
  ['buy(when=close > symbol("000660", close))', "다른 종목의 값은 차트 지표에서만 읽습니다."],
  [`background(close > open, "배경")\n${BODY}`, "차트에만 그리는 기능이라 백테스트에서는 쓸 수 없습니다."],
  [`bar_color(close > open, "색")\n${BODY}`, "차트에만 그리는 기능이라 백테스트에서는 쓸 수 없습니다."],
  [`number(close > open, close, "값")\n${BODY}`, "차트에만 그리는 기능이라 백테스트에서는 쓸 수 없습니다."],
])("백테스트는 %s를 까닭과 함께 거절한다", (source, reason) => {
  expect(() => analyzed(source)).toThrow(reason);
});
