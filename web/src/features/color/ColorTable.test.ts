import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { INDICATOR_COLORS, type IndicatorToken } from "../../chart/indicators/kinds";
import type { HexColor } from "../../lib/colors";
import { ColorTable, type ThemeSwatch } from "./ColorTable";

const theme: ThemeSwatch<"ind-1" | "ind-2">[] = [{ name: "테마 1", value: "ind-1", css: "#E8C27A" }, { name: "테마 2", value: "ind-2", css: "#B9A6FF" }];
const pressed = (html: string) => [...html.matchAll(/aria-label="([^"]+)" aria-pressed="true"/g)].map((match) => match[1]);

test("테마 줄은 토큰을, 표는 HEX를 눌린 색으로 보이고 스와치마다 이름과 HEX를 붙인다", () => {
  const themed = renderToStaticMarkup(createElement(ColorTable<"ind-1" | "ind-2">, { label: "선 색", value: "ind-2", theme, onChange: () => {} }));
  expect(themed).toContain('aria-label="테마 색"');
  expect(pressed(themed)).toEqual(["테마 2 #B9A6FF"]);
  expect(themed).toContain('aria-label="진한 파랑 #4A7FE0"');
  expect(themed).toContain("직접 고르기");
  const hex = renderToStaticMarkup(createElement(ColorTable<"ind-1" | "ind-2">, { label: "선 색", value: "#4a7fe0" as HexColor, theme, onChange: () => {} }));
  expect(pressed(hex)).toEqual(["진한 파랑 #4A7FE0"]);
  expect(hex).toContain("진한 파랑");
});

test("드로잉처럼 테마 줄 없이 쓰면 표와 최근 줄만 보인다", () => {
  const html = renderToStaticMarkup(createElement(ColorTable, { label: "선 색", value: "#FF6B78" as HexColor, onChange: () => {} }));
  expect(html).not.toContain('aria-label="테마 색"');
  expect(html.match(/class="color-cell"/g)).toHaveLength(40);
  expect(pressed(html)).toEqual(["빨강 #FF6B78"]);
});

test("접힌 색 표는 테마 줄과 지금 색만 보이고 펼치면 색상표·최근·HEX가 나온다", () => {
  const folded = renderToStaticMarkup(createElement(ColorTable<"ind-1" | "ind-2">, { label: "선 색", value: "ind-2", theme, more: { open: false, toggle: () => {} }, onChange: () => {} }));
  expect(folded).toContain("색 더 보기");
  expect(folded).toContain('aria-expanded="false"');
  expect(folded).toContain('aria-label="테마 색"');
  for (const hidden of ['aria-label="색상표"', "최근 쓴 색상", "직접 고르기"]) expect(folded).not.toContain(hidden);
  const open = renderToStaticMarkup(createElement(ColorTable<"ind-1" | "ind-2">, { label: "선 색", value: "ind-2", theme, more: { open: true, toggle: () => {} }, onChange: () => {} }));
  expect(open).toContain("색 줄이기");
  for (const shown of ['aria-label="색상표"', "최근 쓴 색상", "직접 고르기"]) expect(open).toContain(shown);
});

test("테마 색 24개는 color-table-swatches 안에 모두 그려지고 고른 토큰만 aria-pressed=true가 된다", () => {
  const palette = [
    "#E3BE76", "#B9A6FF", "#73D0BD", "#F49C73", "#A8B693", "#6EC7F2",
    "#F095C8", "#D8DFE8", "#00A3B4", "#DC62F2", "#7EE048", "#4D8EFF",
    "#987949", "#E24701", "#7D77AA", "#AD7280", "#E6229C", "#518C00",
    "#058E6D", "#FFBCBC", "#F2D1FF", "#8661FF", "#FF1F6C", "#FE0132",
  ] as const;
  const swatches: ThemeSwatch<IndicatorToken>[] = INDICATOR_COLORS.map((value, i) => ({
    name: `테마 ${i + 1}`,
    value,
    css: palette[i]!,
  }));
  const html = renderToStaticMarkup(createElement(ColorTable<IndicatorToken>, { label: "선 색", value: "ind-24", theme: swatches, onChange: () => {} }));
  const wrapper = html.match(/<div class="color-table-swatches">(.*?)<\/div>/)?.[1];
  expect(wrapper).toBeDefined();
  const labels = [...wrapper!.matchAll(/aria-label="([^"]+)" aria-pressed="(true|false)"/g)].map((match) => [match[1], match[2]]);
  expect(labels).toHaveLength(24);
  expect(labels).toEqual(swatches.map((swatch) => [`${swatch.name} ${swatch.css}`, swatch.value === "ind-24" ? "true" : "false"]));
});
