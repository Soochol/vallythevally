// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { hasLineLooks } from "../../chart/indicators/lineLook";
import { ichimokuPalette } from "../../chart/indicators/ichimokuCloud";
import { colorLine, editablePartsOf, initialColorsFor, isBarLine, isFinancial, isFinancialBar, isQuoteTotals, KIND_ORDER, KINDS, placementOf, specLines, type IndicatorSpec } from "../../chart/indicators/kinds";
import { signRowsOf } from "../../chart/indicators/signLook";
import { DEFAULT_ICHIMOKU_STYLE, ichimokuStyleOf, type IndicatorConfig } from "../../chart/settings";
import { resolvePartColor, signedTokens, type ThemeTokens } from "../../chart/theme";
import { PALETTE_HEX } from "../../lib/colors";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { IndicatorSettingsForm } from "./IndicatorSettingsForm";
import { useLiveIndicatorDraft } from "./liveDraft";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
}));

const TEST_TOKENS: ThemeTokens = {
  chartBg: "#0B0B0B",
  dayBand: "rgba(255,255,255,0.07)",
  text: "#F3F1EC",
  text2: "#B6B3AB",
  text3: "#8E8B84",
  line: "rgba(255,255,255,0.11)",
  paneLine: "rgba(255,255,255,0.14)",
  grid: "rgba(255,255,255,0.04)",
  gridH: "rgba(255,255,255,0.06)",
  daySep: "rgba(255,255,255,0.06)",
  raised: "#242424",
  onData: "#0B0B0B",
  accent: "#F3F1EC",
  accentInk: "#08090B",
  warning: "#EBC470",
  warningSoft: "rgba(235,196,112,0.14)",
  crosshair: "#85827A",
  up: "#FF7272",
  down: "#6FABFF",
  upVol: "rgba(255,114,114,0.3)",
  downVol: "rgba(111,171,255,0.3)",
  candleUp: "#FF7272",
  candleDown: "#6FABFF",
  candleUpDim: "#5B3336",
  candleDownDim: "#304460",
  candleUpVol: "rgba(255,114,114,0.3)",
  candleDownVol: "rgba(111,171,255,0.3)",
  candleUpVolDim: "#362528",
  candleDownVolDim: "#222D3C",
  seriesLine: "#F3F1EC",
  seriesFill: "rgba(243,241,236,0.08)",
  fontFamily: "sans-serif",
  fontSize: 11,
  ind: {
    "ind-1": "#E3BE76",
    "ind-2": "#B9A6FF",
    "ind-3": "#73D0BD",
    "ind-4": "#F49C73",
    "ind-5": "#A8B693",
    "ind-6": "#6EC7F2",
    "ind-7": "#F095C8",
    "ind-8": "#D8DFE8",
    "ind-9": "#00A3B4",
    "ind-10": "#DC62F2",
    "ind-11": "#7EE048",
    "ind-12": "#4D8EFF",
    "ind-13": "#987949",
    "ind-14": "#E24701",
    "ind-15": "#7D77AA",
    "ind-16": "#AD7280",
    "ind-17": "#E6229C",
    "ind-18": "#518C00",
    "ind-19": "#058E6D",
    "ind-20": "#FFBCBC",
    "ind-21": "#F2D1FF",
    "ind-22": "#8661FF",
    "ind-23": "#FF1F6C",
    "ind-24": "#FE0132",
  },
  pal: PALETTE_HEX.dark,
  cmp: { 1: "#F2B866", 2: "#EE9DD0", 3: "#6EC7D8" },
};

