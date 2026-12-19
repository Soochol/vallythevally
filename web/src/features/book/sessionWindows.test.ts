import { expect, test } from "vitest";
import { afterHoursSessionAt, CLOSING_BOOK_NOTE, closingBookNote, isNxtAfterAuction, isRegularSession, tradesAlongsideNxt, visibleAfterHours, visibleExpected } from "./sessionWindows";

const at = (date: string, clock: string): number => Date.parse(`${date}T${clock}+09:00`) / 1000;
const WEDNESDAY = "2026-11-18";
const SATURDAY = "2026-11-21";
const EXPECTED = { price: 32_950, qty: 3_279 };

test("시가 동시호가 08:55에 프레임과 지금이 모두 안에 있으면 예상체결이 보인다", () => {
  const time = at(WEDNESDAY, "08:55:00");
  expect(visibleExpected(time, time, EXPECTED)).toEqual(EXPECTED);
});

test("08:49:59는 통합 보기에서 보이지 않고 KRX 보기에서는 08:30부터 보인다", () => {
  const time = at(WEDNESDAY, "08:49:59");
  expect(visibleExpected(time, time, EXPECTED)).toBeNull();
  expect(visibleExpected(at(WEDNESDAY, "08:29:59"), at(WEDNESDAY, "08:29:59"), EXPECTED, null, "krx", true)).toBeNull();
  expect(visibleExpected(at(WEDNESDAY, "08:30:00"), at(WEDNESDAY, "08:30:00"), EXPECTED, null, "krx", true)).toEqual(EXPECTED);
  expect(visibleExpected(time, time, EXPECTED, null, "krx", true)).toEqual(EXPECTED);
});

test("09:00:00은 보이지 않는다", () => {
  const time = at(WEDNESDAY, "09:00:00");
  expect(visibleExpected(time, time, EXPECTED)).toBeNull();
});

test("프레임 08:59:50이 지금 09:00:30에는 보이지 않는다", () => {
  expect(visibleExpected(at(WEDNESDAY, "08:59:50"), at(WEDNESDAY, "09:00:30"), EXPECTED)).toBeNull();
});

test("종가 동시호가 15:25에는 보인다", () => {
  const time = at(WEDNESDAY, "15:25:00");
  expect(visibleExpected(time, time, EXPECTED)).toEqual(EXPECTED);
});

test("15:30:00은 KRX 체결 전 15:33까지 보이고 체결 후에는 보이지 않는다", () => {
  const t1530 = at(WEDNESDAY, "15:30:00");
  const t153010 = at(WEDNESDAY, "15:30:10");
  const t153020 = at(WEDNESDAY, "15:30:20");
  const t1533 = at(WEDNESDAY, "15:33:00");
  expect(visibleExpected(t1530, t1530, EXPECTED)).toEqual(EXPECTED);
  expect(visibleExpected(t153010, t153010, EXPECTED)).toEqual(EXPECTED);
  expect(visibleExpected(t1530, t1530, EXPECTED, null, "combined", false, t1530)).toBeNull();
  expect(visibleExpected(t1533, t1533, EXPECTED)).toBeNull();
  expect(visibleExpected(t153010, t153020, EXPECTED, null, "combined", true, t153020)).toBeNull();
  expect(visibleExpected(t153020, t153020, EXPECTED, null, "combined", true, t153020)).toEqual(EXPECTED);
});

test("시가 동시호가 프레임이 종가 동시호가의 지금에는 보이지 않는다", () => {
  expect(visibleExpected(at(WEDNESDAY, "08:55:00"), at(WEDNESDAY, "15:25:00"), EXPECTED)).toBeNull();
});

test("예상체결이 null이거나 가격이 0이면 보이지 않는다", () => {
  const time = at(WEDNESDAY, "08:55:00");
  expect(visibleExpected(time, time, null)).toBeNull();
  expect(visibleExpected(time, time, { price: 0, qty: 100 })).toBeNull();
});

