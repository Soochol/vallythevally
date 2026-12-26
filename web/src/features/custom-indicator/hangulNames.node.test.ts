import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import init, * as script from "../../wasm/script/script.js";
import { highlightLine } from "../backtest-page/codeText";
import { accept, nameAt, prefixAt } from "../backtest-page/completion";
import { fixFor } from "./code/fix";
import { tokenize } from "./code/lexer";
import { indicatorLanguage } from "./indicatorLanguage";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const NAME = "매수신호2";
const DECOMPOSED = NAME.normalize("NFD");

describe("한글 이름", () => {
  it("모아 쓴 글자와 풀어 쓴 글자를 같은 이름 하나로 읽는다", () => {
    for (const written of [NAME, DECOMPOSED]) {
      const source = `${written} = close > open`;
      expect(tokenize(source)[0]).toMatchObject({ kind: "name", text: NAME, from: 0, to: written.length });
      expect(highlightLine(source)[0]).toEqual({ kind: "plain", text: written });
      expect(prefixAt(source, written.length)).toBe(written);
      expect(nameAt(source, 1)).toBe(written);
    }
  });

  it("한글 변수를 치면 그 변수를 먼저 보이고 한글 이름 검색도 함께 보인다", () => {
    const language = indicatorLanguage(script);
    const source = "거래신호 = close > open\nplot(close, \"종가\")\nmark(거";
    const names = language.complete(source.replace("\nmark(거", ""), "거").map((entry) => entry.name);
    expect(names[0]).toBe("거래신호");
    expect(names).toContain("volume");
    const written = "x = 거래".normalize("NFD");
    expect(language.wordStart(written, written.length)).toBe(4);
  });

  it("고른 이름은 친 글자 자리를 그대로 대신한다", () => {
    const source = `x = ${"매수".normalize("NFD")}`;
    expect(accept(source, source.length, { name: NAME, kind: "user_variable", signature: "", doc: "" }).source).toBe(`x = ${NAME}`);
  });

  it("풀어 쓴 한글 이름의 오타도 고쳐 준다", () => {
    const source = `${NAME} = close > open\nplot(close, "종가")\nmark(${"매수신호".normalize("NFD")}, "위")`;
    const read = script.analyzeIndicator(source);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    const fix = fixFor(source, read.diagnostics[0]!);
    expect(fix?.source.split("\n")[2]).toBe(`mark(${NAME}, "위")`);
  });
});