function visibleResolvedColors(config: IndicatorConfig, tokens: ThemeTokens): Record<string, string> {
  if (config.spec.kind === "ichimoku") {
    const ichi = ichimokuStyleOf(config.style);
    const palette = ichimokuPalette(tokens, config.style.colors);
    const out: Record<string, string> = {};
    if (ichi.showConversion) out.conversion = palette.conversion;
    if (ichi.showBase) out.base = palette.base;
    if (ichi.showSpanA) out.spanA = palette.spanA;
    if (ichi.showSpanB) out.spanB = palette.spanB;
    if (ichi.showLagging) out.lagging = palette.lagging;
    if (ichi.showCloud) {
      out.cloudBull = resolvePartColor(config, "cloudBull", tokens);
      out.cloudBear = resolvePartColor(config, "cloudBear", tokens);
    }
    return out;
  }
  if (config.spec.kind === "quoteDepth" || config.spec.kind === "freshWall" || config.spec.kind === "quoteRatio") {
    return {
      ask: resolvePartColor(config, "ask", tokens),
      bid: resolvePartColor(config, "bid", tokens),
    };
  }
  if (config.spec.kind === "volumeProfile") {
    return {
      vpPoc: resolvePartColor(config, "vpPoc", tokens),
    };
  }
  if (isQuoteTotals(config.spec) || (isFinancial(config.spec) && isFinancialBar(config.spec.kind))) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const id of specLines(config.spec)) {
    if (isBarLine(id)) continue;
    out[id] = resolvePartColor(config, id, tokens);
  }
  return out;
}

const paintedColors = (config: IndicatorConfig) => {
  const { up, down } = signedTokens(TEST_TOKENS, config.style.sign);
  return { ...visibleResolvedColors(config, TEST_TOKENS), up, down };
};

const firstCellId = () => chartWindows(DEFAULT_LAYOUT)[0]!.id;
const indicatorOf = (id: string) =>
  chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators.find((i) => i.id === id);

beforeEach(() => {
  installDomShims();
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
});

resetDomAfterEach();

function LiveIchimokuHarness({ cellId, initial, onRevertReady }: {
  cellId: ReturnType<typeof firstCellId>;
  initial: IndicatorConfig;
  onRevertReady(revert: () => void): void;
}) {
  const { draft, setDraft, check, revert } = useLiveIndicatorDraft(cellId, initial);
  onRevertReady(revert);
  return <IndicatorSettingsForm draft={draft} errors={check.errors} onChange={setDraft} lineSample={false} />;
}

test("일목균형표 토글·보기 프리셋·구름대 불투명도 변경이 스토어에 즉시 반영되고 revert 시 복원된다", async () => {
  const cellId = firstCellId();
  const id = useLayoutStore.getState().addIndicator(
    cellId,
    { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 },
    { colors: ["ind-1"], width: 1 },
    "price",
  )!;
  const initial = indicatorOf(id)!;
  const revisionBeforeMount = useLayoutStore.getState().revision;
  let revert = () => {};

  render(<LiveIchimokuHarness cellId={cellId} initial={initial} onRevertReady={(fn) => { revert = fn; }} />);
  const values = within(screen.getByRole("region", { name: "설정값" }));

  await waitFor(() => {
    expect(values.getByRole("switch", { name: "구름대" }).getAttribute("aria-checked")).toBe("true");
  });
  expect(useLayoutStore.getState().revision).toBe(revisionBeforeMount);

  fireEvent.click(values.getByRole("switch", { name: "구름대" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.ichimoku?.showCloud).toBe(false);
  });
  expect(values.getByRole("button", { name: "전체 보기" }).getAttribute("aria-pressed")).toBe("false");
  expect(values.getByRole("button", { name: "구름대만 보기" }).getAttribute("aria-pressed")).toBe("false");

  const lines = within(screen.getByRole("region", { name: "선" }));
  fireEvent.click(lines.getByRole("switch", { name: "전환선" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.ichimoku?.showConversion).toBe(false);
  });

  fireEvent.click(lines.getByRole("switch", { name: "후행스팬" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.ichimoku?.showLagging).toBe(false);
  });

  fireEvent.click(values.getByRole("button", { name: "구름대만 보기" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.ichimoku).toEqual({
      showCloud: true,
      showConversion: false,
      showBase: false,
      showSpanA: true,
      showSpanB: true,
      showLagging: false,
      cloudOpacity: 0.18,
    });
  });
  expect(values.getByRole("button", { name: "구름대만 보기" }).getAttribute("aria-pressed")).toBe("true");
  expect(values.getByRole("button", { name: "전체 보기" }).getAttribute("aria-pressed")).toBe("false");

  fireEvent.change(values.getByLabelText("구름대 불투명도"), { target: { value: "30" } });
  await waitFor(() => {
    expect(indicatorOf(id)?.style.ichimoku?.cloudOpacity).toBe(0.3);
  });

  fireEvent.click(lines.getByRole("button", { name: "선행스팬 A 색·굵기·모양" }));
  fireEvent.click(screen.getByRole("button", { name: "청록 #00A993" }));
  fireEvent.click(screen.getByRole("button", { name: "4px" }));
  fireEvent.click(screen.getByRole("button", { name: "점선" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.colors).toEqual(["ind-1", "ind-2", "pal-teal-base", "down", "ind-5"]);
    expect(indicatorOf(id)?.style.lines).toEqual({ spanA: { width: 4, dash: "dotted" } });
    expect(indicatorOf(id)?.style.width).toBe(1);
  });

  fireEvent.click(values.getByRole("button", { name: "단기 (7·22·44)" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.spec).toEqual({
      kind: "ichimoku",
      conversion: 7,
      base: 22,
      spanB: 44,
      displacement: 22,
    });
    expect(indicatorOf(id)?.style.lines).toEqual({ spanA: { width: 4, dash: "dotted" } });
    expect(indicatorOf(id)?.style.ichimoku).toEqual({
      showCloud: true,
      showConversion: false,
      showBase: false,
      showSpanA: true,
      showSpanB: true,
      showLagging: false,
      cloudOpacity: 0.3,
    });
  });

  revert();
  expect(indicatorOf(id)?.spec).toEqual(initial.spec);
  expect(indicatorOf(id)?.style).toEqual(initial.style);
});