test("조회 호가처럼 프레임 시각이 없으면 보이지 않는다", () => {
  expect(visibleExpected(null, at(WEDNESDAY, "08:55:00"), EXPECTED)).toBeNull();
});

test("토요일 08:55는 보이지 않는다", () => {
  const time = at(SATURDAY, "08:55:00");
  expect(visibleExpected(time, time, EXPECTED)).toBeNull();
});

const totalsAt = (date: string, clock: string) => ({ t: at(date, clock), askQty: 13_770, bidQty: 0 });

test("장전 시간외 종가 08:35에 값의 시각과 지금이 모두 안에 있으면 보인다", () => {
  const totals = totalsAt(WEDNESDAY, "08:35:00");
  expect(visibleAfterHours(totals, totals.t, "combined", false)).toEqual(totals);
});

test("시간외 잔량 08:40:00은 지금 08:40:30에 보인다", () => {
  const totals = totalsAt(WEDNESDAY, "08:40:00");
  expect(visibleAfterHours(totals, at(WEDNESDAY, "08:40:30"), "combined", false)).toEqual(totals);
});

test("시간외 잔량 08:40:00은 지금 08:41:00에 보이지 않는다", () => {
  expect(visibleAfterHours(totalsAt(WEDNESDAY, "08:40:00"), at(WEDNESDAY, "08:41:00"), "combined", false)).toBeNull();
});

test("시간외 잔량 08:29:59는 보이지 않는다", () => {
  const totals = totalsAt(WEDNESDAY, "08:29:59");
  expect(visibleAfterHours(totals, totals.t, "combined", false)).toBeNull();
});

test("장후 시간외 종가 15:45에는 보인다", () => {
  const totals = totalsAt(WEDNESDAY, "15:45:00");
  expect(visibleAfterHours(totals, totals.t, "combined", false)).toEqual(totals);
});

test("장전 시간외 잔량은 장후 시간외 종가의 지금에는 보이지 않는다", () => {
  expect(visibleAfterHours(totalsAt(WEDNESDAY, "08:35:00"), at(WEDNESDAY, "15:45:00"), "combined", false)).toBeNull();
});

test("토요일 08:35는 시간외 잔량이 보이지 않는다", () => {
  const totals = totalsAt(SATURDAY, "08:35:00");
  expect(visibleAfterHours(totals, totals.t, "combined", false)).toBeNull();
});

test("시간외 잔량이 없으면 보이지 않는다", () => {
  expect(visibleAfterHours(null, at(WEDNESDAY, "08:35:00"), "combined", false)).toBeNull();
});

test("NXT 애프터마켓 동시호가 15:30~15:40은 NXT 가능 종목의 nxt·combined에서만 예상체결이 보인다", () => {
  const time = at(WEDNESDAY, "15:35:00");
  expect(isNxtAfterAuction(time, "nxt", true)).toBe(true);
  expect(isNxtAfterAuction(time, "combined", true)).toBe(true);
  expect(isNxtAfterAuction(time, "krx", true)).toBe(false);
  expect(isNxtAfterAuction(time, "combined", false)).toBe(false);
  expect(isNxtAfterAuction(at(WEDNESDAY, "15:40:00"), "nxt", true)).toBe(false);
  expect(visibleExpected(time, time, EXPECTED, null, "nxt", true)).toEqual(EXPECTED);
  expect(visibleExpected(time, time, EXPECTED, null, "combined", true)).toEqual(EXPECTED);
  expect(visibleExpected(time, time, EXPECTED, null, "krx", true)).toBeNull();
  expect(visibleExpected(time, time, EXPECTED, null, "combined", false)).toBeNull();
  expect(visibleExpected(at(WEDNESDAY, "15:30:00"), at(WEDNESDAY, "15:30:00"), EXPECTED, null, "nxt", true)).toEqual(EXPECTED);
  expect(visibleExpected(at(WEDNESDAY, "15:39:59"), at(WEDNESDAY, "15:39:59"), EXPECTED, null, "combined", true)).toEqual(EXPECTED);
  expect(visibleExpected(at(WEDNESDAY, "15:40:00"), at(WEDNESDAY, "15:40:00"), EXPECTED, null, "nxt", true)).toBeNull();
});

