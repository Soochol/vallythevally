import { expect, test } from "vitest";
import { type PriceRowBox, resolveDropTarget } from "./panelDnd";
import type { IndicatorConfig, Panel } from "./settings";

const style = { colors: ["ind-1" as const], width: 1 as const };
const PANELS: Panel[] = [
  { id: "p-vol", stretch: 0.25 },
  { id: "p-rsi", stretch: 0.25 },
  { id: "p-macd", stretch: 0.25 },
];
const CONFIGS: IndicatorConfig[] = [
  { id: "vol", spec: { kind: "volume", maPeriod: 20 }, panel: "p-vol", visible: true, style },
  { id: "rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "p-rsi", visible: true, style },
  { id: "macd", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 }, panel: "p-macd", visible: true, style },
];
const PANES = [
  { top: 0, height: 300 },
  { top: 300, height: 100 },
  { top: 400, height: 100 },
  { top: 500, height: 100 },
];

test("패널 중앙 드롭은 합치기 대상과 축 배정 태그를 돌려준다", () => {
  const hit = resolveDropTarget({ x: 200, y: 350, width: 800, height: 600, draggedId: "rsi", configs: CONFIGS, panels: PANELS, panes: PANES });
  expect(hit).toMatchObject({ kind: "merge", panelId: "p-vol", blocked: false, tag: "독립 스케일 · 오른쪽 축 유지" });

  const stochastic = CONFIGS.map((c): IndicatorConfig => c.id === "macd" ? { ...c, spec: { kind: "stochSlow", k: 5, d: 3, smooth: 3 } } : c);
  const shared = resolveDropTarget({ x: 200, y: 550, width: 800, height: 600, draggedId: "rsi", configs: stochastic, panels: PANELS, panes: PANES });
  expect(shared).toMatchObject({ kind: "merge", panelId: "p-macd", tag: "우측 축 공유" });
});

test("자기 자신이 속한 패널 중앙에 올려놓으면 아무 동작도 하지 않는다", () => {
  expect(resolveDropTarget({ x: 200, y: 450, width: 800, height: 600, draggedId: "rsi", configs: CONFIGS, panels: PANELS, panes: PANES })).toBeNull();
});

test("상단·하단 경계선 22% 영역은 분리 또는 패널 이동 삽입선을 반환한다", () => {
  const topEdge = resolveDropTarget({ x: 200, y: 310, width: 800, height: 600, draggedId: "macd", configs: CONFIGS, panels: PANELS, panes: PANES });
  expect(topEdge).toMatchObject({ kind: "split", insertAt: 0, lineY: 300, label: "여기로 패널 이동" });

  const mergedConfigs = CONFIGS.map((c) => c.id === "rsi" ? { ...c, panel: "p-vol" } : c);
  const mergedPanels = [PANELS[0]!, PANELS[2]!];
  const mergedPanes = [PANES[0]!, PANES[1]!, PANES[2]!];
  const bottomEdge = resolveDropTarget({ x: 200, y: 390, width: 800, height: 500, draggedId: "rsi", configs: mergedConfigs, panels: mergedPanels, panes: mergedPanes });
  expect(bottomEdge).toMatchObject({ kind: "split", insertAt: 1, lineY: 400, label: "여기에 새 패널로 분리" });
});

test("가격 패널 중앙에는 거래량·거래대금만 겹칠 수 있고 다른 지표는 차단 표시를 반환한다", () => {
  const volHit = resolveDropTarget({ x: 200, y: 120, width: 800, height: 600, draggedId: "vol", configs: CONFIGS, panels: PANELS, panes: PANES });
  expect(volHit).toMatchObject({ kind: "merge", panelId: "price", blocked: false, tag: "거래량 겹치기" });

  const tradedConfigs = CONFIGS.map((config) => (config.id === "vol" ? { ...config, spec: { kind: "tradedValue", maPeriod: 20 } as const } : config));
  const tradedHit = resolveDropTarget({ x: 200, y: 120, width: 800, height: 600, draggedId: "vol", configs: tradedConfigs, panels: PANELS, panes: PANES });
  expect(tradedHit).toMatchObject({ kind: "merge", panelId: "price", blocked: false, tag: "거래대금 겹치기" });

  const rsiHit = resolveDropTarget({ x: 200, y: 120, width: 800, height: 600, draggedId: "rsi", configs: CONFIGS, panels: PANELS, panes: PANES });
  expect(rsiHit).toMatchObject({ kind: "merge", panelId: "price", blocked: true });
});

