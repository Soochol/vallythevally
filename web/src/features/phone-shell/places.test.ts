import { describe, expect, it } from "vitest";
import {
  PHONE_PLACES,
  PHONE_TABS,
  phoneHeaderTitle,
  type PhoneLocationFallbacks,
  type PhonePlaceId,
  type PhoneTabId,
  placeById,
  placesOfTab,
  resolvePhoneLocation,
} from "./places";

const FALLBACKS: PhoneLocationFallbacks = { marketTab: "rotation", flowTab: "program", rankTab: "losers" };

const resolve = (address: string, fallbacks: PhoneLocationFallbacks = FALLBACKS) => {
  const url = new URL(address, "https://phone.test");
  return resolvePhoneLocation(url.pathname, url.search, fallbacks);
};

describe("휴대폰 자리 표", () => {
  it.each<[string, PhoneTabId, PhonePlaceId, string | null]>([
    ["/", "market", "today", null],
    ["/?screen=home", "market", "today", null],
    ["/?tab=home", "market", "today", null],
    ["/brief", "market", "brief", null],
    ["/calendar", "market", "calendar", null],
    ["/heatmap", "market", "heatmap", null],
    ["/heatmap?view=list&zoom=semiconductor", "market", "heatmap", null],
    ["/market?view=flow", "market", "flow", "index"],
    ["/market?view=ranking", "market", "flow", "index"],
    ["/market?view=time", "market", "flow", "index"],
    ["/market?view=investors", "market", "flow", "index"],
    ["/market?view=money", "market", "flow", "index"],
    ["/market?view=funds", "market", "flow", "index"],
    ["/market?section=flow", "market", "flow", "index"],
    ["/market?view=rotation", "market", "rotation", null],
    ["/market?section=rotation", "market", "rotation", null],
    ["/market?view=breadth", "market", "breadth", null],
    ["/market?section=breadth", "market", "breadth", null],
    ["/market?view=disclosures", "market", "breadth", null],
    ["/market", "market", "rotation", null],
    ["/?screen=flow", "market", "flow", "program"],
    ["/?screen=flow&section=whale", "market", "flow", "whale"],
    ["/?screen=flow&section=program", "market", "flow", "program"],
    ["/?screen=flow&section=investors", "market", "flow", "investors"],
    ["/?screen=flow&section=unknown", "market", "flow", "whale"],
    ["/etf", "market", "etf", null],
    ["/etf?code=069500&tab=history", "market", "etf", null],
    ["/etf?tab=flows", "market", "etf", null],
    ["/?screen=watch", "watch", "watch", null],
    ["/?screen=watch&section=table", "watch", "watch", "table"],
    ["/?screen=watch&section=map", "watch", "watch", "map"],
    ["/?screen=watch&section=edit", "watch", "watch", "edit"],
    ["/?tab=watch", "watch", "watch", null],
    ["/?screen=find", "find", "search", null],
    ["/?screen=find&section=screener", "find", "screener", null],
    ["/?screen=rank", "rank", "losers", null],
    ["/?screen=rank&section=tradeAmount", "rank", "tradeAmount", null],
    ["/?screen=rank&section=gainers", "rank", "gainers", null],
    ["/?screen=rank&section=whale", "rank", "whale", null],
    ["/?screen=rank&section=program", "rank", "program", null],
    ["/?screen=rank&section=unknown", "rank", "tradeAmount", null],
    ["/?screen=explore", "rank", "losers", null],
    ["/?screen=explore&section=gainers", "rank", "gainers", null],
    ["/?tab=explore", "rank", "losers", null],
    ["/?screen=me", "me", "menu", null],
    ["/?screen=me&section=settings", "me", "settings", null],
    ["/?screen=me&section=display", "me", "settings", "display"],
    ["/?screen=chat", "me", "chat", null],
    ["/journal", "me", "journal", null],
    ["/journal/analytics", "me", "journal", null],
    ["/backtest", "me", "backtest", null],
    ["/board", "me", "board", null],
    ["/board/post-1", "me", "board", null],
    ["/requests", "me", "requests", null],
    ["/requests/request-1", "me", "requests", null],
    ["/ops", "me", "ops", null],
  ])("%s는 %s 칸의 %s 보기로 열린다", (address, tab, place, section) => {
    expect(resolve(address)).toEqual({ kind: "place", place, section });
    expect(placeById(place).tab).toBe(tab);
  });

  it.each([
    ["/?screen=stock&code=000660&section=book", "000660", "book"],
    ["/?screen=stock&code=000660&section=info&list=watch", "000660", "info"],
    ["/?screen=chart&code=000660", "000660", "chart"],
    ["/?symbol=035420", "035420", null],
    ["/chart", null, "chart"],
    ["/chart?symbol=035420", "035420", "chart"],
  ])("%s는 종목 화면이다", (address, symbol, section) => {
    const location = resolve(address);
    expect(location.kind).toBe("stock");
    if (location.kind !== "stock") return;
    expect(location.route.symbol).toBe(symbol);
    expect(location.route.section).toBe(section);
  });

  it("시장 화면이 없는 구성은 빈 주소를 종목으로 연다", () => {
    expect(resolve("/", { ...FALLBACKS, hasHomeScreen: false }).kind).toBe("stock");
  });

  it("자리의 주소를 다시 읽으면 그 자리가 나온다", () => {
    for (const place of PHONE_PLACES) {
      const location = resolve(place.href);
      expect(location.kind === "place" ? location.place : location.kind).toBe(place.id);
    }
  });

  it("하단 다섯 칸의 순서와 이름 줄의 순서가 정해져 있다", () => {
    expect(PHONE_TABS.map((tab) => tab.label)).toEqual(["시장", "관심", "찾기", "순위", "내 것"]);
    expect(placesOfTab("market", false).map((place) => place.label)).toEqual(["오늘", "시황", "캘린더", "히트맵", "수급", "업종", "등락", "ETF"]);
    expect(placesOfTab("rank", false).map((place) => place.label)).toEqual(["거래대금", "상승", "하락", "고래", "프로그램"]);
    expect(placesOfTab("find", false).map((place) => place.label)).toEqual(["종목 찾기", "조건검색"]);
  });

  it.each([
    [false, {}, []],
    [true, {}, []],
    [false, { signedIn: true, operator: true }, []],
    [true, { signedIn: true }, ["요청사항"]],
    [true, { operator: true }, ["운영"]],
    [true, { signedIn: true, operator: true }, ["요청사항", "운영"]],
  ])("요청사항과 운영은 공개 %s, 권한 %o에서 %o만 보인다", (publicMode, visibility, shown) => {
    const labels = placesOfTab("me", publicMode, visibility).map((place) => place.label);
    expect(labels.filter((label) => label === "요청사항" || label === "운영")).toEqual(shown);
  });

  it.each<[PhonePlaceId, string, string | undefined]>([
    ["today", "/", undefined],
    ["brief", "/brief", undefined],
    ["calendar", "/calendar", undefined],
    ["heatmap", "/heatmap", undefined],
    ["etf", "/etf", undefined],
    ["flow", "/market", undefined],
    ["watch", "/", "관심종목"],
    ["search", "/", "찾기"],
    ["screener", "/", "찾기"],
    ["tradeAmount", "/", "순위"],
    ["menu", "/", "내 것"],
    ["chat", "/", "채팅"],
    ["journal", "/journal", "매매 복기"],
    ["journal", "/journal/analytics", "수익 현황"],
    ["backtest", "/backtest", "백테스트"],
    ["board", "/board", "게시판"],
    ["requests", "/requests", "요청사항"],
    ["ops", "/ops", "운영"],
    ["settings", "/", "설정"],
  ])("%s 자리(%s)의 머리 제목은 %s이고 시장 자리는 로고를 낸다", (place, pathname, title) => {
    expect(phoneHeaderTitle(placeById(place), pathname)).toBe(title);
  });
});