test("NXT 단독 거래소에서는 KRX 동시호가와 KRX 시간외 종가 잔량이 보이지 않는다", () => {
  const open = at(WEDNESDAY, "08:55:00");
  const close = at(WEDNESDAY, "15:25:00");
  expect(visibleExpected(open, open, EXPECTED, null, "nxt", true)).toBeNull();
  expect(visibleExpected(close, close, EXPECTED, null, "nxt", true)).toBeNull();
  expect(visibleAfterHours(totalsAt(WEDNESDAY, "08:35:00"), at(WEDNESDAY, "08:35:00"), "nxt", false)).toBeNull();
  expect(visibleAfterHours(totalsAt(WEDNESDAY, "15:45:00"), at(WEDNESDAY, "15:45:00"), "nxt", false)).toBeNull();
});

test("NXT 가능 종목의 통합 거래소에서는 NXT 프리·애프터마켓과 겹치는 KRX 시간외 종가 잔량이 보이지 않고, KRX 단독·NXT 불가 종목에서는 보인다", () => {
  const pre = totalsAt(WEDNESDAY, "08:35:00");
  const after = totalsAt(WEDNESDAY, "15:52:00");
  expect(visibleAfterHours(pre, pre.t, "combined", true)).toBeNull();
  expect(visibleAfterHours(after, after.t, "combined", true)).toBeNull();
  expect(visibleAfterHours(pre, pre.t, "krx", true)).toEqual(pre);
  expect(visibleAfterHours(after, after.t, "krx", true)).toEqual(after);
  expect(visibleAfterHours(pre, pre.t, "combined", false)).toEqual(pre);
  expect(visibleAfterHours(after, after.t, "combined", false)).toEqual(after);
});

test("NXT와 같이 거래되는 보기는 NXT 거래소와, NXT 가능 종목의 통합 보기다", () => {
  expect(tradesAlongsideNxt("nxt", false)).toBe(true);
  expect(tradesAlongsideNxt("nxt", null)).toBe(true);
  expect(tradesAlongsideNxt("combined", true)).toBe(true);
  expect(tradesAlongsideNxt("combined", false)).toBe(false);
  expect(tradesAlongsideNxt("combined", null)).toBe(false);
  expect(tradesAlongsideNxt("krx", true)).toBe(false);
});

test("마감 호가 표시는 NXT 미지원 종목에서 같은 날 15:30 뒤에 15:30 분의 호가일 때만 나온다", () => {
  const regular = at(WEDNESDAY, "15:29:58");
  expect(closingBookNote(regular, at(WEDNESDAY, "15:29:59"), false)).toBeNull();
  expect(closingBookNote(regular, at(WEDNESDAY, "15:30:00"), false)).toBe(CLOSING_BOOK_NOTE);
  expect(closingBookNote(at(WEDNESDAY, "15:30:00"), at(WEDNESDAY, "18:00:00"), false)).toBe(CLOSING_BOOK_NOTE);
  expect(closingBookNote(regular, at(WEDNESDAY, "15:30:00"), true)).toBeNull();
  expect(closingBookNote(undefined, at(WEDNESDAY, "15:30:00"), false)).toBeNull();
  expect(closingBookNote(regular, at("2026-11-19", "09:00:00"), false)).toBeNull();
  expect(closingBookNote(at(WEDNESDAY, "16:00:01"), at(WEDNESDAY, "16:00:02"), false)).toBeNull();
});

test.each([
  ["08:55:00", null],
  ["15:25:00", null],
  ["10:00:00", { active: true, triggeredAt: null }],
] as const)("전날 %s의 예상체결은 다음 날 같은 시각에 보이지 않는다", (clock, vi) => {
  expect(visibleExpected(at("2026-11-18", clock), at("2026-11-19", clock), EXPECTED, vi)).toBeNull();
  expect(visibleExpected(at("2026-11-19", clock), at("2026-11-19", clock), EXPECTED, vi)).toEqual(EXPECTED);
});

