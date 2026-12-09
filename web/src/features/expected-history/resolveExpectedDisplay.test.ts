import { describe, expect, it } from "vitest";
import type { Venue } from "../../api/generated/Venue";
import type { ViState } from "../../api/generated/ViState";
import { type ExpectedDisplayInput, resolveExpectedDisplay } from "./resolveExpectedDisplay";

const at = (date: string, clock: string): number => Date.parse(`${date}T${clock}+09:00`) / 1000;
const WEDNESDAY = "2026-11-18";
const SATURDAY = "2026-11-21";
const EXPECTED = { price: 70_300, qty: 12_400 };

const viOf = (market: ViState["market"], triggeredAt: number | null, active = true): ViState => ({
  symbol: "005930",
  market,
  active,
  direction: "up",
  triggerPrice: 70_000,
  base: 69_000,
  triggeredAt,
  releasedAt: null,
});

function shownAt(clock: string, venue: Venue, overrides: Partial<ExpectedDisplayInput> = {}, date = WEDNESDAY): boolean {
  const time = at(date, clock);
  const result = resolveExpectedDisplay({
    live: true,
    frameTime: time,
    expected: EXPECTED,
    nowSeconds: time,
    venue,
    nxtEnabled: true,
    krxVi: null,
    nxtVi: null,
    hiddenByRelay: false,
    ...overrides,
  });
  return result.expected !== null;
}

describe("resolveExpectedDisplay 판정 표", () => {
  it.each([
    ["08:29:59", false, false, false],
    ["08:30:00", true, false, false],
    ["08:49:59", true, false, false],
    ["08:50:00", true, true, false],
    ["08:59:59", true, true, false],
    ["09:00:00", false, false, false],
    ["15:19:59", false, false, false],
    ["15:20:00", true, true, false],
    ["15:29:59", true, true, false],
    ["15:30:00", false, true, true],
    ["15:39:59", false, true, true],
    ["15:40:00", false, false, false],
  ] as const)("%s: KRX %s · 통합 %s · NXT %s", (clock, krx, combined, nxt) => {
    expect(shownAt(clock, "krx")).toBe(krx);
    expect(shownAt(clock, "combined")).toBe(combined);
    expect(shownAt(clock, "nxt")).toBe(nxt);
  });

  it("NXT 거래 종목이 아니면 애프터 동시호가에 통합·NXT 보기에서도 보이지 않는다", () => {
    expect(shownAt("15:35:00", "combined", { nxtEnabled: false })).toBe(false);
    expect(shownAt("15:35:00", "nxt", { nxtEnabled: false })).toBe(false);
  });

  it("프레임이 앞 구간 것이면 보이지 않는다", () => {
    const base = { frameTime: at(WEDNESDAY, "08:55:00") };
    expect(shownAt("15:25:00", "combined", base)).toBe(false);
    expect(shownAt("09:00:30", "combined", { frameTime: at(WEDNESDAY, "08:59:50") })).toBe(false);
    expect(shownAt("08:55:30", "combined", base)).toBe(true);
  });

  it("휴장일·복기·키 없는 중계·프레임 시각 없음·가격 0이면 보이지 않는다", () => {
    expect(shownAt("08:55:00", "combined", {}, SATURDAY)).toBe(false);
    expect(shownAt("08:55:00", "combined", { live: false })).toBe(false);
    expect(shownAt("08:55:00", "combined", { hiddenByRelay: true })).toBe(false);
    expect(shownAt("08:55:00", "combined", { frameTime: null })).toBe(false);
    expect(shownAt("08:55:00", "combined", { expected: { price: 0, qty: 10 } })).toBe(false);
    expect(shownAt("08:55:00", "combined", { expected: null })).toBe(false);
  });

  it("평소 시간에도 VI가 발동 중이면 그 VI 거래소 보기에서 보인다", () => {
    const triggeredAt = at(WEDNESDAY, "10:00:00");
    const krxVi = viOf("krx", triggeredAt);
    const nxtVi = viOf("nxt", triggeredAt);
    expect(shownAt("10:00:30", "krx", { krxVi })).toBe(true);
    expect(shownAt("10:00:30", "krx", { nxtVi })).toBe(false);
    expect(shownAt("10:00:30", "nxt", { nxtVi })).toBe(true);
    expect(shownAt("10:00:30", "nxt", { krxVi })).toBe(false);
    expect(shownAt("10:00:30", "combined", { nxtVi })).toBe(true);
    expect(shownAt("10:00:30", "combined", { krxVi })).toBe(true);
    expect(shownAt("10:00:30", "combined")).toBe(false);
  });

  it("통합 보기에서 KRX가 먼저 발동한 VI를 NXT VI보다 우선한다", () => {
    const krxVi = viOf("krx", at(WEDNESDAY, "10:00:00"));
    const nxtVi = viOf("nxt", at(WEDNESDAY, "10:00:10"));
    const result = resolveExpectedDisplay({
      live: true,
      frameTime: at(WEDNESDAY, "10:00:30"),
      expected: EXPECTED,
      nowSeconds: at(WEDNESDAY, "10:00:30"),
      venue: "combined",
      nxtEnabled: true,
      krxVi,
      nxtVi,
      hiddenByRelay: false,
    });
    expect(result.venueVi).toBe(krxVi);
    expect(result.activeVi).toBe(krxVi);
  });

  it("KRX 동시호가 경계에서 지금과 프레임이 어긋나도 NXT VI가 통합 보기의 KRX 동시호가 프레임을 가로채지 않는다", () => {
    const opening = viOf("nxt", at(WEDNESDAY, "08:49:30"));
    expect(shownAt("08:49:59", "combined", { nxtVi: opening, frameTime: at(WEDNESDAY, "08:50:00") })).toBe(false);
    const closing = viOf("nxt", at(WEDNESDAY, "15:29:30"));
    expect(shownAt("15:30:00", "combined", { nxtVi: closing, frameTime: at(WEDNESDAY, "15:29:59") })).toBe(false);
    expect(shownAt("15:30:00", "combined", { nxtVi: closing })).toBe(true);
  });

  it("VI가 풀렸으면 activeVi는 비고 venueVi는 남는다", () => {
    const released = viOf("krx", at(WEDNESDAY, "10:00:00"), false);
    const result = resolveExpectedDisplay({
      live: true,
      frameTime: at(WEDNESDAY, "10:05:00"),
      expected: EXPECTED,
      nowSeconds: at(WEDNESDAY, "10:05:00"),
      venue: "krx",
      nxtEnabled: true,
      krxVi: released,
      nxtVi: null,
      hiddenByRelay: false,
    });
    expect(result.activeVi).toBeNull();
    expect(result.venueVi).toBe(released);
    expect(result.expected).toBeNull();
  });
});
