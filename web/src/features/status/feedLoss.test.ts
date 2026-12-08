import { expect, test } from "vitest";
import { isRealFeedLoss } from "./feedLoss";

const at = (day: string, clock: string) => Date.parse(`${day}T${clock}+09:00`) / 1000;
const judge = (nowSec: number, extra: { closedToday?: boolean; offline?: boolean } = {}) => ({ nowSec, closedToday: extra.closedToday, offline: extra.offline ?? false });

test.each([
  ["07:59:59", false],
  ["08:00:00", true],
  ["15:45:00", true],
  ["19:59:59", true],
  ["20:00:00", false],
  ["21:29:16", false],
])("평일 %s의 끊김 판정은 %s다", (clock, real) => {
  expect(isRealFeedLoss(judge(at("2026-11-09", clock)))).toBe(real);
});

test("휴장일과 주말의 장중 시각은 끊김으로 보지 않는다", () => {
  expect(isRealFeedLoss(judge(at("2026-11-09", "10:00:00"), { closedToday: true }))).toBe(false);
  expect(isRealFeedLoss(judge(at("2026-11-08", "10:00:00")))).toBe(false);
});

test("장 밖이라도 동시 연결 상한과 브라우저 오프라인은 끊김이다", () => {
  expect(isRealFeedLoss(judge(at("2026-11-09", "21:00:00")), "connection_limit")).toBe(true);
  expect(isRealFeedLoss(judge(at("2026-11-09", "21:00:00"), { offline: true }))).toBe(true);
});
