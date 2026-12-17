// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import { kstDateOf } from "../barJump";
import { toChartTime } from "../../lib/time";
import { DrawingSurface } from "./DrawingSurface";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

resetDomAfterEach();

describe("DrawingSurface barTimeAt", () => {
  test("F6: 칸 왼쪽 끝에서 잰 좌표로 봉을 찾고 우측 가격축 위 클릭은 null을 반환한다", () => {
    installDomShims();
    const bars: Bar[] = [
      { t: 1000, o: 100, h: 110, l: 90, c: 105, v: 10 },
      { t: 2000, o: 105, h: 115, l: 95, c: 110, v: 10 },
      { t: 3000, o: 110, h: 120, l: 100, c: 115, v: 10 },
      { t: 4000, o: 115, h: 125, l: 105, c: 120, v: 10 },
      { t: 5000, o: 120, h: 130, l: 110, c: 125, v: 10 },
    ];
    const coordinateToLogical = vi.fn((x: number) => Math.floor(x / 20));
    const el = document.createElement("div");
    el.getBoundingClientRect = () => ({
      left: 100,
      top: 50,
      right: 600,
      bottom: 450,
      width: 500,
      height: 400,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    });

    const surface = Object.create(DrawingSurface.prototype) as DrawingSurface;
    Object.defineProperty(surface, "host", {
      value: {
        el,
        bars: () => bars,
        chart: {
          timeScale: () => ({ width: () => 440, coordinateToLogical }),
        },
      },
    });

    expect(surface.barTimeAt({ x: 100 + 25, y: 200 })).toBe(2000);
    expect(coordinateToLogical).toHaveBeenLastCalledWith(25);

    expect(surface.barTimeAt({ x: 100 + 450, y: 200 })).toBeNull();

    expect(surface.barTimeAt({ x: 100 + 65, y: 200 })).toBe(4000);
    expect(coordinateToLogical).toHaveBeenLastCalledWith(65);
  });

  test("pointAt과 barTimeAt이 같은 봉 시각을 가리키고 우측 가격축 클릭은 차단한다", () => {
    installDomShims();
    const kst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;
    const bars: Bar[] = [
      { t: kst("2026-11-02T00:00:00"), o: 100, h: 110, l: 90, c: 105, v: 10 },
      { t: kst("2026-11-03T00:00:00"), o: 105, h: 115, l: 95, c: 110, v: 10 },
      { t: kst("2026-11-04T00:00:00"), o: 110, h: 120, l: 100, c: 115, v: 10 },
      { t: kst("2026-11-05T00:00:00"), o: 115, h: 125, l: 105, c: 120, v: 10 },
      { t: kst("2026-11-06T00:00:00"), o: 120, h: 130, l: 110, c: 125, v: 10 },
    ];
    const plotWidth = 440;
    const coordinateToLogical = vi.fn((x: number) => Math.floor(x / 20));
    const el = document.createElement("div");
    el.getBoundingClientRect = () => ({
      left: 100,
      top: 50,
      right: 600,
      bottom: 450,
      width: 500,
      height: 400,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    });
    const series = {
      priceToCoordinate: () => 100,
      coordinateToPrice: () => 110,
    };
    const target = { key: "price", paneIndex: 0, series, format: String };
    const binding = { target };
    const surface = Object.create(DrawingSurface.prototype) as DrawingSurface;
    Object.defineProperty(surface, "host", {
      value: {
        el,
        bars: () => bars,
        view: () => ({ period: "D", settings: { scale: "normal" } }),
        fineBars: { get: () => null },
        chart: {
          timeScale: () => ({
            width: () => plotWidth,
            coordinateToLogical,
            logicalToCoordinate: (idx: number) => idx * 20,
            coordinateToTime: (x: number) => {
              const idx = Math.floor(x / 20);
              return bars[idx] ? toChartTime(bars[idx]!.t) : null;
            },
            options: () => ({ barSpacing: 20 }),
          }),
        },
      },
    });
    Object.defineProperty(surface, "bindings", {
      value: new Map([["price", binding]]),
    });
    Object.defineProperty(surface, "bindingBounds", {
      value: () => ({ top: 0, height: 400, width: plotWidth }),
    });
    Object.defineProperty(surface, "priceBinding", {
      value: () => binding,
    });

    const plotClick = { x: 100 + 20, y: 200 };
    const barTime = surface.barTimeAt(plotClick);
    const point = surface.pointAt(plotClick);
    expect(barTime).toBe(bars[1]!.t);
    expect(point?.t).toBe(bars[1]!.t);
    expect(kstDateOf(point!.t!)).toBe("2026-11-03");

    const rightAxisClick = { x: 100 + plotWidth + 10, y: 200 };
    expect(surface.barTimeAt(rightAxisClick)).toBeNull();
    expect(surface.pointAt(rightAxisClick)?.t).toBeNull();
  });
});
