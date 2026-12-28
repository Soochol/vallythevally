import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import type { Condition } from "../../api/generated/Condition";
import type { Screen } from "../../api/generated/Screen";
import type { CustomContext } from "../../lib/customCondition";
import { MINUTE_RETENTION } from "../../lib/screener";
import init, * as script from "../../wasm/script/script.js";
import { addCondition, checkCondition, checkDraft, chooseIndicator, chooseOutput, type ConditionDraft, copiedLine, type CustomDraft, draftOf, duplicateCondition, restoredLine } from "./screenForm";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const definitionOf = (source: string) => {
  const read = script.analyzeIndicator(source);
  if (!read.ok) throw new Error(read.diagnostics[0]!.message);
  return read.indicator;
};

const contextOf = (source: string): CustomContext => ({
  shelf: { status: "ready", entries: [{ id: "mine", name: "내 것", source, definition: definitionOf(source) }] },
  judge: (code, rule, params, recent, retained) => script.indicatorVerdict(code, rule, Object.keys(params), Float64Array.from(Object.values(params)), recent, retained),
});

const SOURCE = 'n = param(3, 2, 5000, label="기간")\nfast = sma(close, n)\nslow = sma(close, 9)\nsignal = fast > slow\nplot(fast, "평균")';

const lineOf = (condition: Condition): ConditionDraft => draftOf({ id: "s", name: "조건식", conditions: [condition], markets: ["kospi"], exclude: [] } satisfies Screen).conditions[0]!;

const custom = (extra: Partial<Extract<Condition, { kind: "custom_indicator" }>> = {}): Extract<Condition, { kind: "custom_indicator" }> => ({ kind: "custom_indicator", period: "D", recentBars: 3, indicatorId: "mine", output: { from: "variable", name: "signal" }, test: { kind: "holds" }, ...extra });

const written = (condition: Condition, source = SOURCE) => {
  const checked = checkCondition(lineOf(condition), contextOf(source));
  return checked.ok ? checked.condition : checked;
};

describe("내 지표 조건", () => {
  it.each(["cross_up", "cross_down", "above", "below"] as const)("%s 견주기는 값과 다른 값 모두 그대로 되돌린다", (op) => {
    const value = custom({ output: { from: "variable", name: "fast" }, test: { kind: "compare", op, against: { kind: "value", value: 1234.5 } } });
    const other = custom({ output: { from: "variable", name: "fast" }, test: { kind: "compare", op, against: { kind: "output", output: { from: "variable", name: "slow" } } } });
    expect(written(value)).toEqual(value);
    expect(written(other)).toEqual(other);
  });

  it("코드의 기본값과 다른 숫자만 담는다", () => {
    expect(written(custom({ params: { n: 3 } }))).toEqual(custom());
    expect(written(custom({ params: { n: 7 } }))).toEqual(custom({ params: { n: 7 } }));
  });

  it("지표를 고르면 마지막 참거짓 변수와 코드의 기본값으로 시작하고 봉 주기는 남긴다", () => {
    const draft = addCondition({ ...draftOf(null), conditions: [] }, "W");
    const { key } = draft.conditions[0]!;
    const chosen = chooseIndicator(draft, key, { id: "mine", definition: definitionOf(SOURCE) });
    expect(chosen.conditions[0]).toMatchObject({ kind: "custom_indicator", period: "W", output: { from: "variable", name: "signal" }, op: "holds", params: {} });
  });

  describe("분봉 한도", () => {
    const holdsRule = { output: { from: "variable" as const, name: "signal" }, test: { kind: "holds" as const } };
    const errorsOf = (condition: Condition, source = SOURCE) => {
      const checked = checkCondition(lineOf(condition), contextOf(source));
      return checked.ok ? {} : checked.errors;
    };

    it("봉 수가 한도면 되고 하나 더 크면 최근 칸에 알린다", () => {
      const verdict = script.indicatorVerdict(SOURCE, holdsRule, [], new Float64Array(), 100_000, MINUTE_RETENTION["1m"].bars);
      if (verdict?.kind !== "overlong") throw new Error("한도를 넘는다");
      const recent = verdict.max;
      const atLimit = errorsOf(custom({ period: "1m", recentBars: recent }));
      expect(atLimit).not.toHaveProperty("recentBars");
      const over = errorsOf(custom({ period: "1m", recentBars: recent + 1 }));
      expect(over).toHaveProperty("recentBars", expect.stringContaining("보다 크게 할 수 없습니다"));
    });

    it("줄여도 안 되면 0보다 크게라고 하지 않고 더 큰 주기를 고르라고 알린다", () => {
      expect(errorsOf(custom({ period: "1m" }), "signal = close > sma(close, 900.5 - 0.5)")).toEqual({ recentBars: "1분봉은 봉을 762개까지만 보관해 이 지표로는 찾을 수 없습니다. 더 큰 분봉 주기를 고르세요" });
    });

    it("숫자 설정이 한도를 넘으면 그 설정 칸에 알린다", () => {
      const over = errorsOf(custom({ period: "1m", params: { n: 5000 } }));
      const message = (over as Record<string, string>)["param.n"]!;
      const limit = Number(/([\d,]+)보다/.exec(message)![1]!.replaceAll(",", ""));
      expect(errorsOf(custom({ period: "1m", params: { n: limit } }))).toEqual({});
      expect(errorsOf(custom({ period: "1m", params: { n: limit + 1 } }))).toHaveProperty("param.n");
    });

    it("코드에 적은 숫자가 넘으면 조건에 알리고 코드의 자리를 함께 준다", () => {
      const source = 'signal = close > sma(close, 5000)\nplot(close, "종가")';
      const checked = checkCondition(lineOf(custom({ period: "1m" })), contextOf(source));
      expect(checked).toMatchObject({ ok: false, errors: { code: expect.stringContaining("보다 크게 할 수 없습니다") }, jump: { line: 1 } });
    });
  });

  it.each(["1m", "D"] as const)("%s에서 엔진이 던지면 화면을 멈추지 않고 조건에 알린다", (period) => {
    const broken: CustomContext = { ...contextOf(SOURCE), judge: () => { throw new Error("unreachable"); } };
    expect(checkCondition(lineOf(custom({ period })), broken)).toMatchObject({ ok: false, errors: { indicator: "지표를 계산해 볼 수 없습니다. 지표 코드를 확인해 주세요" } });
  });

  describe("봉 수로 쓰는 숫자 설정", () => {
    const counted = 'n = param(20, 2, 50, label="기간")\nsignal = close > sma(close, n)';
    const refusal = (value: number) => `sma의 봉 수는 1 이상 5000 이하의 정수여야 합니다: ${value}`;

    it.each(["1m", "5m", "D", "W", "M"] as const)("%s에서 소수를 넣으면 그 설정 칸에 까닭을 알리고 저장과 찾기를 막는다", (period) => {
      const condition = custom({ period, params: { n: 12.5 } });
      expect(written(condition, counted)).toEqual({ ok: false, errors: { "param.n": refusal(12.5) } });
      const draft = draftOf({ id: "s", name: "조건식", conditions: [condition], markets: ["kospi"], exclude: [] } satisfies Screen);
      expect(checkDraft(draft, "s", [], contextOf(counted)).ok).toBe(false);
    });

    it.each(["1m", "D"] as const)("%s에서 어느 설정 하나의 탓이 아니면 조건에 알린다", (period) => {
      const source = "a = param(12, 4, 48)\nb = param(2, 1, 4)\nsignal = close > sma(close, a / b)";
      expect(written(custom({ period, params: { a: 18, b: 4 } }), source)).toEqual({ ok: false, errors: { indicator: refusal(4.5) } });
    });
  });
});

