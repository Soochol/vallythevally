import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import init, { runBacktest } from "../../../wasm/script/script.js";
import { flatten, type MinuteBars } from "./protocol";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const BASE = 1_704_153_600;

function stock(code: string, closes: number[], from = 0): MinuteBars {
  const t = Float64Array.from(closes.map((_, i) => BASE + (from + i) * 3600));
  const c = Float64Array.from(closes);
  return { code, t, o: c, h: c, l: c, c, v: Float64Array.from(closes.map(() => 1000)), vi: new Float64Array() };
}

describe("분봉 실행기 WASM", () => {
  it("종목별 봉을 한 줄로 펴서 구간 표와 함께 넘긴다", () => {
    const flat = flatten([stock("000010", [1, 2, 3]), stock("000020", [4, 5], 1)]);
    expect(Array.from(flat.offsets)).toEqual([0, 3, 5]);
    expect(Array.from(flat.c)).toEqual([1, 2, 3, 4, 5]);
    expect(flat.codes).toEqual(["000010", "000020"]);
  });

  it("60분봉 전략을 돌려 서버 결과와 같은 모양으로 답한다", () => {
    const f = flatten([stock("000010", [100, 101, 102, 103, 104, 105]), stock("000020", [50, 51, 52, 53, 54], 1)]);
    const source = 'strategy("분", period="60m", capital=1000000)\nbuy(when=close > shift(close, 1), max_positions=2)\nsell(when=close >= 104)\ncosts(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False)\n';
    const run = runBacktest(source, new Uint16Array(), new Float64Array(), f.codes, f.offsets, f.t, f.o, f.h, f.l, f.c, f.v, f.viOffsets, f.vi);
    expect(run.kind).toBe("done");
    const result = (run as { result: Record<string, unknown> }).result;
    expect(result).toMatchObject({ period: "60m", stocks: 2, firstDay: "2024-01-02 09:00", survivorsOnly: false, badges: [] });
    expect(Object.keys(result).sort()).toEqual(["badges", "benchmark", "columns", "delisted", "elapsedMs", "equity", "firstDay", "generation", "ghost", "lastDay", "metrics", "monthly", "name", "params", "period", "stocks", "survivorsOnly", "tradeCount", "trades"].sort());
  });
});
