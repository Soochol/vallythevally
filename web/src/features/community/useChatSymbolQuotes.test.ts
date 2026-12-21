import { describe, expect, it } from "vitest";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import {
  chatMentionKey,
  collectUniqueChatMentions,
  findExactSymbolByName,
} from "./useChatSymbolQuotes";

const SAMPLE_ROWS: readonly SymbolInfo[] = [
  { code: "005930", name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: true },
  { code: "005935", name: "삼성전자우", market: "kospi", kind: "preferred", nxtEnabled: false },
  { code: "035420", name: "NAVER", market: "kospi", kind: "common", nxtEnabled: true },
];

describe("useChatSymbolQuotes helpers", () => {
  it("deduplicates code and name mentions across multiple messages case-insensitively", () => {
    const tokens = collectUniqueChatMentions([
      { body: "$삼성전자 강세네요 $005930" },
      { body: "$삼성전자 또 오르네요 $naver $NAVER $005930" },
      { body: "$없는종목 은 그대로" },
    ]);
    expect(tokens.codeTokens).toEqual(["005930"]);
    expect(tokens.nameTokens).toEqual([
      { key: "삼성전자", query: "삼성전자" },
      { key: "naver", query: "naver" },
      { key: "없는종목", query: "없는종목" },
    ]);
  });

  it("matches only exact case-insensitive symbol names", () => {
    expect(findExactSymbolByName(SAMPLE_ROWS, "삼성전자")?.code).toBe("005930");
    expect(findExactSymbolByName(SAMPLE_ROWS, "naver")?.code).toBe("035420");
    expect(findExactSymbolByName(SAMPLE_ROWS, "삼성")).toBeNull();
    expect(findExactSymbolByName(SAMPLE_ROWS, "없는종목")).toBeNull();
  });

  it("normalizes mention lookup keys consistently", () => {
    expect(chatMentionKey({ kind: "symbol", raw: "$005930", token: "005930", isCode: true })).toBe("code:005930");
    expect(chatMentionKey({ kind: "symbol", raw: "$NAVER", token: "NAVER", isCode: false })).toBe("name:naver");
  });
});
