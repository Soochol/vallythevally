import { expect, test } from "vitest";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { WEEKDAY_CALENDAR } from "../../lib/tradingCalendar";
import { type ExpectedFill, isRegularSession, visibleExpected } from "./sessionWindows";

const at = (date: string, clock: string): number => Date.parse(`${date}T${clock}+09:00`) / 1000;
const WEDNESDAY = "2026-11-18";
const shownExpected = (
  frame: UnixSeconds | null,
  now: UnixSeconds,
  expected: ExpectedFill,
  vi: Parameters<typeof visibleExpected>[3],
  venue: Venue = "combined",
  nxtEnabled = false,
  krxClosedAt: UnixSeconds | null = null,
) => visibleExpected(frame, now, expected, vi, { venue, nxtEnabled, krxClosedAt, calendar: WEEKDAY_CALENDAR });
const EXPECTED = { price: 32_950, qty: 3_279 };
const TRIGGERED = at(WEDNESDAY, "10:00:00");
const ACTIVE = { active: true, triggeredAt: TRIGGERED };

test("VI 중이면 발동 뒤에 온 프레임의 예상체결이 보인다", () => {
  expect(shownExpected(TRIGGERED, TRIGGERED + 5, EXPECTED, ACTIVE)).toEqual(EXPECTED);
  expect(shownExpected(TRIGGERED + 60, TRIGGERED + 60, EXPECTED, ACTIVE)).toEqual(EXPECTED);
});

test("발동 전 프레임과 해제 뒤와 값이 없는 프레임의 예상체결은 보이지 않는다", () => {
  expect(shownExpected(TRIGGERED - 1, TRIGGERED + 5, EXPECTED, ACTIVE)).toBeNull();
  expect(shownExpected(TRIGGERED + 200, TRIGGERED + 200, EXPECTED, { active: false, triggeredAt: TRIGGERED })).toBeNull();
  expect(shownExpected(TRIGGERED + 60, TRIGGERED + 60, EXPECTED, null)).toBeNull();
  expect(shownExpected(TRIGGERED + 60, TRIGGERED + 60, { price: 0, qty: 1 }, ACTIVE)).toBeNull();
  expect(shownExpected(null, TRIGGERED, EXPECTED, ACTIVE)).toBeNull();
});

test("정규장은 평일 09:00부터 15:20 전까지다", () => {
  expect(["08:59:59", "09:00:00", "15:19:59", "15:20:00"].map((clock) => isRegularSession(at(WEDNESDAY, clock), WEEKDAY_CALENDAR))).toEqual([false, true, true, false]);
  expect(isRegularSession(at("2026-11-21", "10:00:00"), WEEKDAY_CALENDAR)).toBe(false);
});

test("combined 보기에서 활성 NXT VI는 KRX 동시호가 시각 프레임의 예상체결을 경계에서 가로채지 않는다", () => {
  const nxtClosingVi = { active: true, market: "nxt" as const, triggeredAt: at(WEDNESDAY, "15:19:30") };
  expect(shownExpected(at(WEDNESDAY, "15:20:00"), at(WEDNESDAY, "15:19:59"), EXPECTED, nxtClosingVi, "combined", true)).toBeNull();
  expect(shownExpected(at(WEDNESDAY, "15:29:59"), at(WEDNESDAY, "15:30:00"), EXPECTED, { active: true, market: "nxt" as const, triggeredAt: at(WEDNESDAY, "15:29:30") }, "combined", true, at(WEDNESDAY, "15:30:00"))).toBeNull();
  expect(shownExpected(at(WEDNESDAY, "08:50:00"), at(WEDNESDAY, "08:49:59"), EXPECTED, { active: true, market: "nxt" as const, triggeredAt: at(WEDNESDAY, "08:49:30") }, "combined", true)).toBeNull();
  expect(shownExpected(at(WEDNESDAY, "08:59:59"), at(WEDNESDAY, "09:00:00"), EXPECTED, { active: true, market: "nxt" as const, triggeredAt: at(WEDNESDAY, "08:59:30") }, "combined", true)).toBeNull();
  expect(shownExpected(at(WEDNESDAY, "15:30:00"), at(WEDNESDAY, "15:30:00"), EXPECTED, { active: true, market: "nxt" as const, triggeredAt: at(WEDNESDAY, "15:29:30") }, "combined", true, at(WEDNESDAY, "15:30:00"))).toEqual(EXPECTED);
});
