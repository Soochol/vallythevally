import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import init, * as script from "../../../wasm/script/script.js";
import { ENTRIES, findEntry } from "../dictionary/dictionary";
import type { DictionaryEntry } from "../dictionary/types";
import { dropOnChart } from "../drop";
import { applyChanges, changeBetween } from "./change";
import { fixFor } from "./fix";
import { highlightLine } from "../../backtest-page/codeText";
import { argHelpAt } from "../argHelp";
import { definedNames, tokenize, userNames } from "./lexer";
import { addPlotLine, codeNumbers, isOwnNumber, plotCalls, relabelForNumber, removeDrawn, renamePlot } from "./plots";
import { entryOfSnippet, planChartDrop, planDrop, planInsert, type SnippetPlan } from "./snippet";

const analyzed = new Map<string, boolean>();
const accepts = (source: string) => {
  const ok = analyzed.get(source) ?? script.analyzeIndicator(source).ok;
  analyzed.set(source, ok);
  return ok;
};

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const entry = (name: string): DictionaryEntry => ENTRIES.find((one) => one.name === name)!;
const at = (source: string, mark: string) => source.indexOf(mark) + mark.length;
const insert = (source: string, name: string, caret = source.length) => planInsert(source, { from: caret, to: caret }, entry(name), accepts)!;
const drop = (source: string, name: string, offset: number, onText = true) => planDrop(source, { offset, onText }, entry(name), accepts)!;

const BASES = [
  "",
  'plot(close, "종가")',
  '# 메모\nn = param(20, 5, 60, label="기간")\npower = sum(program_net, n) / sum(value, n) * 100\nplot(power, "힘")\nplot(ema(power, 9), "신호")\n',
  'def gap(n):\n    d = close - sma(close, n)\n    return d\n\nplot(\n    gap(20),\n    "거리",\n)',
  'x = 1\nif x > 0:\n    y = close\nelse:\n    y = open\nplot(y, "값")',
  'fast, slow = sma(close, 5), sma(close, 20)\nfast += 1\nif close > open:\n    top = close[1]\nelse:\n    top = open\nplot(top)\nplot(fast)',
];

const caretsOf = (base: string) => [...new Set([0, base.length, ...[...base.matchAll(/[(,=\n)*]/g)].map((match) => match.index + 1)])];
const dropOffsetsOf = (base: string) => Array.from({ length: Math.floor(base.length / 3) + 1 }, (_, index) => index * 3);

describe("조각 넣기", () => {
  it("빈 코드에는 새 plot 줄을 만든다", () => {
    expect(insert("", "sma").source).toBe('plot(sma(close, 20), "단순 이동평균")');
    expect(insert("", "cross_up").source).toMatch(/^plot\(1 if cross_up\(.*\) else 0, ".+"\)$/);
    expect(insert("", "close").source).toBe('plot(close, "종가")');
  });

  it("커서가 식을 기다리는 자리면 그 자리에 식만 넣는다", () => {
    const source = 'plot(sma(close, 20) - , "차이")';
    expect(insert(source, "close", at(source, "- ")).source).toBe('plot(sma(close, 20) - close, "차이")');
  });

  it("커서가 줄 끝이면 다음 줄에 새 plot을 더한다", () => {
    expect(insert('plot(close, "종가")\nplot(open, "시가")', "high", at('plot(close, "종가")', ")")).source).toBe('plot(close, "종가")\nplot(high, "고가")\nplot(open, "시가")');
  });

  it("이름이 겹치면 다른 이름을 쓴다", () => {
    const twice = insert(insert("", "sma").source, "sma").source;
    expect(twice).toBe('plot(sma(close, 20), "단순 이동평균")\nplot(sma(close, 20), "단순 이동평균 2")');
  });

  it("조절값은 맨 위에 넣고 변수 이름이 겹치면 다른 이름을 쓴다", () => {
    const first = insert("", "param").source;
    const second = insert(first, "param").source;
    expect(second.split("\n")[0]).toBe('n2 = param(20, 5, 60, label="기간")');
    expect(accepts(second)).toBe(true);
  });

  it("함수 만들기를 두 번 넣으면 함수 이름을 바꾼다", () => {
    const twice = insert(insert("", "def").source, "def").source;
    expect(twice).toContain("def breakout2(n):");
    expect(accepts(twice)).toBe(true);
  });

  it.each(BASES.flatMap((base, index) => caretsOf(base).map((caret) => ({ base, index, caret }))))("모든 항목은 어느 커서 자리에 넣어도 컴파일된다(코드 $index, 위치 $caret)", ({ base, caret }) => {
    const failed: unknown[] = [];
    for (const one of ENTRIES) {
      const plan = planInsert(base, { from: caret, to: caret }, one, accepts);
      if (!plan || !accepts(plan.source)) failed.push([base, caret, one.name, plan?.source ?? null]);
    }
    expect(failed.slice(0, 5)).toEqual([]);
  });
});

