import { expect, test } from "vitest";
import { kstMidnightUnix } from "../replay/replayModel";
import { formatCountdown, secondsToBarEnd } from "./barCountdown";

const OPEN = kstMidnightUnix("20261109") + 9 * 3600;

test("봉이 시작한 때부터 끝날 때까지 남은 초를 센다", () => {
  expect(secondsToBarEnd(OPEN, 300, OPEN)).toBe(300);
  expect(secondsToBarEnd(OPEN, 300, OPEN + 149)).toBe(151);
});

test("체결이 없어 다음 봉이 아직 없어도 지금 구간의 끝까지 센다", () => {
  expect(secondsToBarEnd(OPEN, 300, OPEN + 310)).toBe(290);
});

test("마지막 봉이 오늘 것이 아니면 세지 않는다", () => {
  expect(secondsToBarEnd(OPEN, 300, OPEN + 86_400)).toBeNull();
  expect(secondsToBarEnd(OPEN, 300, OPEN - 1)).toBeNull();
});

test("한 시간이 넘으면 시간도 적는다", () => {
  expect([formatCountdown(7), formatCountdown(151), formatCountdown(3_725)]).toEqual(["00:07", "02:31", "1:02:05"]);
});
