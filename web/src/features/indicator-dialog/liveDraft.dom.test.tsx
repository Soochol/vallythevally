// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { IndicatorConfig } from "../../chart/settings";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { resetDomAfterEach } from "../../test/domSetup";
import { IndicatorSettingsForm } from "./IndicatorSettingsForm";
import { useLiveIndicatorDraft } from "./liveDraft";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
}));

const firstCellId = () => chartWindows(DEFAULT_LAYOUT)[0]!.id;
const indicatorOf = (id: string) =>
  chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators.find((i) => i.id === id);

beforeEach(() => {
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
});

resetDomAfterEach();

function LiveIchimokuHarness({ cellId, initial, onRevertReady }: {
  cellId: ReturnType<typeof firstCellId>;
  initial: IndicatorConfig;
  onRevertReady(revert: () => void): void;
}) {
  const { draft, setDraft, check, color, revert } = useLiveIndicatorDraft(cellId, initial);
  onRevertReady(revert);
  return <IndicatorSettingsForm draft={draft} color={color} errors={check.errors} onChange={setDraft} lineSample={false} />;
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

  await waitFor(() => {
    expect(screen.getByRole("switch", { name: "구름대" }).getAttribute("aria-checked")).toBe("true");
  });
  expect(useLayoutStore.getState().revision).toBe(revisionBeforeMount);

  fireEvent.click(screen.getByRole("switch", { name: "구름대" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.ichimoku?.showCloud).toBe(false);
  });
  expect(screen.getByRole("button", { name: "전체 보기" }).getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("button", { name: "구름대만 보기" }).getAttribute("aria-pressed")).toBe("false");

  fireEvent.click(screen.getByRole("switch", { name: "전환선" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.ichimoku?.showConversion).toBe(false);
  });

  fireEvent.click(screen.getByRole("switch", { name: "후행스팬" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.ichimoku?.showLagging).toBe(false);
  });

  fireEvent.click(screen.getByRole("button", { name: "구름대만 보기" }));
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
  expect(screen.getByRole("button", { name: "구름대만 보기" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "전체 보기" }).getAttribute("aria-pressed")).toBe("false");

  fireEvent.change(screen.getByLabelText("구름대 불투명도"), { target: { value: "30" } });
  await waitFor(() => {
    expect(indicatorOf(id)?.style.ichimoku?.cloudOpacity).toBe(0.3);
  });

  fireEvent.click(screen.getByRole("button", { name: "3" }));
  fireEvent.click(screen.getByRole("button", { name: /^테마 4 / }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.width).toBe(3);
    expect(indicatorOf(id)?.style.colors).toEqual(["ind-4", "ind-5", "ind-6", "ind-7", "ind-8"]);
  });

  const spanAGroup = screen.getByRole("group", { name: "선행스팬 A (양운)" });
  const spanBGroup = screen.getByRole("group", { name: "선행스팬 B (음운)" });
  fireEvent.click(within(spanAGroup).getByRole("button", { name: "청록 #5FCDB8" }));
  fireEvent.click(within(spanBGroup).getByRole("button", { name: "진한 파랑 #4A7FE0" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.ichimoku?.spanAColor).toBe("#5FCDB8");
    expect(indicatorOf(id)?.style.ichimoku?.spanBColor).toBe("#4A7FE0");
  });

  fireEvent.click(within(spanAGroup).getByRole("button", { name: /^테마 상승/ }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.ichimoku?.spanAColor).toBeUndefined();
    expect(indicatorOf(id)?.style.ichimoku?.spanBColor).toBe("#4A7FE0");
  });

  fireEvent.click(within(spanAGroup).getByRole("button", { name: "청록 #5FCDB8" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.style.ichimoku?.spanAColor).toBe("#5FCDB8");
  });

  fireEvent.click(screen.getByRole("button", { name: "단기 (7·22·44)" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.spec).toEqual({
      kind: "ichimoku",
      conversion: 7,
      base: 22,
      spanB: 44,
      displacement: 22,
    });
    expect(indicatorOf(id)?.style.ichimoku).toEqual({
      showCloud: true,
      showConversion: false,
      showBase: false,
      showSpanA: true,
      showSpanB: true,
      showLagging: false,
      cloudOpacity: 0.3,
      spanAColor: "#5FCDB8",
      spanBColor: "#4A7FE0",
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

test("총잔량 표시 단위는 2×2 그리드와 보조 단위 설명으로 렌더링되고 선택 시 즉시 반영 및 복원된다", async () => {
  const cellId = firstCellId();
  const id = useLayoutStore.getState().addIndicator(
    cellId,
    { kind: "quoteTotals", unit: "density" },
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
    ["밀도(억 원/1%)", "밀도", "억 원/1%"],
    ["소화 시간(분/1%)", "소화 시간", "분/1%"],
  ] as const;
  for (const [ariaName, label, detail] of expected) {
    const button = within(group).getByRole("button", { name: ariaName });
    expect(button.querySelector(".ui-seg-label")?.textContent).toBe(label);
    expect(button.querySelector(".ui-seg-sub")?.textContent).toBe(detail);
  }
  expect(within(group).getByRole("button", { name: "밀도(억 원/1%)" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(within(group).getByRole("button", { name: "소화 시간(분/1%)" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.spec).toEqual({ kind: "quoteTotals", unit: "turnover" });
  });

  fireEvent.click(within(group).getByRole("button", { name: "잔량(주)" }));
  await waitFor(() => {
    expect(indicatorOf(id)?.spec).toEqual({ kind: "quoteTotals", unit: "shares" });
  });

  revert();
  expect(indicatorOf(id)?.spec).toEqual({ kind: "quoteTotals", unit: "density" });
});