describe("봉 반복 조각", () => {
  const BASE = '평균 = close\nfor bar in bars:\n    평균 += 1\nplot(평균, "이어 계산한 평균")';

  it("이미 반복이 있는 코드에 넣어도 bar는 두고 겹친 값 이름과 선 이름만 바꾼다", () => {
    const plan = insert(BASE, "for bar in bars");
    expect(plan.source).toBe(`${BASE}\n평균2 = close\nfor bar in bars:\n    평균2 += (close - 평균2) * 2 / 21\nplot(평균2, "이어 계산한 평균 2")`);
    expect(accepts(plan.source)).toBe(true);
  });

  it("반복 묶음 안에 커서를 두고 그리기 조각을 넣으면 묶음 뒤에 들어간다", () => {
    const plan = insert(BASE.split("\nplot")[0]!, "plot", at(BASE, "평균 += "));
    expect(plan.source.split("\n").at(-1)).toBe('plot(close, "종가")');
  });
});

describe("끌어다 놓기", () => {
  const source = 'plot(sma(close, 20), "평균")';

  it("재료 위에 재료를 놓으면 바꾼다", () => {
    const plan = drop(source, "high", at(source, "clo"));
    expect([plan.kind, plan.label, plan.source]).toEqual(["replace", "종가 대신 고가", 'plot(sma(high, 20), "평균")']);
  });

  it("같은 재료 위에 놓으면 바꾸지 않는다", () => {
    const plan = drop(source, "close", at(source, "clo"));
    expect([plan.kind, plan.label, plan.source]).toEqual(["same", "이미 종가입니다", source]);
  });

  it("재료 위에 함수를 놓으면 감싼다", () => {
    const plan = drop(source, "ema", at(source, "clo"));
    expect([plan.kind, plan.source]).toEqual(["wrap", 'plot(sma(ema(close, 20), 20), "평균")']);
    expect(plan.label).toBe("종가에 지수 이동평균 씌우기");
  });

  it("계산 위에 함수를 놓으면 그 계산을 감싼다", () => {
    const plan = drop(source, "ema", at(source, "sm"));
    expect([plan.source, plan.label]).toEqual(['plot(ema(sma(close, 20), 20), "평균")', "이 계산에 지수 이동평균 씌우기"]);
  });

  it("글자 밖에 놓으면 그 줄 다음에 새 줄로 넣는다", () => {
    const plan = drop(source, "rsi", source.length, false);
    expect([plan.kind, plan.label, plan.source]).toEqual(["line", "새 줄: RSI 그리기", `${source}\nplot(rsi(close, 14), "RSI")`]);
  });

  it.each(BASES.flatMap((base, index) => dropOffsetsOf(base).map((offset) => ({ base, index, offset }))))("모든 항목은 어느 자리에 놓아도 컴파일되는 코드를 만든다(코드 $index, 위치 $offset)", ({ base, offset }) => {
    const failed: unknown[] = [];
    for (const one of ENTRIES) {
      const plan = planDrop(base, { offset, onText: true }, one, accepts);
      if (!plan || !accepts(plan.source)) failed.push([base, offset, one.name, plan?.source ?? null]);
    }
    expect(failed.slice(0, 5)).toEqual([]);
  });

  it("차트에 놓으면 맨 끝에 더한다", () => {
    const plan = planChartDrop(source, entry("volume"), accepts) as SnippetPlan;
    expect([plan.source, plan.label]).toEqual([`${source}\nplot(volume, "거래량")`, "거래량 그리기"]);
  });

  it("끌어온 글자로 사전 항목을 찾는다", () => {
    expect(new Set(ENTRIES.map((one) => one.insert)).size).toBe(ENTRIES.length);
    expect(entryOfSnippet(findEntry("sma")!.insert)?.name).toBe("sma");
    expect(entryOfSnippet("아무 글")).toBeNull();
  });

  it("끌어온 자료를 차트에 놓으면 사전 항목의 코드를 더하고, 다른 글자는 받지 않는다", () => {
    const data = (text: string) => ({ getData: () => text });
    expect(dropOnChart(source, data(findEntry("volume")!.insert), accepts)!.source).toBe(`${source}\nplot(volume, "거래량")`);
    expect(dropOnChart(source, data("아무 글"), accepts)).toBeNull();
  });

  it("틀린 코드에도 놓을 수 있다", () => {
    expect(drop("plot(sma(close, 20), ", "high", 12).source).toBe("plot(sma(high, 20), ");
  });
});