test.each(["08:35:00", "15:45:00"])("전날 %s의 시간외 종가 잔량은 다음 날 같은 시각에 보이지 않는다", (clock) => {
  expect(visibleAfterHours(totalsAt("2026-11-18", clock), at("2026-11-19", clock), "combined", false)).toBeNull();
  expect(visibleAfterHours(totalsAt("2026-11-19", clock), at("2026-11-19", clock), "combined", false)).not.toBeNull();
});

test.each([
  ["08:29:59", null],
  ["08:30:00", "pre"],
  ["08:40:59", "pre"],
  ["08:41:00", null],
  ["15:29:59", null],
  ["15:30:00", "post"],
  ["16:00:59", "post"],
  ["16:01:00", null],
] as const)("%s의 시간외 구간은 %s다", (clock, session) => {
  expect(afterHoursSessionAt(at(WEDNESDAY, clock))).toBe(session);
});

test("주말에는 휴대폰 시간외 잔량이 보이지 않는다", () => {
  const saturday = totalsAt(SATURDAY, "08:35:00");
  expect(visibleAfterHours(saturday, saturday.t, "combined", false)).toBeNull();
});

test("주말에는 시간외 구간이 없다", () => {
  expect(afterHoursSessionAt(at(SATURDAY, "08:35:00"))).toBeNull();
});

test("개장 지연일(수능 10:00~16:30)은 시간외 구간과 노출 창이 09:30~09:41과 16:30~17:01로 이동한다", () => {
  const csat = { openMinute: 600, closeMinute: 990 };
  expect(afterHoursSessionAt(at(WEDNESDAY, "08:35:00"), csat)).toBeNull();
  expect(afterHoursSessionAt(at(WEDNESDAY, "09:30:00"), csat)).toBe("pre");
  expect(afterHoursSessionAt(at(WEDNESDAY, "09:40:59"), csat)).toBe("pre");
  expect(afterHoursSessionAt(at(WEDNESDAY, "09:41:00"), csat)).toBeNull();
  expect(afterHoursSessionAt(at(WEDNESDAY, "15:45:00"), csat)).toBeNull();
  expect(afterHoursSessionAt(at(WEDNESDAY, "16:30:00"), csat)).toBe("post");
  expect(afterHoursSessionAt(at(WEDNESDAY, "17:00:59"), csat)).toBe("post");
  expect(afterHoursSessionAt(at(WEDNESDAY, "17:01:00"), csat)).toBeNull();

  const pre = totalsAt(WEDNESDAY, "09:35:00");
  const post = totalsAt(WEDNESDAY, "16:45:00");
  expect(visibleAfterHours(pre, pre.t, "combined", false, csat)).toEqual(pre);
  expect(visibleAfterHours(post, post.t, "combined", false, csat)).toEqual(post);
  expect(visibleAfterHours(totalsAt(WEDNESDAY, "15:45:00"), at(WEDNESDAY, "15:45:00"), "combined", false, csat)).toBeNull();
});

