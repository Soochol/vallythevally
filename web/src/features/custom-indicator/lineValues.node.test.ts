import { beforeAll, describe, expect, it } from "vitest";
import * as script from "../../wasm/script/script.js";
import inlined from "../../wasm/script/script_bg.wasm?url&inline";
import type { ScriptIndicator } from "../../wasm/script/script";
import type { ChartScriptInputs } from "../../chart/indicators/protocol";
import { indicatorLanguage, type IndicatorLanguage } from "./indicatorLanguage";
import { sparkPaths, SPARK_WIDTH, valueRows, valueText, type ValueRow } from "./lineValues";

let language: IndicatorLanguage;

beforeAll(() => {
  script.initSync({ module: Uint8Array.from(atob(inlined.slice(inlined.indexOf(",") + 1)), (char) => char.charCodeAt(0)) });
  language = indicatorLanguage(script);
});

const CLOSES = [100, 102, 101, 105, 110, 108];
const inputs = {
  period: "D",
  symbol: "005930",
  bars: CLOSES.map((c, i) => ({ t: 1_700_000_000 + i * 86_400, o: c, h: c, l: c, c, v: 1000 + i })),
  materials: {},
  frames: {},
} as unknown as ChartScriptInputs;

function rowsOf(source: string, params: Record<string, number> = {}): ReadonlyMap<number, ValueRow> {
  const analysis = language.analyze(source);
  const indicator = (analysis as { indicator: ScriptIndicator }).indicator;
  return valueRows(source, language.trace(source, params, inputs), indicator, [], false);
}

describe("줄별 값", () => {
  it("담기만 한 줄도 그 줄의 값을 낸다", () => {
    const rows = rowsOf('a = sma(close, 2)\nplot(close - a, "차이")');
    expect(valueText(rows.get(1)!, 5)).toBe("109");
    expect(valueText(rows.get(2)!, 5)).toBe("−1");
    expect(valueText(rows.get(1)!, 0)).toBe("—");
  });

  it("참·거짓 줄은 켜짐과 꺼짐으로 읽는다", () => {
    const rows = rowsOf('up = close > open\nplot(close, "종가")');
    expect(rows.get(1)!.shape).toBe("flag");
    expect(valueText(rows.get(1)!, 3)).toBe("꺼짐");
  });

  it("채움 줄은 한 줄에 선 둘과 값 둘이다", () => {
    const rows = rowsOf('fill(high + 1, low - 1, "띠")');
    expect(rows.get(1)!.traces).toHaveLength(2);
    expect(valueText(rows.get(1)!, 5)).toBe("109\n107");
    expect(sparkPaths(rows.get(1)!, 0, 6)).toHaveLength(2);
  });

  it("한 줄에 셋을 받으면 두 줄에 나눠 적고, 둘을 담으면 위아래로 적는다", () => {
    const rows = rowsOf('위, 가운데, 아래 = bb(close, 2, 1)\nfast, slow = close, open\nplot(가운데)\nplot(fast)');
    expect(rows.get(1)!.traces).toHaveLength(3);
    expect(valueText(rows.get(1)!, 5)).toBe("110 · 109\n108");
    expect(valueText(rows.get(2)!, 5)).toBe("108\n108");
  });

  it("이름을 뺀 선의 줄은 그린 선의 모양으로 읽는다", () => {
    const rows = rowsOf("ma = sma(close, 2)\nplot(ma)");
    expect(valueText(rows.get(2)!, 5)).toBe("109");
    expect(rows.get(2)!.shape).toBe("line");
  });

  it("숫자를 바꾸면 그 값으로 다시 계산한다", () => {
    const source = 'n = param(1, 1, 5, label="배수")\nplot(close * n, "곱")';
    expect(valueText(rowsOf(source).get(2)!, 5)).toBe("108");
    expect(valueText(rowsOf(source, { n: 3 }).get(2)!, 5)).toBe("324");
  });

  it("보이는 구간만 그리고 봉이 칸보다 많으면 칸 수로 줄인다", () => {
    const values = Float64Array.from({ length: 2000 }, (_, i) => Math.sin(i));
    const row: ValueRow = { text: "", shape: "line", traces: [{ values, color: "red", negative: "red" }], format: String };
    const [path] = sparkPaths(row, 1000, 2000);
    expect(path!.d.match(/[ML]/g)!.length).toBeLessThanOrEqual(SPARK_WIDTH);
    expect(sparkPaths(row, 5, 5)).toEqual([]);
  });
});
