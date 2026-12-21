import { expect, test } from "vitest";
import { CALENDAR_PERIODS, MINUTE_PERIODS } from "../../lib/symbol";
import { periodGroup } from "./periodGroup";

test.each(MINUTE_PERIODS)("%s 차트의 기본 범위는 모든 분봉이다", (period) => {
  expect(periodGroup(period)).toEqual(["1m", "3m", "5m", "10m", "15m", "30m", "60m", "120m", "240m"]);
});

test.each(CALENDAR_PERIODS)("%s 차트의 기본 범위는 그 봉 주기 하나다", (period) => {
  expect(periodGroup(period)).toEqual([period]);
});
