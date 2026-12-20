import { describe, expect, it } from "vitest";
import { buildBoardSearchParams, extractBoardPostId, parseBoardQuery } from "./BoardPage";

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
      feed: "picks",
      cat: "analysis",
      symbol: "005930",
      q: "반도체",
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
      buildBoardSearchParams({ feed: "latest", cat: "strategy", symbol: "000660", q: "HBM" }).toString(),
    ).toBe("feed=latest&cat=strategy&symbol=000660&q=HBM");
  });

  it("extracts post id from route param or /board/:id pathname", () => {
    expect(extractBoardPostId("/board", undefined)).toBeNull();
    expect(extractBoardPostId("/board/", undefined)).toBeNull();
    expect(extractBoardPostId("/board/post-123", undefined)).toBe("post-123");
    expect(extractBoardPostId("/board/post-123", "post-456")).toBe("post-456");
  });
});
