import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("../../stores/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../stores/ui")>();
  const useUiStore = Object.assign(
    <T,>(selector?: (state: ReturnType<typeof actual.useUiStore.getState>) => T) =>
      selector ? selector(actual.useUiStore.getState()) : actual.useUiStore.getState(),
    actual.useUiStore,
  );
  return { ...actual, useUiStore };
});
import { DrawingDetails, DrawingTextEditor } from "./DrawingDetails";
import { DrawingToolbar } from "./DrawingToolbar";
import { createDrawingEditor } from "../../chart/drawings/liveEditor";
import { toolOf, toolsByGroup } from "../../chart/drawings/tools";
import { hlineDefaults } from "../../chart/drawings/tools/hline";
import type { Tool } from "../../chart/drawings/toolSpec";
import type { DrawingBody } from "../../chart/drawings/types";
import { windowId } from "../../layout/kinds";
import { useUiStore } from "../../stores/ui";

const defaults = hlineDefaults();
const drawing: DrawingBody = { id: "line", symbol: "005930", tool: "hline", points: [{ t: 1, price: 100 }], text: null, style: { ...defaults, line: { ...defaults.line, color: "#123456" }, label: { ...defaults.label, color: "#123456" } }, locked: false, hidden: false, periods: null, z: 1, group: null, scope: { kind: "symbol" }, revision: 1 };

const GROUP_LABEL: Record<Tool["group"], string> = { line: "선", fib: "피보나치·갠", shape: "도형", note: "주석", measure: "측정", pattern: "패턴" };

test("드로잉 막대는 도구가 둘 이상인 그룹에 펼침 버튼을 두고 하단 유틸리티를 바로 제공한다", () => {
  useUiStore.getState().setDrawingPrefs({ toolbarHidden: false });
  try {
    const html = renderToStaticMarkup(createElement(DrawingToolbar));
    expect(html).toContain("data-chart-control");
    for (const [group, label] of Object.entries(GROUP_LABEL) as [Tool["group"], string][]) {
      const toggle = `aria-label="${label} 도구 펼치기"`;
      if ((toolsByGroup().get(group)?.length ?? 0) > 1) expect(html).toContain(toggle);
      else expect(html).not.toContain(toggle);
    }
    const selectPos = html.indexOf('aria-label="선택 도구"');
    const brushPos = html.indexOf('aria-label="붓"');
    const trendPos = html.indexOf('aria-label="추세선"');
    expect(selectPos).toBeGreaterThan(-1);
    expect(brushPos).toBeGreaterThan(selectPos);
    expect(trendPos).toBeGreaterThan(brushPos);
    expect(html.slice(selectPos, brushPos)).not.toContain("도구 펼치기");
    expect(html).toContain("빠른 측정");
    expect(html).toContain("드로잉 도구 더 보기");
    expect(html).not.toContain("draw-separator");
  } finally {
    useUiStore.getState().setDrawingPrefs({ toolbarHidden: true });
  }
});

test("세부 설정 중앙 모달은 기존 글자·좌표·주기와 전체 스타일·템플릿·중앙 복귀를 제공하고 취소·확인 버튼을 두지 않는다", () => {
  const html = renderToStaticMarkup(createElement(DrawingDetails, { cellId: windowId("cell-0"), editor: createDrawingEditor("settings", drawing), anchor: { current: null } }));
  expect(html).toContain("data-chart-control");
  expect(html).not.toContain('aria-modal="true"');
  for (const label of ["수평선 세부 설정", "선 색 선택", "선 굵기", "선 모양", "가격 라벨", "글자 모양", "가로 정렬", "세로 정렬", "모든 봉 주기", "템플릿", "중앙으로 이동", "분봉만", "변경 즉시 저장 · Esc 되돌리기"]) expect(html).toContain(label);
  expect(html).not.toContain(">취소<");
  expect(html).not.toContain(">확인<");
  expect(html).not.toContain('type="datetime-local"');

  const inline = renderToStaticMarkup(createElement(DrawingTextEditor, { cellId: windowId("cell-0"), editor: createDrawingEditor("text", drawing) }));
  expect(inline).toContain("Enter 닫기 · Shift+Enter 줄바꿈 · Esc 되돌리기");
  expect(inline).toContain(">세부 설정<");
  expect(inline).not.toContain(">취소<");
  expect(inline).not.toContain(">확인<");
});