test("08:00~20:00 밖의 사용자 지정 거래시간에서도 평일 시간외 구간과 노출이 동작하고 주말은 null을 유지한다", () => {
  const extended = { openMinute: 8 * 60, closeMinute: 20 * 60 };
  expect(afterHoursSessionAt(at(WEDNESDAY, "07:29:59"), extended)).toBeNull();
  expect(afterHoursSessionAt(at(WEDNESDAY, "07:30:00"), extended)).toBe("pre");
  expect(afterHoursSessionAt(at(WEDNESDAY, "07:40:59"), extended)).toBe("pre");
  expect(afterHoursSessionAt(at(WEDNESDAY, "07:41:00"), extended)).toBeNull();
  expect(afterHoursSessionAt(at(WEDNESDAY, "20:00:00"), extended)).toBe("post");
  expect(afterHoursSessionAt(at(WEDNESDAY, "20:30:59"), extended)).toBe("post");
  expect(afterHoursSessionAt(at(WEDNESDAY, "20:31:00"), extended)).toBeNull();
  expect(afterHoursSessionAt(at(SATURDAY, "07:35:00"), extended)).toBeNull();
  expect(afterHoursSessionAt(at(SATURDAY, "20:15:00"), extended)).toBeNull();

  const earlyPre = totalsAt(WEDNESDAY, "07:35:00");
  const latePost = totalsAt(WEDNESDAY, "20:15:00");
  expect(visibleAfterHours(earlyPre, earlyPre.t, "combined", false, extended)).toEqual(earlyPre);
  expect(visibleAfterHours(latePost, latePost.t, "combined", false, extended)).toEqual(latePost);
  expect(visibleAfterHours(totalsAt(SATURDAY, "07:35:00"), at(SATURDAY, "07:35:00"), "combined", false, extended)).toBeNull();
});

test("개장 지연일(수능 10:00~16:30)은 마감 호가 안내·정규장·예상체결·NXT 애프터 동시호가가 10:00~16:30으로 이동한다", () => {
  const csat = { openMinute: 600, closeMinute: 990 };

  expect(closingBookNote(at(WEDNESDAY, "15:29:58"), at(WEDNESDAY, "15:30:00"), false, csat)).toBeNull();
  expect(closingBookNote(at(WEDNESDAY, "16:29:58"), at(WEDNESDAY, "16:29:59"), false, csat)).toBeNull();
  expect(closingBookNote(at(WEDNESDAY, "16:29:58"), at(WEDNESDAY, "16:30:00"), false, csat)).toBe("16:30 마감 호가");
  expect(closingBookNote(at(WEDNESDAY, "16:30:00"), at(WEDNESDAY, "18:00:00"), false, csat)).toBe("16:30 마감 호가");
  expect(closingBookNote(at(WEDNESDAY, "16:31:00"), at(WEDNESDAY, "18:00:00"), false, csat)).toBeNull();

  expect(isRegularSession(at(WEDNESDAY, "09:59:59"), csat)).toBe(false);
  expect(isRegularSession(at(WEDNESDAY, "10:00:00"), csat)).toBe(true);
  expect(isRegularSession(at(WEDNESDAY, "15:30:00"), csat)).toBe(true);
  expect(isRegularSession(at(WEDNESDAY, "16:19:59"), csat)).toBe(true);
  expect(isRegularSession(at(WEDNESDAY, "16:20:00"), csat)).toBe(false);

  expect(visibleExpected(at(WEDNESDAY, "08:55:00"), at(WEDNESDAY, "08:55:00"), EXPECTED, null, "combined", false, null, csat)).toBeNull();
  expect(visibleExpected(at(WEDNESDAY, "09:55:00"), at(WEDNESDAY, "09:55:00"), EXPECTED, null, "combined", false, null, csat)).toEqual(EXPECTED);
  expect(visibleExpected(at(WEDNESDAY, "16:25:00"), at(WEDNESDAY, "16:25:00"), EXPECTED, null, "combined", false, null, csat)).toEqual(EXPECTED);
  expect(visibleExpected(at(WEDNESDAY, "16:30:10"), at(WEDNESDAY, "16:30:10"), EXPECTED, null, "combined", false, at(WEDNESDAY, "16:30:10"), csat)).toBeNull();

  expect(isNxtAfterAuction(at(WEDNESDAY, "15:35:00"), "nxt", true, false, csat)).toBe(false);
  expect(isNxtAfterAuction(at(WEDNESDAY, "16:35:00"), "nxt", true, false, csat)).toBe(true);
  expect(isNxtAfterAuction(at(WEDNESDAY, "16:40:00"), "nxt", true, false, csat)).toBe(false);
});
