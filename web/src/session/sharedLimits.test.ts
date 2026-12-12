import { afterEach, expect, test } from "vitest";
import { missingFromRanges } from "../chart/quotes/coverage";
import { useServerModeStore } from "../api/serverMode";
import { earliestHistoryDay, LOCAL_MICRO_RANGE_DAYS, LOCAL_WATCH_MICRO_CHUNK, microRangeDays, PUBLIC_MICRO_RANGE_DAYS, PUBLIC_WATCH_MICRO_CHUNK, watchMicroChunk } from "./sharedLimits";

afterEach(() => useServerModeStore.setState({ kind: "local" }));

test("공개 모드는 서버 공용 상한에 맞춰 미시 지표를 10일, 관심종목 미시를 40종목씩 나누고 투자자별 자료는 서버 366일 하한보다 하루 안쪽까지만 묻는다", () => {
  const now = Date.parse("2026-11-09T10:00:00+09:00");
  expect([microRangeDays(), watchMicroChunk(), earliestHistoryDay(now)]).toEqual([LOCAL_MICRO_RANGE_DAYS, LOCAL_WATCH_MICRO_CHUNK, null]);
  useServerModeStore.setState({ kind: "public" });
  expect([microRangeDays(), watchMicroChunk(), earliestHistoryDay(now)]).toEqual([PUBLIC_MICRO_RANGE_DAYS, PUBLIC_WATCH_MICRO_CHUNK, "2025-11-09"]);
  expect(missingFromRanges({ from: "2026-10-01", to: "2026-10-25" }, [], microRangeDays())).toEqual([
    { from: "2026-10-16", to: "2026-10-25" },
    { from: "2026-10-06", to: "2026-10-15" },
    { from: "2026-10-01", to: "2026-10-05" },
  ]);
});
