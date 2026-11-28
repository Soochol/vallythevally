import { expect, test } from "vitest";
import { rect } from "../../chart/drawings/tools/rect";
import { trendline } from "../../chart/drawings/tools/trendline";
import type { DrawingBody } from "../../chart/drawings/types";
import { applyTemplateStyle, buildTemplateFromDrawing, BUILTIN_TEMPLATES, isSemanticToken, matchesTemplate, upsertTemplate } from "./templates";

const baseTrend: DrawingBody = {
  id: "t1",
  symbol: "005930",
  tool: "trendline",
  points: [{ t: 10, price: 100 }, { t: 20, price: 120 }],
  text: null,
  style: trendline.defaultStyle(),
  locked: false,
  hidden: false,
  periods: null,
  z: 1,
  group: null,
  scope: { kind: "symbol" },
  revision: 0,
};

const baseRect: DrawingBody = {
  ...baseTrend,
  id: "r1",
  tool: "rect",
  style: rect.defaultStyle(),
};

test("템플릿 저장은 시맨틱 토큰을 HEX로 풀지 않고 원형 그대로 보존한다", () => {
  const trendTpl = buildTemplateFromDrawing(baseTrend, "내 추세선")!;
  expect(trendTpl.color).toBe("$draw");
  expect(isSemanticToken(trendTpl.color)).toBe(true);
  const rectTpl = buildTemplateFromDrawing(baseRect, "내 매물대")!;
  expect(rectTpl.color).toBe("$draw");
  expect(rectTpl.fillColor).toBe("$draw");
});

test("내장 프리셋을 적용하면 일치 검사가 참이 되고 같은 이름으로 저장하면 덮어쓴다", () => {
  const resist = BUILTIN_TEMPLATES.find((t) => t.name === "주봉 저항선")!;
  const breakout = BUILTIN_TEMPLATES.find((t) => t.name === "단타 돌파선")!;
  expect(resist.color).toBe("$up");
  expect(breakout.color).toBe("$accent");
  const styled: DrawingBody = { ...baseTrend, style: applyTemplateStyle(baseTrend, resist) };
  expect(matchesTemplate(styled, resist)).toBe(true);
  expect(matchesTemplate(styled, breakout)).toBe(false);

  const first = buildTemplateFromDrawing(baseTrend, "돌파 기준")!;
  const updated = buildTemplateFromDrawing(styled, "돌파 기준")!;
  const list = upsertTemplate([first], updated);
  expect(list).toHaveLength(1);
  expect(list[0]!.id).toBe(first.id);
  expect(list[0]!.color).toBe("$up");
  expect(list[0]!.width).toBe(3);
});