describe("선과 숫자", () => {
  const source = 'plot(sma(close, 5), "5")\nplot(sma(close, 20), "20")';

  it("선을 더하면 마지막 선을 다음 봉 수로 복사한다", () => {
    const added = addPlotLine(source, accepts)!;
    expect([added.source, added.label, added.copiedFrom]).toEqual([`${source}\nplot(sma(close, 60), "60")`, "60", "20"]);
  });

  it("숫자가 없는 코드나 선이 열여섯 개면 더하지 않는다", () => {
    expect(addPlotLine('plot(close, "종가")', accepts)).toBeNull();
    const full = Array.from({ length: 16 }, (_, index) => `plot(sma(close, ${index + 1}), "${index + 1}")`).join("\n");
    expect(accepts(full)).toBe(true);
    expect(addPlotLine(full, accepts)).toBeNull();
  });

  it("선을 지운다", () => {
    expect(removeDrawn(source, "5", accepts)).toBe('plot(sma(close, 20), "20")');
    expect(removeDrawn(source, "20", accepts)).toBe('plot(sma(close, 5), "5")');
  });

  it("마지막 선과, 지우면 깨지는 선은 지우지 않는다", () => {
    expect(removeDrawn('plot(close, "종가")', "종가", accepts)).toBe('plot(close, "종가")');
  });

  it("이름을 바꾸고 겹치면 번호를 붙인다", () => {
    expect(renamePlot(source, "5", "단기").source).toBe(source.replace('"5"', '"단기"'));
    expect(renamePlot(source, "5", "20").renamed).toEqual({ from: "5", to: "20 2" });
  });

  it("선의 숫자를 바꾸면 그 숫자가 든 이름도 바뀐다", () => {
    const tuned = source.replace("close, 5)", "close, 7)");
    const edit = relabelForNumber(tuned, "5", 5, 7);
    expect([edit.source, edit.renamed]).toEqual([tuned.replace('"5"', '"7"'), { from: "5", to: "7" }]);
  });

  it("한 선에 숫자가 여럿이면 어느 것도 이름을 정하지 않는다", () => {
    const macd = 'plot(macd(close, 12, 26, 9), "12")';
    expect(codeNumbers(macd).map((number) => isOwnNumber(macd, number))).toEqual([false, false, false]);
  });

  it("바뀐 부분만 고치는 변경을 만든다", () => {
    const next = source.replace("20),", "60),");
    const change = changeBetween(source, next);
    expect([applyChanges(source, [change]), change.insert.length]).toEqual([next, 1]);
  });
});

describe("고침 단추", () => {
  const fixed = (source: string) => {
    const analysis = script.analyzeIndicator(source);
    return analysis.ok ? null : fixFor(source, analysis.diagnostics[0]!);
  };

  it("닫히지 않은 괄호를 닫는다", () => {
    const fix = fixed('plot(sma(close, 20), "평균"')!;
    expect([fix.label, fix.source]).toEqual(["괄호 닫기", 'plot(sma(close, 20), "평균")']);
    expect(accepts(fix.source)).toBe(true);
  });

  it("이름을 잘못 치면 비슷한 이름으로 고친다", () => {
    const fix = fixed('plot(clsoe, "값")')!;
    expect([fix.label, fix.source]).toEqual(["고치기 → close", 'plot(close, "값")']);
  });

  it("잘못 친 이름에 받침이 있어도 고친다", () => {
    const fix = fixed('plot(opne, "값")')!;
    expect([fix.label, fix.source]).toEqual(["고치기 → open", 'plot(open, "값")']);
  });

  it("답이 하나가 아닌 오류에는 고침 단추가 없다", () => {
    expect(fixed('buy(when=close > open)')).toBeNull();
  });
});

