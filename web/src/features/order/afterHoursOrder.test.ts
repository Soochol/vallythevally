import { describe, expect, test } from "vitest";
import { MARKET_SESSION_BOUNDARIES_KST, marketSessionBoundariesFor } from "../../api/serverClock";
import { capabilitiesOf } from "../../orders/order/orderCapabilities";
import {
  AFTER_HOURS_ORDER_RULES,
  afterHoursAcceptedText,
  afterHoursButtonText,
  afterHoursOrderGate,
  afterHoursOrderRules,
  afterHoursPriceHint,
  afterHoursQuantityReference,
  afterHoursTypeHint,
  closePriceOf,
  UNSUPPORTED_AFTER_HOURS_TEXT,
} from "./afterHoursOrder";

const kst = (hour: number, minute: number, second = 0): number => Date.UTC(2026, 10, 18, hour - 9, minute, second) / 1000;
const KIWOOM = capabilitiesOf("kiwoom");
const KIS = capabilitiesOf("kis");

const gateAt = (hour: number, minute: number, second = 0, closedToday = false) => afterHoursOrderGate({ now: kst(hour, minute, second), closedToday, capabilities: KIWOOM });

describe("afterHoursOrderGate", () => {
  test("장전은 08:30부터 08:40 전까지 열려 있고 체결 시작 안내가 없다", () => {
    expect(gateAt(8, 30)).toEqual({ kind: "open", session: "pre", fillsFrom: null, until: "08:40" });
    expect(gateAt(8, 39, 59)).toEqual({ kind: "open", session: "pre", fillsFrom: null, until: "08:40" });
  });

  test("장후는 15:30부터 16:00 전까지 열리고 15:40 전에는 체결 시작 시각을 알린다", () => {
    expect(gateAt(15, 30)).toEqual({ kind: "open", session: "post", fillsFrom: "15:40", until: "16:00" });
    expect(gateAt(15, 39, 59)).toEqual({ kind: "open", session: "post", fillsFrom: "15:40", until: "16:00" });
    expect(gateAt(15, 40)).toEqual({ kind: "open", session: "post", fillsFrom: null, until: "16:00" });
    expect(gateAt(15, 59, 59)).toEqual({ kind: "open", session: "post", fillsFrom: null, until: "16:00" });
  });

  test("접수 구간 밖에서는 잠기고 다음에 열리는 시각을 title로 준다", () => {
    expect(gateAt(8, 29, 59)).toEqual({ kind: "closed", reason: "hours", title: "장전 시간외는 08:30에 열립니다 (08:30~08:40)" });
    expect(gateAt(8, 40)).toEqual({ kind: "closed", reason: "hours", title: "장후 시간외는 15:30에 열립니다 (15:30~16:00)" });
    expect(gateAt(10, 0)).toEqual({ kind: "closed", reason: "hours", title: "장후 시간외는 15:30에 열립니다 (15:30~16:00)" });
    expect(gateAt(16, 0)).toEqual({ kind: "closed", reason: "hours", title: "다음 거래일 08:30 장전 시간외에 열립니다" });
  });

  test("휴장일에는 접수 시각이어도 잠긴다", () => {
    expect(gateAt(15, 45, 0, true)).toEqual({ kind: "closed", reason: "hours", title: "휴장일에는 낼 수 없습니다 · 다음 거래일 08:30 장전 시간외에 열립니다" });
  });

  test("시간외 종가를 지원하지 않는 계좌는 시각과 상관없이 이유와 함께 잠긴다", () => {
    expect(afterHoursOrderGate({ now: kst(15, 45), closedToday: false, capabilities: KIS })).toEqual({ kind: "closed", reason: "unsupported", title: UNSUPPORTED_AFTER_HOURS_TEXT });
  });

  test("개장 지연일(수능 10:00~16:30)은 장전·장후 접수와 체결 시작 시각이 모두 1시간 늦춰진다", () => {
    const csat = { openMinute: 600, closeMinute: 990 };
    const csatAt = (hour: number, minute: number, second = 0) =>
      afterHoursOrderGate({ now: kst(hour, minute, second), closedToday: false, capabilities: KIWOOM, hours: csat });
    expect(csatAt(8, 35)).toEqual({ kind: "closed", reason: "hours", title: "장전 시간외는 09:30에 열립니다 (09:30~09:40)" });
    expect(csatAt(9, 30)).toEqual({ kind: "open", session: "pre", fillsFrom: null, until: "09:40" });
    expect(csatAt(9, 39, 59)).toEqual({ kind: "open", session: "pre", fillsFrom: null, until: "09:40" });
    expect(csatAt(9, 40)).toEqual({ kind: "closed", reason: "hours", title: "장후 시간외는 16:30에 열립니다 (16:30~17:00)" });
    expect(csatAt(15, 45)).toEqual({ kind: "closed", reason: "hours", title: "장후 시간외는 16:30에 열립니다 (16:30~17:00)" });
    expect(csatAt(16, 30)).toEqual({ kind: "open", session: "post", fillsFrom: "16:40", until: "17:00" });
    expect(csatAt(16, 39, 59)).toEqual({ kind: "open", session: "post", fillsFrom: "16:40", until: "17:00" });
    expect(csatAt(16, 40)).toEqual({ kind: "open", session: "post", fillsFrom: null, until: "17:00" });
    expect(csatAt(16, 59, 59)).toEqual({ kind: "open", session: "post", fillsFrom: null, until: "17:00" });
    expect(csatAt(17, 0)).toEqual({ kind: "closed", reason: "hours", title: "다음 거래일 08:30 장전 시간외에 열립니다" });
  });

  test("신년 첫 거래일(10:00~15:30)은 장전만 09:30~09:40으로 밀리고 장후는 15:30~16:00을 유지한다", () => {
    const newYear = { openMinute: 600, closeMinute: 930 };
    const at = (hour: number, minute: number, second = 0) =>
      afterHoursOrderGate({ now: kst(hour, minute, second), closedToday: false, capabilities: KIWOOM, hours: newYear });
    expect(at(8, 35)).toEqual({ kind: "closed", reason: "hours", title: "장전 시간외는 09:30에 열립니다 (09:30~09:40)" });
    expect(at(9, 30)).toEqual({ kind: "open", session: "pre", fillsFrom: null, until: "09:40" });
    expect(at(9, 40)).toEqual({ kind: "closed", reason: "hours", title: "장후 시간외는 15:30에 열립니다 (15:30~16:00)" });
    expect(at(15, 35)).toEqual({ kind: "open", session: "post", fillsFrom: "15:40", until: "16:00" });
    expect(at(15, 45)).toEqual({ kind: "open", session: "post", fillsFrom: null, until: "16:00" });
    expect(at(16, 0)).toEqual({ kind: "closed", reason: "hours", title: "다음 거래일 08:30 장전 시간외에 열립니다" });
  });
});

