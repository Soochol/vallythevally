import { describe, expect, test } from "vitest";
import { expectedChartGeometry } from "./expectedChartGeometry";
import type { ActiveViSession } from "./model";

const START = 1_700_000_000;

function viSession(expectedSeries: ActiveViSession["expectedSeries"], elapsedSec = 100): ActiveViSession {
  return {
    kind: "vi",
    sessionKey: "vi:005930:krx:up:1",
    market: "krx",
    direction: "up",
    tone: "up",
    badgeFull: "상승 VI",
    badgeMarket: "KRX",
    badgeShort: "VI▲",
    fullLabel: "상승 VI · KRX",
    triggerPrice: 77_000,
    startedAt: START,
    elapsedSec,
    remainingSec: Math.max(0, 120 - elapsedSec),
    durationSec: 120,
    expectedSeries,
    trapAlert: null,
    outcomeLabel: "해제가",
  };
}

const draw = (session: ActiveViSession, over: { readonly ended?: boolean; readonly outcomePrice?: number | null } = {}) =>
  expectedChartGeometry({ session, previousClose: 70_000, width: 374, height: 120, ended: false, outcomePrice: null, ...over });

describe("expectedChartGeometry", () => {
  test("점이 없으면 그릴 것이 없다", () => {
    expect(draw(viSession([]))).toBeNull();
  });

  test("한 구간에 여러 점이 오면 마지막 값 하나로 묶는다", () => {
    const everySecond = Array.from({ length: 100 }, (_, i) => ({ t: START + i, price: 77_000 + i, qty: 100 + i }));
    const geometry = draw(viSession(everySecond))!;
    expect(geometry.bars).toHaveLength(24);
    expect(geometry.bars.filter((bar) => bar.now)).toEqual([geometry.bars.at(-1)]);
  });

  test("끝점은 마지막 값을 받은 때가 아니라 지금까지 지난 시간에 놓인다", () => {
    const geometry = draw(viSession([{ t: START + 5, price: 77_200, qty: 100 }], 75))!;
    expect(geometry.tip.x).toBe(180);
    expect(draw(viSession([{ t: START + 75, price: 77_200, qty: 100 }], 120), { ended: true })!.tip.x).toBe(180);
  });

  test("기준가는 예상가 범위에서 가까울 때만 보인다", () => {
    expect(draw(viSession([{ t: START + 5, price: 77_200, qty: 100 }]))!.reference).toMatchObject({ label: "발동", price: 77_000 });
    expect(draw(viSession([{ t: START + 5, price: 90_000, qty: 100 }]))!.reference).toBeNull();
  });

  test("기준가 이름표는 끝점의 반대쪽에 두고 막대와 겹치지 않는다", () => {
    const above = draw(viSession([{ t: START + 5, price: 76_800, qty: 900 }]))!;
    expect(above.reference!.labelY).toBeLessThan(above.reference!.y);
    expect(above.tip.y).toBeGreaterThan(above.reference!.y);
    expect(above.reference!.labelY).toBeGreaterThanOrEqual(11);

    const below = draw(viSession([{ t: START + 5, price: 77_200, qty: 900 }]))!;
    expect(below.reference!.labelY).toBeGreaterThan(below.reference!.y);
    expect(below.tip.y).toBeLessThan(below.reference!.y);
    expect(below.reference!.labelY).toBeLessThan(Math.min(...below.bars.map((bar) => bar.y)));
  });

  test("값은 모두 그래프 안에 있고 선은 거래량 막대와 겹치지 않는다", () => {
    const geometry = draw(viSession([{ t: START + 5, price: 77_000, qty: 900 }, { t: START + 60, price: 78_000, qty: 300 }]))!;
    const barTop = Math.min(...geometry.bars.map((bar) => bar.y));
    expect(geometry.reference!.y).toBeLessThan(barTop);
    expect(geometry.reference!.labelY).toBeGreaterThanOrEqual(12);
    expect(geometry.tip.y).toBeGreaterThanOrEqual(0);
  });

  test("수량이 모두 0이면 막대를 그리지 않고, 종료 뒤에는 실제 체결가 자리를 준다", () => {
    const session = viSession([{ t: START + 5, price: 77_200, qty: 0 }]);
    expect(draw(session)!.bars).toEqual([]);
    expect(draw(session)!.outcome).toBeNull();
    expect(draw(session, { ended: true, outcomePrice: 77_400 })!.outcome).not.toBeNull();
  });
});
