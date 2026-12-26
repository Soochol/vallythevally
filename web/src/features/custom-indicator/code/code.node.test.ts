import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import init, * as script from "../../../wasm/script/script.js";
import { ENTRIES, findEntry } from "../dictionary/dictionary";
import type { DictionaryEntry } from "../dictionary/types";
import { dropOnChart } from "../drop";
import { applyChanges, changeBetween } from "./change";
import { fixFor } from "./fix";
import { addPlotLine, codeNumbers, plotCalls, removeDrawn, renamePlot, setNumber } from "./plots";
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
];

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

  it("모든 항목은 어느 커서 자리에 넣어도 컴파일된다", () => {
    const failed: unknown[] = [];
    for (const base of BASES) {
      const caretList = [...new Set([0, base.length, ...[...base.matchAll(/[(,=\n)*]/g)].map((match) => match.index + 1)])];
      for (const one of ENTRIES) {
        for (const caret of caretList) {
          const plan = planInsert(base, { from: caret, to: caret }, one, accepts);
          if (!plan || !accepts(plan.source)) failed.push([base, caret, one.name, plan?.source ?? null]);
        }
      }
    }
    expect(failed.slice(0, 5)).toEqual([]);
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

  it("모든 항목은 어느 자리에 놓아도 컴파일되는 코드를 만든다", () => {
    const failed: unknown[] = [];
    for (const base of BASES) {
      for (let offset = 0; offset <= base.length; offset += 3) {
        for (const one of ENTRIES) {
          const plan = planDrop(base, { offset, onText: true }, one, accepts);
          if (!plan || !accepts(plan.source)) failed.push([base, offset, one.name, plan?.source ?? null]);
        }
      }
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
    const [first] = codeNumbers(source);
    const edit = setNumber(source, first!, 7, accepts);
    expect([edit.source, edit.renamed]).toEqual([source.replace('close, 5), "5"', 'close, 7), "7"'), { from: "5", to: "7" }]);
  });

  it("한 선에 숫자가 여럿이면 이름은 그대로 둔다", () => {
    const macd = 'plot(macd(close, 12, 26, 9), "12")';
    const edit = setNumber(macd, codeNumbers(macd)[0]!, 10, accepts);
    expect([edit.source, edit.renamed]).toEqual(['plot(macd(close, 10, 26, 9), "12")', null]);
  });

  it("컴파일이 깨지는 숫자는 넣지 않는다", () => {
    const [first] = codeNumbers(source);
    expect(setNumber(source, first!, 1_000_000, accepts).source).toBe(source);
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