test("거래량 겹치기 높이 슬라이더는 겹칠 때만 막대 불투명도 바로 아래에 보이고 스토어 반영과 복원을 따른다", async () => {
  const cellId = firstCellId();
  const initial = chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators.find((i) => i.spec.kind === "volume")!;
  const revisionBeforeMount = useLayoutStore.getState().revision;
  let revert = () => {};

  render(<LiveIchimokuHarness cellId={cellId} initial={initial} onRevertReady={(fn) => { revert = fn; }} />);

  await waitFor(() => {
    expect(screen.getByRole("switch", { name: "가격 패널에 겹치기" }).getAttribute("aria-checked")).toBe("false");
  });
  expect(useLayoutStore.getState().revision).toBe(revisionBeforeMount);
  expect(screen.queryByRole("slider", { name: "겹치기 높이" })).toBeNull();

  fireEvent.click(screen.getByRole("switch", { name: "가격 패널에 겹치기" }));
  await waitFor(() => {
    expect(indicatorOf(initial.id)?.panel).toBe("price");
  });

  const opacity = screen.getByRole("slider", { name: "막대 불투명도" });
  const overlayHeight = screen.getByRole("slider", { name: "겹치기 높이" }) as HTMLInputElement;
  expect(screen.getAllByRole("slider")).toEqual([opacity, overlayHeight]);
  expect(overlayHeight.value).toBe("20");

  fireEvent.change(overlayHeight, { target: { value: "40" } });
  await waitFor(() => {
    expect(indicatorOf(initial.id)?.style.overlayHeight).toBe(0.4);
  });

  fireEvent.click(screen.getByRole("switch", { name: "가격 패널에 겹치기" }));
  await waitFor(() => {
    expect(screen.queryByRole("slider", { name: "겹치기 높이" })).toBeNull();
    expect(indicatorOf(initial.id)?.panel).not.toBe("price");
    expect(indicatorOf(initial.id)?.style).not.toHaveProperty("overlayHeight");
  });

  revert();
  expect(indicatorOf(initial.id)?.panel).toBe(initial.panel);
  expect(indicatorOf(initial.id)?.style).toEqual(initial.style);
});

test("겹쳐진 거래량을 overlayHeight 없이 열어도 마운트만으로 스토어를 갱신하지 않는다", async () => {
  const cellId = firstCellId();
  const volume = chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators.find((i) => i.spec.kind === "volume")!;
  useLayoutStore.getState().setIndicatorPlacement(cellId, volume.id, "price");
  const initial = indicatorOf(volume.id)!;
  const revisionBeforeMount = useLayoutStore.getState().revision;

  render(<LiveIchimokuHarness cellId={cellId} initial={initial} onRevertReady={() => {}} />);

  await waitFor(() => {
    expect((screen.getByRole("slider", { name: "겹치기 높이" }) as HTMLInputElement).value).toBe("20");
  });
  expect(useLayoutStore.getState().revision).toBe(revisionBeforeMount);
});

