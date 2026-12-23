import { readFile } from "node:fs/promises";
import { beforeAll, expect, test } from "vitest";
import init, * as script from "../../../wasm/script/script.js";
import { locate } from "../codeText";
import { DEFAULT_SOURCE } from "../defaultSource";
import { ruleSentence, type Rule } from "./ruleSentence";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const read = (source: string) => {
  const analysis = script.analyze(source);
  if (!analysis.ok) throw new Error(analysis.diagnostics[0]?.message);
  return ruleSentence(analysis.summary, locate(source, analysis.source), script.analyze);
};

const textOf = (rule: Rule) => rule.parts.map((part) => (part.kind === "text" ? part.text : `[${part.id}:${part.text}]`)).join("");

test("param()으로 쓴 숫자만 누를 수 있는 조각이 되고 전략 줄은 뺀다", () => {
  const { rules, unplaced } = read(DEFAULT_SOURCE);
  expect(unplaced).toEqual([]);
  expect(rules.map((rule) => rule.head)).toEqual(["매수", "매도(5일선 이탈)", "손절", "익절", "시간 청산", "비용"]);
  expect(textOf(rules[0]!)).toContain("[0:60]봉 고가 최고값");
  expect(textOf(rules[0]!)).toContain("[1:2]");
  expect(textOf(rules[0]!)).toContain("최대 10종목");
  expect(textOf(rules[2]!)).toBe("평균 단가보다 8% 내리면 판다.");
  expect(rules.at(-1)?.aside).toBe(true);
});

test("같은 숫자가 여러 곳에 있어도 그 param이 쓰인 자리만 잡는다", () => {
  const { rules } = read('n = param(8, 2, 20, step=1, label="봉")\nbuy(when=close > sma(close, n), max_positions=8)\nstop_loss(8)\n');
  expect(textOf(rules[0]!)).toContain("[0:8]봉 평균");
  expect(textOf(rules[0]!)).toContain("최대 8종목");
  expect(textOf(rules[1]!)).toBe("평균 단가보다 8% 내리면 판다.");
});

test("문장에 나오지 않는 param은 따로 알려 준다", () => {
  expect(read('n = param(3, 1, 5, step=1, label="안 씀")\nbuy(when=close > open)\n').unplaced).toEqual([0]);
});