test("차트 영역 밖 좌표는 null을 돌려준다", () => {
  expect(resolveDropTarget({ x: -50, y: 350, width: 800, height: 600, draggedId: "rsi", configs: CONFIGS, panels: PANELS, panes: PANES })).toBeNull();
});

test("가격 전용 지표는 목록 안에서만 순서 변경 삽입선을 반환하고 같은 자리나 목록 밖은 null을 반환한다", () => {
  const priceConfigs: IndicatorConfig[] = [
    { id: "ma5", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style },
    { id: "ma20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style },
    { id: "bb", spec: { kind: "bollinger", period: 20, k: 2 }, panel: "price", visible: true, style },
    ...CONFIGS,
  ];
  const priceRows: PriceRowBox[] = [
    { id: "ma5", top: 44, bottom: 62, left: 20, width: 120 },
    { id: "ma20", top: 64, bottom: 82, left: 20, width: 125 },
    { id: "bb", top: 84, bottom: 102, left: 20, width: 140 },
  ];

  expect(resolveDropTarget({ x: 80, y: 50, width: 800, height: 600, draggedId: "ma5", configs: priceConfigs, panels: PANELS, panes: PANES, priceRows })).toBeNull();
  expect(resolveDropTarget({ x: 80, y: 63, width: 800, height: 600, draggedId: "ma5", configs: priceConfigs, panels: PANELS, panes: PANES, priceRows })).toBeNull();

  const between = resolveDropTarget({ x: 80, y: 80, width: 800, height: 600, draggedId: "ma5", configs: priceConfigs, panels: PANELS, panes: PANES, priceRows });
  expect(between).toEqual({ kind: "reorder-price", place: { beforeId: "bb" }, lineY: 83, left: 20, width: 140 });

  const bottom = resolveDropTarget({ x: 80, y: 100, width: 800, height: 600, draggedId: "ma5", configs: priceConfigs, panels: PANELS, panes: PANES, priceRows });
  expect(bottom).toEqual({ kind: "reorder-price", place: { afterId: "bb" }, lineY: 103, left: 20, width: 140 });

  const top = resolveDropTarget({ x: 80, y: 45, width: 800, height: 600, draggedId: "bb", configs: priceConfigs, panels: PANELS, panes: PANES, priceRows });
  expect(top).toEqual({ kind: "reorder-price", place: { beforeId: "ma5" }, lineY: 43, left: 20, width: 140 });

  expect(resolveDropTarget({ x: 80, y: 290, width: 800, height: 600, draggedId: "ma5", configs: priceConfigs, panels: PANELS, panes: PANES, priceRows })).toBeNull();
  expect(resolveDropTarget({ x: 80, y: 350, width: 800, height: 600, draggedId: "ma5", configs: priceConfigs, panels: PANELS, panes: PANES, priceRows })).toBeNull();
  expect(resolveDropTarget({ x: 400, y: 80, width: 800, height: 600, draggedId: "ma5", configs: priceConfigs, panels: PANELS, panes: PANES, priceRows })).toBeNull();
});

test("가격 패널에 겹친 거래량은 목록 안에서 순서 변경하고 아래쪽 가격 경계로 끌면 새 패널로 분리한다", () => {
  const configs: IndicatorConfig[] = [
    { id: "ma5", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style },
    { id: "vol", spec: { kind: "volume", maPeriod: 20 }, panel: "price", visible: true, style },
    { id: "rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "p-rsi", visible: true, style },
  ];
  const panels: Panel[] = [{ id: "p-rsi", stretch: 0.25 }];
  const panes = [{ top: 0, height: 300 }, { top: 300, height: 100 }];
  const priceRows: PriceRowBox[] = [
    { id: "ma5", top: 44, bottom: 62, left: 20, width: 120 },
    { id: "vol", top: 64, bottom: 82, left: 20, width: 110 },
  ];

  const reordered = resolveDropTarget({ x: 60, y: 48, width: 800, height: 400, draggedId: "vol", configs, panels, panes, priceRows });
  expect(reordered).toEqual({ kind: "reorder-price", place: { beforeId: "ma5" }, lineY: 43, left: 20, width: 120 });

  const splitEdge = resolveDropTarget({ x: 60, y: 280, width: 800, height: 400, draggedId: "vol", configs, panels, panes, priceRows });
  expect(splitEdge).toMatchObject({ kind: "split", insertAt: 0, lineY: 300 });
});
