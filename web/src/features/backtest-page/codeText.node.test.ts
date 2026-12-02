import { readFile } from "node:fs/promises";
import { beforeAll, expect, test } from "vitest";
import init, * as script from "../../wasm/script/script.js";
import type { BacktestSource } from "../../api/generated/BacktestSource";
import { locate, setStart, startIn } from "./codeText";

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
