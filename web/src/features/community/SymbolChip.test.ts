import { describe, expect, it } from "vitest";
import { isSymbolCodeToken, parseSymbolMentions } from "./SymbolChip";

describe("parseSymbolMentions", () => {
  it("parses 6-char codes and Korean/English stock names", () => {
    const segments = parseSymbolMentions("오늘 $005930 이랑 $삼성전자 그리고 $SK하이닉스 강세네요");
    expect(segments).toEqual([
      { kind: "text", text: "오늘 " },
      { kind: "symbol", raw: "$005930", token: "005930", isCode: true },
      { kind: "text", text: " 이랑 " },
      { kind: "symbol", raw: "$삼성전자", token: "삼성전자", isCode: false },
      { kind: "text", text: " 그리고 " },
      { kind: "symbol", raw: "$SK하이닉스", token: "SK하이닉스", isCode: false },
      { kind: "text", text: " 강세네요" },
    ]);
  });

  it("distinguishes 6-char code tokens from plain words", () => {
    expect(isSymbolCodeToken("005930")).toBe(true);
    expect(isSymbolCodeToken("000660")).toBe(true);
    expect(isSymbolCodeToken("0123A0")).toBe(true);
    expect(isSymbolCodeToken("NAVER")).toBe(false);
    expect(isSymbolCodeToken("삼성전자")).toBe(false);
  });

  it("returns plain text untouched when there are no mentions", () => {
    expect(parseSymbolMentions("그냥 일반 채팅 메시지입니다")).toEqual([
      { kind: "text", text: "그냥 일반 채팅 메시지입니다" },
    ]);
  });
});