describe("종가와 글자", () => {
  test("장전은 전일 종가를, 장후는 당일 KRX 종가를 쓰고 모르면 null이다", () => {
    const closes = { previousClose: 70_000, krxClose: 69_500 };
    expect(closePriceOf("pre", closes)).toBe(70_000);
    expect(closePriceOf("post", closes)).toBe(69_500);
    expect(closePriceOf("post", { previousClose: 70_000, krxClose: null })).toBeNull();
    expect(closePriceOf("pre", { previousClose: null, krxClose: 69_500 })).toBeNull();
  });

  test("주문 유형 안내는 마감 시각을, 장후 15:40 전에는 체결 시작을 말한다", () => {
    expect(afterHoursTypeHint({ kind: "open", session: "post", fillsFrom: null, until: "16:00" })).toBe("장후 · 16:00까지");
    expect(afterHoursTypeHint({ kind: "open", session: "post", fillsFrom: "15:40", until: "16:00" })).toBe("장후 · 15:40 체결 시작");
    expect(afterHoursTypeHint({ kind: "open", session: "pre", fillsFrom: null, until: "08:40" })).toBe("장전 · 08:40까지");
  });

  test("가격 줄 안내와 버튼 글자", () => {
    expect(afterHoursPriceHint("post")).toBe("당일 종가 · KRX");
    expect(afterHoursPriceHint("pre")).toBe("전일 종가 · KRX");
    expect(afterHoursButtonText("post", "매수", 10, 695_000)).toBe("장후 시간외 매수 10주 · 695,000원");
  });

  test("접수 글자에 종가, 설정 경로 알림, 체결 시작을 붙인다", () => {
    expect(afterHoursAcceptedText("매수", 10, { session: "post", closePrice: 69_500, fillsFrom: "15:40", routeNote: "설정 경로 대신 KRX로 보냄" }))
      .toBe("장후 시간외 매수 10주 접수 · 당일 종가 69,500원 · 설정 경로 대신 KRX로 보냄 · 15:40부터 체결");
    expect(afterHoursAcceptedText("매도", 3, { session: "pre", closePrice: null, fillsFrom: null, routeNote: null })).toBe("장전 시간외 매도 3주 접수");
  });
});