describe("역슬래시가 든 선 이름", () => {
  const labels = (source: string) => {
    const read = script.analyzeIndicator(source);
    return read.ok ? read.indicator.plots.map((plot) => plot.label) : null;
  };

  it.each(['"a\\d"', '"a\\n"', '"a\\t"', '"a\\\\b"', '"a\\"b"'])("%s 을 언어와 똑같이 읽어 그 선을 지운다", (written) => {
    const source = `plot(close, ${written})\nplot(open, "b")`;
    expect(plotCalls(source).map((plot) => plot.label)).toEqual(labels(source));
    expect(removeDrawn(source, labels(source)![0]!, accepts)).toBe('plot(open, "b")');
  });

  it("이름을 다시 적어도 언어가 같은 이름으로 읽는다", () => {
    const source = 'plot(close, "a\\d\\n5")';
    const renamed = renamePlot(source, labels(source)![0]!, `${labels(source)![0]!} 2`);
    expect(labels(renamed.source)).toEqual([renamed.renamed!.to]);
  });
});

const labelsOf = (source: string) => {
  const read = script.analyzeIndicator(source);
  return read.ok ? read.indicator.plots.map((plot) => plot.label) : read.diagnostics.map((one) => one.message);
};

describe("새 표기", () => {
  it("대입 연산은 한 토큰이고 거듭제곱과 몫 연산은 그대로다", () => {
    const texts = tokenize("a += 1\nb -= 2 ** 3\nc *= 4 // 5\nd /= 6").filter((token) => token.kind === "op").map((token) => token.text);
    expect(texts).toEqual(["+=", "-=", "**", "*=", "//", "/="]);
  });

  it("대입한 이름은 여러 대상, 대입 연산, 들여쓴 줄, 반복 변수, 함수 이름까지 세고 이름 있는 인수와 첨자 안은 세지 않는다", () => {
    const source = 'a, b = 5, 20\nc += close[a]\nif close > open:\n    d = sma(close, n=b)\nfor i in range(3):\n    e -= i\ndef f(g, h=2):\n    return g\nplot(a, color=close > open)';
    expect([...definedNames(source)].sort()).toEqual(["a", "b", "c", "d", "e", "f", "i"]);
    expect([...userNames(source).at(source.indexOf("return g"))].sort()).toEqual(["a", "b", "c", "d", "e", "f", "g", "h", "i"]);
  });

  it("한 줄로 쓴 if·for에서 조건의 이름은 세지 않고 대입한 이름만 센다", () => {
    const source = "x, y = 0, 0\nif close > open: x = 1\nelif hl2 > open: x = 2\nelse: z = 3\nfor i in range(3): y += i";
    expect([...definedNames(source)].sort()).toEqual(["i", "x", "y", "z"]);
    const drawn = "x = 0\nif close > open: x = 1\nplot(x)";
    expect(accepts(drawn)).toBe(true);
    expect(highlightLine("plot(close)", definedNames(drawn)).find((token) => token.text === "close")?.kind).toBe("builtin");
    const rsi = 'x = 0\nif rsi(close, 14) > 50: x = 1\nplot(rsi(close, 14), "a")';
    expect(codeNumbers(rsi)).toHaveLength(2);
    const typing = "x = 0\nif rsi(close) > 50: x = 1\nplot(rsi(close, ";
    expect(argHelpAt(typing, typing.length)?.ko).toBe("RSI");
  });

  it("함수 안의 이름과 인수는 그 함수 안에서만 내장을 가린다", () => {
    const local = "def f():\n    psar = close\n    return psar\nplot(psar(";
    expect(argHelpAt(local, local.length)?.ko).toBe("파라볼릭 SAR");
    expect(accepts(`${local}), "a")`)).toBe(true);
    expect(script.describeIndicator(`${local}), "a")`, "psar")).not.toBeNull();
    const param = "def f(hl2, n=max(low, 1)):\n    return hl2\nplot(hl2)";
    const inside = userNames(param).at(param.indexOf("return"));
    expect([...inside].sort()).toEqual(["f", "hl2", "n"]);
    expect(highlightLine("    return hl2", inside).find((token) => token.text === "hl2")?.kind).toBe("plain");
    expect(userNames(param).at(param.length).has("hl2")).toBe(false);
  });

  it.each([
    "fast = close\nplot(fast)",
    "fast = close\nplot((fast))",
    "fast = close\nplot(((fast)), shift=1)",
    "fast = close\nplot(x=fast, shift=1)",
    "plot(high)\nplot(low, shift=1)",
    'k, d = stoch()\nplot(k)\nplot(d, "느린 선")',
  ])("이름을 뺀 선 %j의 이름을 언어와 똑같이 읽는다", (source) => {
    expect(plotCalls(source).map((plot) => plot.label)).toEqual(labelsOf(source));
  });

  it.each([
    ["fast = close\nplot(fast)", 'fast = close\nplot(fast, "새 이름")'],
    ["fast = close\nplot((fast), shift=1)", 'fast = close\nplot((fast), "새 이름", shift=1)'],
    ["fast = close\nplot(x=fast, shift=1)", 'fast = close\nplot(x=fast, label="새 이름", shift=1)'],
    ["fast = close\nplot(\n    fast,\n)", 'fast = close\nplot(\n    fast, "새 이름",\n)'],
  ])("이름을 뺀 선 %j에 이름을 바꾸면 이름을 적어 넣는다", (source, renamed) => {
    const edit = renamePlot(source, "fast", "새 이름");
    expect(edit.source).toBe(renamed);
    expect(labelsOf(edit.source)).toEqual(["새 이름"]);
  });

  it("겹치지 않는 이름을 고를 때 이름을 뺀 선도 센다", () => {
    expect(renamePlot('a = close\nplot(a)\nplot(open, "b")', "b", "a").renamed).toEqual({ from: "b", to: "a 2" });
    expect(insert('fast = close\nplot(fast, "종가")\nplot(open)', "close").source).toBe('fast = close\nplot(fast, "종가")\nplot(open)\nplot(close, "종가 2")');
  });

  it("이름을 뺀 선을 지우고, 마지막 선은 지우지 않는다", () => {
    expect(removeDrawn("a = close\nb = open\nplot(a)\nplot(b)", "a", accepts)).toBe("a = close\nb = open\nplot(b)");
    expect(removeDrawn("a = close\nplot(a)", "a", accepts)).toBe("a = close\nplot(a)");
  });

  it("선을 더할 때 이름을 뺀 선과 겹치지 않는 이름을 고른다", () => {
    const added = addPlotLine('ma20 = close\nplot(ma20)\nplot(sma(close, 10), "ma10")', accepts)!;
    expect(added.label).toBe("ma20 2");
    expect(labelsOf(added.source)).toEqual(["ma20", "ma10", "ma20 2"]);
  });

  it("이름을 뺀 선까지 세어 열여섯 개면 선을 더하지 않는다", () => {
    const drawing = (count: number) => {
      const names = Array.from({ length: count }, (_, index) => `v${index}`);
      return [...names.map((name) => `${name} = close`), ...names.map((name) => `plot(${name})`), 'plot(sma(close, 3), "3")'].join("\n");
    };
    expect(addPlotLine(drawing(14), accepts)).not.toBeNull();
    expect(accepts(drawing(15))).toBe(true);
    expect(addPlotLine(drawing(15), accepts)).toBeNull();
  });

  it("이름을 뺀 선은 옮기기 숫자를 끌어도 이름을 적어 넣지 않는다", () => {
    const source = "ma20 = sma(close, 20)\nplot(ma20, shift=21)";
    expect(relabelForNumber(source, "ma20", 20, 21)).toEqual({ source, renamed: null });
  });

  it("대입 연산 줄의 숫자는 그 변수에 잇고, 사용자가 가린 함수의 숫자는 잡지 않는다", () => {
    expect(codeNumbers("x = 0\nx += sma(close, 5)\nplot(x)")[0]!.variable).toBe("x");
    expect(codeNumbers("a, b = sma(close, 5), 1\nplot(a)")[0]!.variable).toBeNull();
    expect(codeNumbers("def sma(a, n):\n    return a\nplot(sma(close, 20))")).toEqual([]);
  });

  it("봉마다 갈리는 if 안의 빈 줄에 넣으면 else 뒤 블록 밖에 넣는다", () => {
    const source = "if close > open:\n    y = close\n\nelse:\n    y = open\nplot(y)";
    const added = insert(source, "close", source.indexOf("\n\n") + 1);
    expect(added.source).toBe('if close > open:\n    y = close\n\nelse:\n    y = open\nplot(close, "종가")\nplot(y)');
    expect(accepts(added.source)).toBe(true);
  });

  it("대입하는 이름 위에 놓으면 그 이름을 바꾸지 않고 새 줄로 넣는다", () => {
    const source = "a, b = 5, 20\nplot(sma(close, a))";
    expect(drop(source, "high", 0).source).toBe(`a, b = 5, 20\nplot(high, "고가")\nplot(sma(close, a))`);
    expect(drop("x = close\nx += 1\nplot(x)", "high", "x = close\n".length).kind).toBe("line");
  });
});
