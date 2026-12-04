import { describe, expect, it } from "vitest";
import {
  DEFAULT_ACCUMULATION_STATE,
  DEFAULT_FLOW_STATE,
  DEFAULT_HISTORY_STATE,
  DEFAULT_HOLDINGS_STATE,
  DEFAULT_LIST_STATE,
  DEFAULT_OVERLAP_STATE,
  DEFAULT_REVERSE_STATE,
  DEFAULT_SHARES_STATE,
  clearTabSpecificParams,
  parseAccumulationState,
  parseFlowState,
  parseHistoryState,
  parseHoldingsState,
  parseListState,
  parseOrder,
  parseOverlapState,
  parseReverseState,
  parseSharesState,
  writeAccumulationState,
  writeFlowState,
  writeHistoryState,
  writeHoldingsState,
  writeListState,
  writeOrder,
  writeOverlapState,
  writeReverseState,
  writeSharesState,
} from "./etfUrlState";

describe("etfUrlState", () => {
  it("목록 상태는 기본값을 주소에 쓰지 않고 비기본값만 왕복한다", () => {
    const empty = new URLSearchParams();
    writeListState(empty, DEFAULT_LIST_STATE);
    expect(empty.toString()).toBe("");
    expect(parseListState(empty)).toEqual(DEFAULT_LIST_STATE);

    const query = new URLSearchParams();
    const custom = { filter: { query: "반도체", style: "active" as const, issuer: "삼성자산운용" }, sort: "aum" as const };
    writeListState(query, custom);
    expect(query.get("q")).toBe("반도체");
    expect(query.get("style")).toBe("active");
    expect(query.get("issuer")).toBe("삼성자산운용");
    expect(query.get("sort")).toBe("aum");
    expect(parseListState(query)).toEqual(custom);
  });

  it("동시 매집 상태가 기본값 생략과 읽기·쓰기 왕복을 지킨다", () => {
    const empty = new URLSearchParams();
    writeAccumulationState(empty, DEFAULT_ACCUMULATION_STATE);
    expect(empty.toString()).toBe("");
    expect(parseAccumulationState(empty)).toEqual(DEFAULT_ACCUMULATION_STATE);

    const query = new URLSearchParams();
    const custom = {
      direction: "sell" as const,
      window: "20" as const,
      scope: "all" as const,
      filters: ["added", "multi", "surge"] as const,
      selected: "000660",
      order: null,
      limit: "50" as const,
      scale: "lin" as const,
      zoom: "hi" as const,
    };
    writeAccumulationState(query, custom);
    expect(query.toString()).toBe("dir=sell&win=20&scope=all&f=added%2Cmulti%2Csurge&n=50&sc=lin&z=hi&sel=000660");
    expect(parseAccumulationState(query)).toEqual(custom);

    const legacy = new URLSearchParams("dir=sell&win=20&scope=all&f=added,multi&sel=000660");
    expect(parseAccumulationState(legacy)).toEqual({
      direction: "sell",
      window: "20",
      scope: "all",
      filters: ["added", "multi"],
      selected: "000660",
      order: null,
      limit: "20",
      scale: "log",
      zoom: "all",
    });
  });

  it("자금 흐름 상태가 기간·방향·대상·필터·정렬을 왕복한다", () => {
    const empty = new URLSearchParams();
    writeFlowState(empty, DEFAULT_FLOW_STATE);
    expect(empty.toString()).toBe("");
    expect(parseFlowState(empty)).toEqual(DEFAULT_FLOW_STATE);

    const query = new URLSearchParams();
    const custom = {
      window: "20" as const,
      direction: "inflow" as const,
      scope: "catalog" as const,
      filters: ["streak", "large"] as const,
      order: { key: "aum", descending: true },
    };
    writeFlowState(query, custom);
    expect(query.get("win")).toBe("20");
    expect(query.get("dir")).toBe("inflow");
    expect(query.get("scope")).toBe("catalog");
    expect(query.get("f")).toBe("streak,large");
    expect(query.get("order")).toBe("-aum");
    expect(parseFlowState(query)).toEqual(custom);
  });

  it("구성·편입 변경·좌수·역추적 상태가 왕복하고 기본값은 생략한다", () => {
    const holdingsQuery = new URLSearchParams();
    writeHoldingsState(holdingsQuery, DEFAULT_HOLDINGS_STATE);
    expect(holdingsQuery.toString()).toBe("");
    writeHoldingsState(holdingsQuery, { lens: "ma", order: null });
    expect(holdingsQuery.toString()).toBe("lens=ma");
    expect(parseHoldingsState(holdingsQuery)).toEqual({ lens: "ma", order: null });

    const historyQuery = new URLSearchParams();
    writeHistoryState(historyQuery, DEFAULT_HISTORY_STATE);
    expect(historyQuery.toString()).toBe("");
    const customHistory = { pair: "2026-11-14", xray: "off" as const, kind: "added" as const, fullRange: true, order: null };
    writeHistoryState(historyQuery, customHistory);
    expect(parseHistoryState(historyQuery)).toEqual(customHistory);

    const sharesQuery = new URLSearchParams();
    writeSharesState(sharesQuery, DEFAULT_SHARES_STATE);
    expect(sharesQuery.toString()).toBe("");
    const customShares = { days: "120" as const, overlays: ["aum", "shares"] as const, order: null };
    writeSharesState(sharesQuery, customShares);
    expect(sharesQuery.get("days")).toBe("120");
    expect(sharesQuery.get("ov")).toBe("shares,aum");
    expect(parseSharesState(sharesQuery)).toEqual({ days: "120", overlays: ["shares", "aum"], order: null });

    const reverseQuery = new URLSearchParams();
    writeReverseState(reverseQuery, DEFAULT_REVERSE_STATE);
    expect(reverseQuery.toString()).toBe("");
    writeReverseState(reverseQuery, { stock: "005930", hstyle: "passive", order: null });
    expect(parseReverseState(reverseQuery)).toEqual({ stock: "005930", hstyle: "passive", order: null });
  });

  it("모르는 값과 잘못된 조각은 기본값으로 읽는다", () => {
    const bogus = new URLSearchParams(
      "style=weird&sort=nope&dir=sideways&win=999&scope=mars&f=bogus,,added,added&n=100&sc=exp&z=mars&lens=x&xray=yes&kind=bad&range=partial&days=7&ov=unknown&view=grid&hstyle=bad&order=-",
    );
    expect(parseListState(bogus)).toEqual(DEFAULT_LIST_STATE);
    expect(parseAccumulationState(bogus)).toEqual({ ...DEFAULT_ACCUMULATION_STATE, filters: ["added"] });
    expect(parseFlowState(bogus)).toEqual(DEFAULT_FLOW_STATE);
    expect(parseHoldingsState(bogus)).toEqual(DEFAULT_HOLDINGS_STATE);
    expect(parseHistoryState(bogus)).toEqual(DEFAULT_HISTORY_STATE);
    expect(parseSharesState(bogus)).toEqual(DEFAULT_SHARES_STATE);
    expect(parseOverlapState(bogus, ["444200", "091160"])).toEqual(DEFAULT_OVERLAP_STATE);
    expect(parseReverseState(bogus)).toEqual(DEFAULT_REVERSE_STATE);
    expect(parseOrder(bogus)).toBeNull();
  });

  it("겹침 cmp가 바구니 밖이거나 같은 코드면 null로 읽고 쓰지 않는다", () => {
    const basket = ["444200", "091160"];
    expect(parseOverlapState(new URLSearchParams("cmp=444200:091160&view=butterfly"), basket)).toEqual({
      cmp: { rowCode: "444200", columnCode: "091160" },
      view: "butterfly",
    });
    expect(parseOverlapState(new URLSearchParams("cmp=444200:426030"), basket).cmp).toBeNull();
    expect(parseOverlapState(new URLSearchParams("cmp=444200:444200"), basket).cmp).toBeNull();
    expect(parseOverlapState(new URLSearchParams("cmp=444200"), basket).cmp).toBeNull();

    const query = new URLSearchParams();
    writeOverlapState(query, { cmp: { rowCode: "444200", columnCode: "426030" }, view: "three" }, basket);
    expect(query.toString()).toBe("");
    writeOverlapState(query, { cmp: { rowCode: "444200", columnCode: "091160" }, view: "butterfly" }, basket);
    expect(query.get("cmp")).toBe("444200:091160");
    expect(query.get("view")).toBe("butterfly");
  });

  it("탭 전용 키 정리 시 목록 키와 공통 키는 남기고 탭 키만 지운다", () => {
    const query = new URLSearchParams(
      "code=444200&tab=accumulation&basket=444200,091160&q=반도체&style=active&issuer=삼성&sort=aum&dir=sell&win=20&scope=all&f=added&n=50&sc=lin&z=hi&sel=000660&lens=ma&xray=off&kind=buy&range=full&pair=2026-11-14&days=20&ov=aum&cmp=444200:091160&view=butterfly&hstyle=active&stock=005930&order=-weight",
    );
    clearTabSpecificParams(query);
    expect(query.toString()).toBe("code=444200&tab=accumulation&basket=444200%2C091160&q=%EB%B0%98%EB%8F%84%EC%B2%B4&style=active&issuer=%EC%82%BC%EC%84%B1&sort=aum");
  });

  it("탭 전용 키가 다른 탭 파서에는 영향을 주지 않고 옛 주소와 호환된다", () => {
    const legacyHistory = new URLSearchParams("code=444200&tab=history&pair=2026-11-14");
    expect(parseHistoryState(legacyHistory)).toEqual({
      pair: "2026-11-14",
      xray: "on",
      kind: "all",
      fullRange: false,
      order: null,
    });
    expect(parseHoldingsState(legacyHistory)).toEqual(DEFAULT_HOLDINGS_STATE);

    const legacyReverse = new URLSearchParams("tab=reverse&stock=005930");
    expect(parseReverseState(legacyReverse)).toEqual({ stock: "005930", hstyle: "all", order: null });
    expect(parseFlowState(legacyReverse)).toEqual(DEFAULT_FLOW_STATE);

    const orderQuery = new URLSearchParams();
    writeOrder(orderQuery, { key: "weight", descending: true });
    expect(orderQuery.get("order")).toBe("-weight");
    expect(parseOrder(orderQuery)).toEqual({ key: "weight", descending: true });
    writeOrder(orderQuery, { key: "name", descending: false });
    expect(orderQuery.get("order")).toBe("name");
    expect(parseOrder(orderQuery)).toEqual({ key: "name", descending: false });
  });
});
