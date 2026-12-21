import { describe, expect, it } from "vitest";
import { buildBoardSearchParams, extractBoardPostId, parseBoardQuery } from "./BoardPage";
import { formatBoardSymbolSummary } from "./BoardPostRow";

describe("BoardPage query helpers", () => {
  it("parses defaults and valid filters from URLSearchParams", () => {
    expect(parseBoardQuery(new URLSearchParams())).toEqual({
      feed: "popular",
      cat: null,
      symbol: null,
      q: null,
    });

    expect(
      parseBoardQuery(new URLSearchParams("feed=picks&cat=analysis&symbol=005930&q=반도체")),
    ).toEqual({
      feed: "popular",
      cat: null,
      symbol: "005930",
      q: "반도체",
    });

    for (const cat of ["analysis", "strategy", "question", "free"]) {
      expect(parseBoardQuery(new URLSearchParams(`cat=${cat}`)).cat).toBeNull();
    }

    expect(parseBoardQuery(new URLSearchParams("feed=latest&cat=notice&symbol=000660&q=점검"))).toEqual({
      feed: "latest",
      cat: "notice",
      symbol: "000660",
      q: "점검",
    });

    expect(parseBoardQuery(new URLSearchParams("feed=unknown&symbol=bad"))).toEqual({
      feed: "popular",
      cat: null,
      symbol: null,
      q: null,
    });
  });

  it("builds minimal search params omitting default popular feed", () => {
    expect(
      buildBoardSearchParams({ feed: "popular", cat: null, symbol: null, q: null }).toString(),
    ).toBe("");

    expect(
      buildBoardSearchParams({ feed: "latest", cat: "notice", symbol: "000660", q: "HBM" }).toString(),
    ).toBe("feed=latest&cat=notice&symbol=000660&q=HBM");
  });

  it("extracts post id from route param or /board/:id pathname", () => {
    expect(extractBoardPostId("/board", undefined)).toBeNull();
    expect(extractBoardPostId("/board/", undefined)).toBeNull();
    expect(extractBoardPostId("/board/post-123", undefined)).toBe("post-123");
    expect(extractBoardPostId("/board/post-123", "post-456")).toBe("post-456");
  });
});

describe("formatBoardSymbolSummary", () => {
  const names = new Map([
    ["005930", "삼성전자"],
    ["000660", "SK하이닉스"],
    ["035420", "NAVER"],
    ["035720", "카카오"],
  ]);

  it("formats empty, single, pair, and overflow symbol lists with name fallback", () => {
    expect(formatBoardSymbolSummary([], names)).toBe("");
    expect(formatBoardSymbolSummary(["005930"], names)).toBe("삼성전자");
    expect(formatBoardSymbolSummary(["005930", "000660"], names)).toBe("삼성전자, SK하이닉스");
    expect(formatBoardSymbolSummary(["005930", "000660", "035420"], names)).toBe("삼성전자, SK하이닉스 외 1");
    expect(formatBoardSymbolSummary(["005930", "999999", "035420", "035720"], names)).toBe("삼성전자, 999999 외 2");
  });
});
