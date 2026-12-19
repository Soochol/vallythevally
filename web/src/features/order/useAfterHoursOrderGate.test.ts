import { afterEach, describe, expect, test, vi } from "vitest";
import { useServerClock } from "../../api/serverClock";
import { capabilitiesOf } from "../../orders/order/orderCapabilities";
import { afterHoursGateNow } from "./useAfterHoursOrderGate";

const KIWOOM = capabilitiesOf("kiwoom");
const kstMs = (hour: number, minute: number, second: number): number => Date.UTC(2026, 10, 18, hour - 9, minute, second);

describe("afterHoursGateNow", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useServerClock.setState({ serverTimeOrigin: null });
  });

  test("누르는 순간의 서버 시각으로 닫힘과 열림을 다시 판정한다", () => {
    useServerClock.setState({ serverTimeOrigin: kstMs(15, 59, 57) });
    const elapsed = vi.spyOn(performance, "now");
    elapsed.mockReturnValue(0);
    expect(afterHoursGateNow(KIWOOM).kind).toBe("open");
    elapsed.mockReturnValue(4_000);
    expect(afterHoursGateNow(KIWOOM)).toMatchObject({ kind: "closed", title: "다음 거래일 08:30 장전 시간외에 열립니다" });
  });
});