test("총잔량 설정은 잔량·금액 단위 그리드와 호가비 스위치를 보이고 단위는 보조 단위 설명으로 렌더링되고 선택 시 즉시 반영 및 복원된다", async () => {
  const cellId = firstCellId();
  const id = useLayoutStore.getState().addIndicator(
    cellId,
    { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "won", showRatio: true },
    { colors: ["ind-1"], width: 1 },
    "panel",
  )!;
  const initial = indicatorOf(id)!;
  let revert = () => {};

  render(<LiveIchimokuHarness cellId={cellId} initial={initial} onRevertReady={(fn) => { revert = fn; }} />);

  const group = screen.getByRole("group", { name: "표시 단위" });
  expect(group.getAttribute("data-layout")).toBe("grid");
  const expected = [
    ["잔량(주)", "잔량", "주"],
    ["금액(억 원)", "금액", "억 원"],
  ] as const;
  for (const [ariaName, label, detail] of expected) {
    const button = within(group).getByRole("button", { name: ariaName });
    expect(button.querySelector(".ui-seg-label")?.textContent).toBe(label);
    expect(button.querySelector(".ui-seg-sub")?.textContent).toBe(detail);
  }
  expect(within(group).getAllByRole("button")).toHaveLength(expected.length);
  expect(within(group).getByRole("button", { name: "금액(억 원)" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(screen.getByRole("switch", { name: "호가비 함께 보기" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.spec).toEqual({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "won", showRatio: false });
  });

  fireEvent.click(within(group).getByRole("button", { name: "잔량(주)" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.spec).toEqual({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: false });
  });

  revert();
  expect(indicatorOf(id)?.spec).toEqual({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "won", showRatio: true });
});

test("호가비 설정 양식은 선 굵기와 매도·매수 많음 색만 보이고 변경 시 스토어에 즉시 반영된다", async () => {
  const cellId = firstCellId();
  const id = useLayoutStore.getState().addIndicator(
    cellId,
    { kind: "quoteRatio", view: "area" },
    { colors: ["down", "up"], width: 2 },
    "panel",
  )!;
  const initial = indicatorOf(id)!;
  let revert = () => {};

  render(<LiveIchimokuHarness cellId={cellId} initial={initial} onRevertReady={(fn) => { revert = fn; }} />);

  fireEvent.click(screen.getByRole("button", { name: "선 굵기" }));
  expect(screen.queryByRole("group", { name: "선 색" })).toBeNull();
  const widthGroup = screen.getByRole("group", { name: "선 굵기" });
  expect(within(widthGroup).getByRole("button", { name: "2px" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "매수 많음 색" })).toBeTruthy();

  fireEvent.click(within(widthGroup).getByRole("button", { name: "4px" }));
  fireEvent.click(screen.getByRole("button", { name: "매도 많음 색" }));
  fireEvent.click(within(screen.getByRole("group", { name: "매도 많음 색" })).getByRole("button", { name: "청록 #00A993" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.width).toBe(4);
    expect(indicatorOf(id)?.style.colors).toEqual(["pal-teal-base", "up"]);
  });

  revert();
  expect(indicatorOf(id)?.style).toEqual({ colors: ["down", "up"], width: 2 });
});

test("이동평균 선은 모양을 고르고 색을 바꿔도 모양이 남으며, 처음 색으로 돌아간다", async () => {
  const cellId = firstCellId();
  const id = useLayoutStore.getState().addIndicator(cellId, { kind: "ma", method: "sma", period: 20 }, { colors: ["ind-3"], width: 1 }, "price")!;
  render(<LiveIchimokuHarness cellId={cellId} initial={indicatorOf(id)!} onRevertReady={() => {}} />);
  await Promise.resolve();
  fireEvent.click(screen.getByRole("button", { name: "선 색·굵기·모양" }));
  fireEvent.click(screen.getByRole("button", { name: "점선" }));
  fireEvent.click(screen.getByRole("button", { name: "상승" }));
  expect(indicatorOf(id)?.style).toMatchObject({ colors: ["up"], lines: { ma: { dash: "dotted" } } });
  fireEvent.click(screen.getByRole("button", { name: "처음 색" }));
  expect(indicatorOf(id)?.style).toMatchObject({ colors: ["ind-1"], lines: { ma: { dash: "dotted" } } });
});

const COLOR_INVARIANT_CASES: readonly { name: string; spec: IndicatorSpec; style?: Partial<IndicatorConfig["style"]> }[] = [
  ...KIND_ORDER.map((kind) => ({ name: kind, spec: KINDS[kind].defaults })),
  {
    name: "ichimoku(구름대만 보기)",
    spec: KINDS.ichimoku.defaults,
    style: {
      ichimoku: {
        ...DEFAULT_ICHIMOKU_STYLE,
        showConversion: false,
        showBase: false,
        showLagging: false,
      },
    },
  },
  {
    name: "ichimoku(빈 colors)",
    spec: KINDS.ichimoku.defaults,
    style: { colors: [] },
  },
  { name: "foreignFlow(both)", spec: { kind: "foreignFlow", view: "lineOscillator", displayMode: "both", aggregation: "cumulative", unit: "eok" } },
  { name: "institutionFlow(line)", spec: { kind: "institutionFlow", view: "area", displayMode: "line", aggregation: "cumulative", unit: "eok" } },
  { name: "programFlow(share)", spec: { kind: "programFlow", view: "area", displayMode: "histogram", aggregation: "cumulative", unit: "eok", showShare: true } },
];

type ColorInvariantCase = (typeof COLOR_INVARIANT_CASES)[number];

const COLOR_PARTS = / 색$/;
const paintedPartsOf = (spec: IndicatorSpec): string[] => hasLineLooks(spec.kind) ? [] : [
  ...(colorLine(spec) === null ? [] : ["선"]),
  ...editablePartsOf(spec).map((part) => part.label.replace(COLOR_PARTS, "")),
  ...signRowsOf(spec).map((row) => row.label),
];

function openSettings(entry: ColorInvariantCase) {
  const cellId = firstCellId();
  const colors = entry.style?.colors ?? initialColorsFor(entry.spec, "ind-2");
  const id = useLayoutStore.getState().addIndicator(
    cellId,
    entry.spec,
    { colors, width: 1, ...entry.style },
    placementOf(entry.spec),
  )!;
  render(<LiveIchimokuHarness cellId={cellId} initial={indicatorOf(id)!} onRevertReady={() => {}} />);
  return id;
}

function openPart(part: string): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${escapeRegExp(part)} 색`) }));
  return screen.getByRole("group", { name: `${part} 색` });
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test.each(COLOR_INVARIANT_CASES)("색을 고르는 부품($name): 화면의 단추가 색 불변식을 확인하는 부품과 같고 저마다 40색을 보인다", async (entry) => {
  openSettings(entry);
  await Promise.resolve();
  const parts = paintedPartsOf(entry.spec);
  const shown = screen.queryAllByRole("button", { name: / 색(·|$)/ }).flatMap((button) => button.getAttribute("aria-label")?.replace(/ 색.*$/, "") ?? []);
  if (!hasLineLooks(entry.spec.kind)) expect(shown).toEqual(parts);
  for (const part of parts) expect(openPart(part).querySelectorAll(".color-cell")).toHaveLength(40);
});

test.each(COLOR_INVARIANT_CASES.flatMap((entry) => paintedPartsOf(entry.spec).map((part) => ({ name: entry.name, part, entry }))))("색 불변식($name, $part): 누르지 않은 색을 누르면 보이는 부품의 해석 색이 반드시 바뀐다", async ({ entry, part }) => {
  const id = openSettings(entry);
  await Promise.resolve();
  for (const button of openPart(part).querySelectorAll<HTMLButtonElement>("button")) {
    const wasPressed = button.getAttribute("aria-pressed") === "true";
    const before = paintedColors(indicatorOf(id)!);
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed"), `${entry.name} ${button.getAttribute("aria-label")}`).toBe("true");
    if (!wasPressed) expect(paintedColors(indicatorOf(id)!), `${entry.name} ${button.getAttribute("aria-label")}`).not.toEqual(before);
  }
});
