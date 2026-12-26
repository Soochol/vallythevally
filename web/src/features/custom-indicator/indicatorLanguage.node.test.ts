import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import init, * as script from "../../wasm/script/script.js";
import { indicatorLanguage } from "./indicatorLanguage";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
});

describe("지표 코드의 자동 완성", () => {
  const names = (source: string, word: string) => indicatorLanguage(script).complete(source, word).map((entry) => entry.name);

  it("재료와 함수를 한글 이름과 비슷한 말로 찾는다", () => {
    expect(names("plot(거래", "거래")).toEqual(["volume", "value", "obv", "foreign_broker_net"]);
    expect(names("plot(이평", "이평")).toContain("sma");
  });

  it("영어는 지표에서 쓸 수 있는 것만 찾는다", () => {
    expect(names("plot(sm", "sm")).toContain("sma");
    expect(names("plot(rank", "rank")).toEqual([]);
  });

  it("글자열과 주석 안에서는 단어를 잡지 않는다", () => {
    const { wordStart } = indicatorLanguage(script);
    expect(wordStart("plot(거래", 7)).toBe(5);
    expect(wordStart('plot(close, "거래', 15)).toBeNull();
    expect(wordStart("# 거래", 4)).toBeNull();
  });
});