test("세부 설정 보이기 탭은 단일 봉 주기 드로잉에서 해당 주기만 체크한다", () => {
  const fiveMinute: DrawingBody = { ...drawing, periods: ["5m"] };
  const html = renderToStaticMarkup(createElement(DrawingDetails, { cellId: windowId("cell-0"), editor: createDrawingEditor("settings", fiveMinute), anchor: { current: null } }));
  expect(html).toContain('data-checked="true"><input type="checkbox" checked=""/>5분');
  expect(html).not.toContain('data-checked="true"><input type="checkbox" checked=""/>1분');
  expect(html).not.toContain('data-checked="true"><input type="checkbox" checked=""/>일');
});

test("좌표 입력 이름은 도구가 정한 점 이름을 쓴다", () => {
  const xabcd = toolOf("xabcd")!;
  const pattern: DrawingBody = { ...drawing, id: "pattern", tool: "xabcd", style: JSON.parse(JSON.stringify(xabcd.defaultStyle()).replace(/"\$[a-z-]+"/g, '"#123456"')), points: [1, 2, 3, 4, 5].map((t) => ({ t, price: 100 + t })) };
  const html = renderToStaticMarkup(createElement(DrawingDetails, { cellId: windowId("cell-0"), editor: createDrawingEditor("settings", pattern), anchor: { current: null } }));
  expect(html).toContain('aria-label="점 A 가격"');
  expect(html).toContain('aria-label="점 X 시각"');
  expect(html).not.toContain('aria-label="점 2 가격"');
  const line = renderToStaticMarkup(createElement(DrawingDetails, { cellId: windowId("cell-0"), editor: createDrawingEditor("settings", drawing), anchor: { current: null } }));
  expect(line).toContain('aria-label="가격"');
  const rsiLine: DrawingBody = {
    ...drawing,
    id: "rsi-line",
    panel: { indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi" },
  };
  const rsiHtml = renderToStaticMarkup(createElement(DrawingDetails, { cellId: windowId("cell-0"), editor: createDrawingEditor("settings", rsiLine), anchor: { current: null } }));
  expect(rsiHtml).toContain('aria-label="값"');
  expect(rsiHtml).not.toContain('aria-label="가격"');

  const trend = toolOf("trendline")!;
  const rsiTrend: DrawingBody = {
    ...drawing,
    id: "rsi-trend",
    tool: "trendline",
    style: JSON.parse(JSON.stringify(trend.defaultStyle()).replace(/"\$[a-z-]+"/g, '"#123456"')),
    points: [{ t: 1, price: 30 }, { t: 2, price: 60 }],
    panel: { indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi" },
  };
  const rsiTrendHtml = renderToStaticMarkup(createElement(DrawingDetails, { cellId: windowId("cell-0"), editor: createDrawingEditor("settings", rsiTrend), anchor: { current: null } }));
  expect(rsiTrendHtml).toContain('aria-label="시작 값"');
  expect(rsiTrendHtml).toContain('aria-label="끝 값"');
  expect(rsiTrendHtml).not.toContain("%)");
});

test("세부 설정은 탭으로 묶고 참·거짓은 스위치이며 피보나치 수준은 한 줄 다섯 칸이다", () => {
  const fib = toolOf("fib")!;
  const body: DrawingBody = { ...drawing, id: "fib", tool: "fib", style: JSON.parse(JSON.stringify(fib.defaultStyle()).replace(/"\$[a-z-]+"/g, '"#123456"')), points: [{ t: 1, price: 100 }, { t: 2, price: 200 }] };
  const html = renderToStaticMarkup(createElement(DrawingDetails, { cellId: windowId("cell-0"), editor: createDrawingEditor("settings", body), anchor: { current: null } }));
  for (const tab of ["스타일", "좌표", "보이기"]) expect(html).toMatch(new RegExp(`role="tab"[^>]*>${tab}<`));
  expect(html).not.toMatch(/role="tab"[^>]*>글자</);
  expect(html).not.toContain("<details");
  expect(html).toContain('role="switch"');
  expect(html).not.toContain('type="checkbox" aria-label="수준');
  for (const cell of ["수준 1 켜기", "수준 1 값", "수준 1 색 선택", "수준 1 선 견본"]) expect(html).toContain(cell);
});
