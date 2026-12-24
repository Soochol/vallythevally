import { describe, expect, it } from "vitest";
import type { ShownAfterHours } from "../book/afterHoursSlot";
import type { StripTotals } from "../book/bookModel";
import { footerTotals, footerViewOf, totalLabel } from "./footerView";

const LIVE_PRE: ShownAfterHours = { slot: { session: "pre", day: 20_500 }, live: true };
const IDLE_POST: ShownAfterHours = { slot: { session: "post", day: 20_500 }, live: false };
const base = { replay: { kind: "live" }, venue: "combined", nxtEnabled: false, shown: LIVE_PRE, choice: null, now: "regular" } as const;

describe("footerViewOf", () => {
  it("진행 중이면 시간외, 아니면 정규장이 처음 모양이다", () => {
    expect(footerViewOf(base)).toEqual({ kind: "afterHours", session: "pre" });
    expect(footerViewOf({ ...base, shown: IDLE_POST })).toEqual({ kind: "regular", session: "post", now: "regular" });
  });

  it("NXT에서도 거래되는 종목의 통합 보기는 진행 중이어도 정규장이고 KRX 보기는 시간외다", () => {
    expect(footerViewOf({ ...base, nxtEnabled: true })).toEqual({ kind: "regular", session: "pre", now: "regular" });
    expect(footerViewOf({ ...base, nxtEnabled: true, venue: "krx" })).toEqual({ kind: "afterHours", session: "pre" });
  });

  it("종목 정보를 아직 모르면 정규장이고 알게 되면 규칙을 따른다", () => {
    expect(footerViewOf({ ...base, nxtEnabled: null })).toEqual({ kind: "regular", session: "pre", now: "regular" });
    expect(footerViewOf({ ...base, nxtEnabled: false })).toEqual({ kind: "afterHours", session: "pre" });
  });

  it("사용자가 고른 것이 기본값보다 먼저다", () => {
    expect(footerViewOf({ ...base, choice: "regular" })).toEqual({ kind: "regular", session: "pre", now: "regular" });
    expect(footerViewOf({ ...base, shown: IDLE_POST, choice: "afterHours" })).toEqual({ kind: "afterHours", session: "post" });
    expect(footerViewOf({ ...base, nxtEnabled: true, choice: "afterHours" })).toEqual({ kind: "afterHours", session: "pre" });
  });

  it("NXT 보기는 고른 것과 관계없이 전환할 수 없는 정규장이다", () => {
    expect(footerViewOf({ ...base, venue: "nxt", choice: "afterHours" })).toEqual({ kind: "fixedRegular", now: "regular" });
    expect(footerViewOf({ ...base, venue: "nxt" })).toEqual({ kind: "fixedRegular", now: "regular" });
  });

  it("복기 시각을 알면 지나간 호가든 자료 없는 구간이든 복기 보기이고 시각을 모르면 전환할 수 없는 정규장이다", () => {
    expect(footerViewOf({ ...base, replay: { kind: "past", at: 1_800_000_000 }, choice: "afterHours" })).toEqual({ kind: "replay", at: 1_800_000_000, gap: false });
    expect(footerViewOf({ ...base, replay: { kind: "none", at: 1_800_000_000, gap: false }, choice: "afterHours" })).toEqual({ kind: "replay", at: 1_800_000_000, gap: false });
    expect(footerViewOf({ ...base, replay: { kind: "none", at: 1_800_000_000, gap: true }, choice: "afterHours" })).toEqual({ kind: "replay", at: 1_800_000_000, gap: true });
    expect(footerViewOf({ ...base, replay: { kind: "none", at: null, gap: false }, choice: "afterHours" })).toEqual({ kind: "fixedRegular", now: "regular" });
  });
});

describe("footerTotals", () => {
  const regular: StripTotals = { ask: 90, bid: 140, source: "regular", description: null };

  it("정규장 보기는 정규 총잔량이다", () => {
    expect(footerTotals({ kind: "regular", session: "pre", now: "regular" }, regular, { t: 1, askQty: 5, bidQty: 6 })).toBe(regular);
  });

  it("시간외 모양은 시간외 잔량이고 정규 총잔량은 설명에 둔다", () => {
    expect(footerTotals({ kind: "afterHours", session: "pre" }, regular, { t: 1, askQty: 13_770, bidQty: 0 })).toEqual({
      ask: 13_770,
      bid: 0,
      source: "afterHours",
      description: "시간외 종가 잔량 · 정규 총잔량 매도 90 · 매수 140",
    });
  });

  it("시간외 값이 없으면 값 없음이다", () => {
    expect(footerTotals({ kind: "afterHours", session: "post" }, regular, null)).toEqual({ ask: null, bid: null, source: "afterHours", description: null });
  });
});

describe("totalLabel", () => {
  it("화면 읽기 프로그램용 이름에 쪽과 구간이 들어간다", () => {
    expect(totalLabel("ask", { kind: "regular", session: "pre", now: "regular" }, 1_234)).toBe("매도 총잔량 1,234");
    expect(totalLabel("bid", { kind: "afterHours", session: "post" }, 0)).toBe("장후 시간외 매수 총잔량 0");
    expect(totalLabel("bid", { kind: "afterHours", session: "pre" }, null)).toBe("장전 시간외 매수 총잔량 없음");
  });
});
