import { afterEach, expect, test, vi } from "vitest";
import tokensCss from "../../styles/tokens.css?raw";
import { parseThemeProperties } from "../../styles/colorMath";
import { drawingColor, paintShape } from "./DrawingLayer";
import type { ScreenPoint } from "./types";

function recordingCanvas() {
  const path: ScreenPoint[] = [];
  const record = (x: number, y: number) => path.push({ x, y });
  const canvas = new Proxy({ moveTo: record, lineTo: record } as Record<string | symbol, unknown>, {
    get: (target, key) => target[key] ?? (() => undefined),
    set: () => true,
  });
  return { canvas: canvas as unknown as CanvasRenderingContext2D, path };
}

const stroke = { color: "#ffffff", width: 2, dash: "solid" } as const;
const pane = { width: 800, height: 400 };

test("두 점이 1px보다 가까운 연장 선분도 화면 끝까지 그린다", () => {
  const { canvas, path } = recordingCanvas();
  paintShape(canvas, { kind: "segment", a: { x: 100, y: 50 }, b: { x: 100.5, y: 50 }, stroke, extend: "right" }, pane);
  expect(path[0]).toEqual({ x: 100, y: 50 });
  expect(path[1]!.x).toBeGreaterThanOrEqual(800);
  expect(path[1]!.y).toBe(50);
});

test("두 점이 화면 밖 대각선 멀리 있어도 연장 선분은 화면을 가로지른다", () => {
  const { canvas, path } = recordingCanvas();
  paintShape(canvas, { kind: "segment", a: { x: -5000, y: -5000 }, b: { x: -4999, y: -4999 }, stroke, extend: "right" }, pane);
  expect(path[1]!.x).toBeCloseTo(path[1]!.y);
  expect(path[1]!.y).toBeGreaterThanOrEqual(pane.height);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("drawingColor는 data-theme이 바뀌면 캐시를 무효화한다", () => {
  const dataset: Record<string, string> = { theme: "dark" };
  vi.stubGlobal("document", { documentElement: { dataset } });
  vi.stubGlobal("getComputedStyle", () => ({
    getPropertyValue: (name: string) => {
      if (name !== "--accent") return "";
      return dataset.theme === "light" ? "#16181C" : "#ECEEF1";
    },
  }));

  expect(drawingColor("$accent")).toBe("#ECEEF1");
  dataset.theme = "light";
  expect(drawingColor("$accent")).toBe("#16181C");
});

test("drawingColor는 $pal-* 토큰을 다크·라이트 테마에 맞춰 해석한다", () => {
  const darkProps = parseThemeProperties(tokensCss, "editorial-dark");
  const lightProps = parseThemeProperties(tokensCss, "editorial-light");
  const dataset: Record<string, string> = { theme: "dark" };
  vi.stubGlobal("document", { documentElement: { dataset } });
  vi.stubGlobal("getComputedStyle", () => ({
    getPropertyValue: (name: string) => (dataset.theme === "light" ? lightProps.get(name) : darkProps.get(name)) ?? "",
  }));

  expect(drawingColor("$pal-red-base")).toBe("#EE6D76");
  expect(drawingColor("$pal-gray-1")).toBe("#E8ECF1");
  dataset.theme = "light";
  expect(drawingColor("$pal-red-base")).toBe("#B63043");
  expect(drawingColor("$pal-gray-1")).toBe("#24272A");
});
