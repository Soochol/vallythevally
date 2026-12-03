// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import { DrawingSurface } from "./DrawingSurface";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

resetDomAfterEach();

describe("DrawingSurface barTimeAt", () => {
  test("F6: 좌측 가격축 폭을 뺀 좌표로 봉을 찾고 좌측축 위 클릭은 null을 반환한다", () => {
    installDomShims();
    const bars: Bar[] = [
      { t: 1000, o: 100, h: 110, l: 90, c: 105, v: 10 },
      { t: 2000, o: 105, h: 115, l: 95, c: 110, v: 10 },
      { t: 3000, o: 110, h: 120, l: 100, c: 115, v: 10 },
      { t: 4000, o: 115, h: 125, l: 105, c: 120, v: 10 },
      { t: 5000, o: 120, h: 130, l: 110, c: 125, v: 10 },
    ];
    let leftWidth = 72;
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
          priceScale: (side: string) => ({ width: () => (side === "left" ? leftWidth : 60) }),
          timeScale: () => ({ coordinateToLogical }),
        },
      },
    });

    expect(surface.barTimeAt({ x: 100 + 72 + 25, y: 200 })).toBe(2000);
    expect(coordinateToLogical).toHaveBeenLastCalledWith(25);

    expect(surface.barTimeAt({ x: 100 + 40, y: 200 })).toBeNull();

    leftWidth = 0;
    expect(surface.barTimeAt({ x: 100 + 65, y: 200 })).toBe(4000);
    expect(coordinateToLogical).toHaveBeenLastCalledWith(65);
  });
});
