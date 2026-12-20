import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { INDICATOR_COLORS, isDashedIndicatorColor, type IndicatorToken } from "../../chart/indicators/kinds";
import type { HexColor } from "../../lib/colors";
import { ColorTable, type ThemeSwatch } from "./ColorTable";

const legacyTheme: ThemeSwatch<IndicatorToken>[] = INDICATOR_COLORS
  .filter((token) => !isDashedIndicatorColor(token))
  .map((token, i) => ({ name: `테마 ${i + 1}`, value: token, css: `var(--${token})` }));
const dashedTheme: ThemeSwatch<IndicatorToken>[] = INDICATOR_COLORS
  .filter((token) => isDashedIndicatorColor(token))
  .map((token, i) => ({ name: `테마 ${i + 17}`, value: token, css: `var(--${token})`, dashed: true }));
const pressed = (html: string) => [...html.matchAll(/aria-label="([^"]+)" aria-pressed="true"/g)].map((match) => match[1]);

test("4×10 테마 색상표 4줄과 pal-* 눌림 상태, 기존 ind-* 레거시 머리말 표시를 렌더링한다", () => {
  const pal = renderToStaticMarkup(createElement(ColorTable<IndicatorToken>, {
    label: "선 색",
    value: "pal-blue-soft",
    theme: dashedTheme,
    legacyTheme,
    onChange: () => {},
  }));
  for (const rowLabel of ["강하게", "기본", "약하게", "무채색"]) {
    expect(pal).toContain(`aria-label="${rowLabel}"`);
  }
  expect(pressed(pal)).toEqual(["약한 파랑 #3B6DC0"]);
  expect(pal).toContain("약한 파랑");
  expect(pal).toContain("background:var(--pal-blue-soft)");
  expect(pal).toContain("직접 고르기");

  const legacy = renderToStaticMarkup(createElement(ColorTable<IndicatorToken>, {
    label: "선 색",
    value: "ind-2",
    theme: dashedTheme,
    legacyTheme,
    onChange: () => {},
  }));
  expect(legacy).toContain("테마 2");
  expect(legacy).toContain("background:var(--ind-2)");
  expect(pressed(legacy)).toEqual([]);
});

test("추가 테마 줄 없이 쓰면 4×10 색상표 40칸과 최근 줄만 보인다", () => {
  const html = renderToStaticMarkup(createElement(ColorTable, { label: "선 색", value: "pal-red-base", onChange: () => {} }));
  expect(html).not.toContain('aria-label="테마 색"');
  expect(html.match(/class="color-cell"/g)).toHaveLength(40);
  expect(pressed(html)).toEqual(["빨강 #EE6D76"]);
});

test("접힌 색 표는 4×10 색상표와 점선 줄을 유지하고 최근·직접 고르기만 접는다", () => {
  const folded = renderToStaticMarkup(createElement(ColorTable<IndicatorToken>, {
    label: "선 색",
    value: "ind-2",
    theme: dashedTheme,
    legacyTheme,
    more: { open: false, toggle: () => {} },
    onChange: () => {},
  }));
  expect(folded).toContain("색 더 보기");
  expect(folded).toContain('aria-expanded="false"');
  expect(folded).toContain('aria-label="색상표"');
  expect(folded).toContain('aria-label="테마 색"');
  for (const hidden of ["최근 쓴 색상", "직접 고르기"]) expect(folded).not.toContain(hidden);

  const open = renderToStaticMarkup(createElement(ColorTable<IndicatorToken>, {
    label: "선 색",
    value: "ind-2",
    theme: dashedTheme,
    legacyTheme,
    more: { open: true, toggle: () => {} },
    onChange: () => {},
  }));
  expect(open).toContain("색 줄이기");
  for (const shown of ['aria-label="색상표"', "최근 쓴 색상", "직접 고르기"]) expect(open).toContain(shown);
});

test("점선 테마 색 8개는 점선 줄에 모두 그려지고 고른 토큰만 aria-pressed=true가 된다", () => {
  const palette = ["#E6229C", "#518C00", "#058E6D", "#FFBCBC", "#F2D1FF", "#8661FF", "#FF1F6C", "#FE0132"] as const;
  const swatches: ThemeSwatch<IndicatorToken>[] = dashedTheme.map((swatch, i) => ({
    ...swatch,
    css: palette[i]!,
  }));
  const html = renderToStaticMarkup(createElement(ColorTable<IndicatorToken>, {
    label: "선 색",
    value: "ind-24",
    theme: swatches,
    legacyTheme,
    onChange: () => {},
  }));
  expect(html).toContain(">점선<");
  const wrapper = html.match(/<div class="color-table-swatches">(.*?)<\/div>/)?.[1];
  expect(wrapper).toBeDefined();
  const labels = [...wrapper!.matchAll(/aria-label="([^"]+)" aria-pressed="(true|false)"/g)].map((match) => [match[1], match[2]]);
  expect(labels).toHaveLength(8);
  expect(labels).toEqual(swatches.map((swatch) => [`${swatch.name} ${swatch.css}`, swatch.value === "ind-24" ? "true" : "false"]));

  const customHex = renderToStaticMarkup(createElement(ColorTable<IndicatorToken>, {
    label: "선 색",
    value: "#224466" as HexColor,
    theme: swatches,
    legacyTheme,
    onChange: () => {},
  }));
  expect(customHex).toContain("#224466");
  expect(pressed(customHex)).toEqual([]);
});
