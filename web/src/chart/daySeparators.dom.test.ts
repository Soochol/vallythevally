// @vitest-environment happy-dom
import type { IPrimitivePaneRenderer } from "lightweight-charts";
import { describe, expect, test, vi } from "vitest";
import { THEME_KEYS, type ThemeKey } from "../persist/theme";
import { parseThemeProperties } from "../styles/colorMath";
import tokensCss from "../styles/tokens.css?raw";

vi.mock("lightweight-charts", async (importOriginal) => {
  const { createMockLightweightCharts } = await import("./chartControllerTestHarness");
  return createMockLightweightCharts(await importOriginal<typeof import("lightweight-charts")>());
});

import { ChartController } from "./ChartController";
import {
  createChartControllerHarness,
  flush,
  minBar,
  mockChartState,
  pageOf,
  setupChartControllerDomTest,
} from "./chartControllerTestHarness";
import { readThemeTokens } from "./theme";

setupChartControllerDomTest();

function applyThemeCssVariables(theme: ThemeKey): Map<string, string> {
  const properties = parseThemeProperties(tokensCss, theme);
  document.documentElement.removeAttribute("style");
  for (const [name, value] of properties) {
    document.documentElement.style.setProperty(name, value);
  }
  return properties;
}

function drawAttachedSeparators(pixelRatio = 1) {
  const strokeStyles: string[] = [];
  const dashes: number[][] = [];
  let strokeCalls = 0;
  const context = {
    save: () => {},
    restore: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    setLineDash: (segments: number[]) => {
      dashes.push(segments);
    },
    stroke: () => {
      strokeCalls += 1;
      strokeStyles.push(context.strokeStyle);
    },
    strokeStyle: "",
    lineWidth: 1,
  };
  const target = {
    useBitmapCoordinateSpace: (
      draw: (scope: {
        context: typeof context;
        bitmapSize: { width: number; height: number };
        horizontalPixelRatio: number;
        verticalPixelRatio: number;
      }) => void,
    ) => {
      draw({
        context,
        bitmapSize: { width: 600 * pixelRatio, height: 400 * pixelRatio },
        horizontalPixelRatio: pixelRatio,
        verticalPixelRatio: pixelRatio,
      });
    },
  } as unknown as Parameters<IPrimitivePaneRenderer["draw"]>[0];

  for (const primitive of mockChartState.panePrimitives) {
    for (const view of primitive.paneViews?.() ?? []) {
      view.renderer()?.draw(target);
    }
  }
  return { strokeStyles, dashes, strokeCalls };
}

describe("날짜 구분선 모양 통일", () => {
  test("다크·화이트 두 테마에서 날짜 구분선을 세로 격자선과 같은 색(--grid)의 실선으로 긋는다", async () => {
    const intradayBars = [
      minBar("2026-11-05T15:20:00"),
      minBar("2026-11-05T15:25:00"),
      minBar("2026-11-06T09:00:00"),
      minBar("2026-11-06T09:05:00"),
    ];

    const h = createChartControllerHarness(ChartController);
    h.controller.apply(h.view("5m", {}, { showDaySeparators: true }));
    h.normal.shift()!.resolve(pageOf("5m", intradayBars, null));
    await flush();
    await flush();

    for (const theme of THEME_KEYS) {
      const properties = applyThemeCssVariables(theme);
      const expectedGrid = properties.get("--grid");
      expect(expectedGrid, `${theme} --grid`).toBeTruthy();

      h.controller.setTheme(readThemeTokens());
      const drawn = drawAttachedSeparators(2);

      expect(drawn.strokeCalls, theme).toBe(1);
      expect(drawn.strokeStyles, theme).toEqual([expectedGrid]);
      expect(mockChartState.vertGridColor, theme).toBe(expectedGrid);
      expect(drawn.strokeStyles[0], theme).toBe(mockChartState.vertGridColor);
      expect(drawn.dashes.filter((segments) => segments.length > 0), theme).toEqual([]);
    }

    h.controller.apply(h.view("5m", {}, { showDaySeparators: false }));
    expect(drawAttachedSeparators().strokeCalls).toBe(0);

    h.controller.dispose();
  });
});
