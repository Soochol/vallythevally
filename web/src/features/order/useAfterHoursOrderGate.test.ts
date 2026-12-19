import { afterEach, describe, expect, test, vi } from "vitest";
import { useServerClock } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { capabilitiesOf } from "../../orders/order/orderCapabilities";
import { afterHoursGateNow } from "./useAfterHoursOrderGate";

const KIWOOM = capabilitiesOf("kiwoom");
const kstMs = (year: number, month: number, day: number, hour: number, minute: number, second: number): number =>
  Date.UTC(year, month - 1, day, hour - 9, minute, second);

describe("afterHoursGateNow", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useServerClock.setState({ serverTimeOrigin: null });
    useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
  });

  test("누르는 순간의 서버 시각으로 닫힘과 열림을 다시 판정한다", () => {
    useServerClock.setState({ serverTimeOrigin: kstMs(2026, 11, 18, 15, 59, 57) });
    const elapsed = vi.spyOn(performance, "now");
    elapsed.mockReturnValue(0);
    expect(afterHoursGateNow(KIWOOM).kind).toBe("open");
    elapsed.mockReturnValue(4_000);
    expect(afterHoursGateNow(KIWOOM)).toMatchObject({ kind: "closed", title: "다음 거래일 08:30 장전 시간외에 열립니다" });
  });

  test("달력 저장소의 tradingHours를 반영해 개장 지연일 판정을 바꾼다", () => {
    useServerCalendarStore.setState({
      closedDays: [],
      openOverrides: [],
      tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } },
    });
    const elapsed = vi.spyOn(performance, "now");
    elapsed.mockReturnValue(0);

    useServerClock.setState({ serverTimeOrigin: kstMs(2026, 11, 19, 15, 45, 0) });
    expect(afterHoursGateNow(KIWOOM)).toEqual({
      kind: "closed",
      reason: "hours",
      title: "장후 시간외는 16:30에 열립니다 (16:30~17:00)",
    });

    useServerClock.setState({ serverTimeOrigin: kstMs(2026, 11, 19, 16, 45, 0) });
    expect(afterHoursGateNow(KIWOOM)).toEqual({
      kind: "open",
      session: "post",
      fillsFrom: null,
      until: "17:00",
    });
  });
});