describe("afterHoursQuantityReference", () => {
  const closes = { previousClose: 70_000, krxClose: 69_500 };
  const open = afterHoursOrderGate({ now: kst(15, 45), closedToday: false, capabilities: KIWOOM });
  const shut = afterHoursOrderGate({ now: kst(10, 0), closedToday: false, capabilities: KIWOOM });

  test("시간외 보기에서 시간외가 열려 있으면 종가가 기준가이고 1,000만원은 143주다", () => {
    const reference = afterHoursQuantityReference({ afterHoursView: true, gate: open, closes, currentPrice: 70_000 });
    expect(reference).toEqual({ price: 69_500, closeBasis: "당일 종가" });
    expect(Math.floor(10_000_000 / reference.price!)).toBe(143);
  });

  test("시계 보기나 닫힌 시간에는 현재가가 기준가이고 1,000만원은 142주다", () => {
    const clockView = afterHoursQuantityReference({ afterHoursView: false, gate: open, closes, currentPrice: 70_000 });
    expect(clockView).toEqual({ price: 70_000, closeBasis: null });
    expect(Math.floor(10_000_000 / clockView.price!)).toBe(142);
    expect(afterHoursQuantityReference({ afterHoursView: true, gate: shut, closes, currentPrice: 70_000 }).closeBasis).toBeNull();
  });

  test("종가를 아직 모르면 현재가를 기준가로 둔다", () => {
    expect(afterHoursQuantityReference({ afterHoursView: true, gate: open, closes: { previousClose: 70_000, krxClose: null }, currentPrice: 70_000 }).closeBasis).toBeNull();
  });
});

describe("접수 구간과 시장 경계 시계", () => {
  test("접수 시작·마감·체결 시작 시각은 모두 시장 경계 시계에 들어 있어 그 순간 화면이 바뀐다", () => {
    const boundaries = new Set(MARKET_SESSION_BOUNDARIES_KST);
    const seconds = Object.values(AFTER_HOURS_ORDER_RULES).flatMap((rule) => [rule.from, rule.until, rule.fillsFrom]).filter((second) => second !== null);
    expect(seconds).toHaveLength(5);
    for (const second of seconds) expect(boundaries.has(second), String(second)).toBe(true);
  });

  test("개장 지연일(수능)의 접수 시작·마감·체결 시작 시각 5개가 모두 해당 날짜 경계 시계에 들어 있다", () => {
    const csat = { openMinute: 600, closeMinute: 990 };
    const boundaries = new Set(marketSessionBoundariesFor(csat));
    const seconds = Object.values(afterHoursOrderRules(csat))
      .flatMap((rule) => [rule.from, rule.until, rule.fillsFrom])
      .filter((second) => second !== null);
    expect(seconds).toHaveLength(5);
    for (const second of seconds) expect(boundaries.has(second), String(second)).toBe(true);
  });
});
