import { describe, expect, test } from "vitest";
import { confirmedStops, holdStops, nextConfirmAt, NO_STOPS, STOP_GRACE_MS, type StreamStopCause, WHOLE_LINK } from "./realtimeStops";

const stopped = (...entries: [string, StreamStopCause][]) => new Map(entries);

describe("멈춤을 알리기까지의 유예", () => {
  test("유예 안에 돌아온 끊김은 알리지 않는다", () => {
    const held = holdStops(new Map(), stopped(["069500", "down"]), 0);
    expect(confirmedStops(held, STOP_GRACE_MS - 1)).toBe(NO_STOPS);
    const recovered = holdStops(held, stopped(), STOP_GRACE_MS - 1);
    expect(confirmedStops(recovered, STOP_GRACE_MS * 2)).toBe(NO_STOPS);
  });

  test("유예를 넘긴 종목만 알리고 다음 확인 시각을 준다", () => {
    const first = holdStops(new Map(), stopped(["069500", "down"]), 0);
    const held = holdStops(first, stopped(["069500", "rejected"], ["005930", "down"]), 5_000);
    expect(confirmedStops(held, STOP_GRACE_MS)).toEqual({ symbols: ["069500"], wholeLink: false, connectionLimited: false });
    expect(nextConfirmAt(held, STOP_GRACE_MS)).toBe(5_000 + STOP_GRACE_MS);
    expect(nextConfirmAt(held, 5_000 + STOP_GRACE_MS)).toBeNull();
  });

  test("전체 연결과 동시 연결 상한을 구분한다", () => {
    const held = holdStops(new Map(), stopped([WHOLE_LINK, "down"], ["005930", "connection_limit"]), 0);
    expect(confirmedStops(held, STOP_GRACE_MS)).toEqual({ symbols: ["005930"], wholeLink: true, connectionLimited: true });
  });
});