describe("기본 조건에서 만든 복사본", () => {
  const surge: Condition = { kind: "surge", period: "W", recentBars: 3, field: "volume", n: 20, times: 3 };
  const whale: Condition = { kind: "whale_net_buy", days: 5, minMillionWon: 100, maxMillionWon: null };
  const screenOfLines = (...conditions: Condition[]): Screen => ({ id: "s", name: "조건식", conditions, markets: ["kospi"], exclude: [] });
  const copyOf = (original: Condition) => {
    const draft = draftOf(screenOfLines(original));
    return { ...draft, conditions: [copiedLine(draft.conditions[0]!, original, "mine", { from: "variable", name: "signal" })] };
  };

  it("원래 조건을 지닌 채 저장하고 다시 열어도 그대로다", () => {
    const checked = checkCondition(copyOf(surge).conditions[0]!, contextOf(SOURCE));
    if (!checked.ok) throw new Error("조건이 되어야 한다");
    expect(checked.condition).toEqual(custom({ period: "W", recentBars: 3, copiedFrom: surge }));
    expect(written(checked.condition)).toEqual(checked.condition);
  });

  it("기간이 없는 조건의 복사본은 일봉에서 최근 1봉만 본다", () => {
    expect(copyOf(whale).conditions[0]).toMatchObject({ kind: "custom_indicator", period: "D", recentBars: "1", copiedFrom: whale });
  });

  it("기본 조건으로 되돌리면 원래 숫자와 주기가 돌아온다", () => {
    expect(restoredLine(copyOf(surge).conditions[0]!, surge)).toEqual(draftOf(screenOfLines(surge)).conditions[0]);
  });

  it("복제하면 따라가고 다른 지표를 고르면 지운다", () => {
    const copied = copyOf(surge);
    expect(duplicateCondition(copied, 0).conditions.map((line) => line.kind === "custom_indicator" && line.copiedFrom)).toEqual([surge, surge]);
    expect(chooseOutput(copied.conditions[0] as CustomDraft, definitionOf(SOURCE).choices[0]!)).toMatchObject({ copiedFrom: surge });
    expect(chooseIndicator(copied, 0, { id: "another", definition: definitionOf(SOURCE) }).conditions[0]).not.toHaveProperty("copiedFrom");
  });
});
