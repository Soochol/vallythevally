// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { HexColor, PaletteColorToken } from "../../lib/colors";
import { windowId } from "../../layout/kinds";
import { chartWindow, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { clearSettingsHistory, undoChartSettings, watchChartSettings } from "../../chart/settingsHistory";
import { useLiveIndicatorDraft } from "../indicator-dialog/liveDraft";
import { IndicatorSettingsForm } from "../indicator-dialog/IndicatorSettingsForm";
import { ColorPicker, readRecent } from "./ColorPicker";
import { LineLookPanel } from "../chart-settings/LineLookPanel";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
}));

function pointerDown(target: Element) {
  act(() => {
    target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
  });
}

function ColorPickerHarness({
  initialRaw = "$draw",
  initialOpacity = 0.25,
  initialChecked = false,
  withControls = false,
  coupleOpacityToToggle = false,
}: {
  initialRaw?: string;
  initialOpacity?: number;
  initialChecked?: boolean;
  withControls?: boolean;
  coupleOpacityToToggle?: boolean;
}) {
  const [raw, setRaw] = useState(initialRaw);
  const [opacity, setOpacity] = useState(initialOpacity);
  const [checked, setChecked] = useState(initialChecked);
  const snapshot = useRef({ raw, opacity, checked });

  return (
    <div>
      <button type="button" data-testid="outside">바깥</button>
      <output data-testid="state">{JSON.stringify({ raw, opacity, checked })}</output>
      <ColorPicker
        label="선 색"
        value={raw}
        opacity={withControls ? {
          value: opacity,
          min: 0,
          max: 1,
          onChange: (next) => {
            setOpacity(next);
            if (coupleOpacityToToggle) setChecked(next > 0);
          },
        } : undefined}
        toggle={withControls ? { label: "채움 켜기", checked, onChange: setChecked } : undefined}
        onOpen={() => { snapshot.current = { raw, opacity, checked }; }}
        onChange={(next) => setRaw(next)}
        onRevert={() => {
          setRaw(snapshot.current.raw);
          setOpacity(snapshot.current.opacity);
          setChecked(snapshot.current.checked);
        }}
      />
    </div>
  );
}

function LinePanelHarness({ initial = "ind-1" }: { initial?: HexColor | PaletteColorToken | "ind-1" | "ind-2" }) {
  const [value, setValue] = useState<HexColor | PaletteColorToken | "ind-1" | "ind-2">(initial);
  return (
    <div>
      <button type="button" data-testid="outside">바깥</button>
      <output data-testid="table-value">{value}</output>
      <LineLookPanel<"ind-1" | "ind-2"> label="선" color={value} css={`var(--${value})`} onChange={({ color }) => { if (color !== undefined) setValue(color); }} />
    </div>
  );
}

beforeEach(() => {
  installDomShims();
  localStorage.clear();
});

resetDomAfterEach();

test("ColorDialog는 하단 취소·선택 버튼을 두지 않고 스와치·슬라이더·HEX·불투명도·토글 변경을 즉시 적용하며 열린 상태를 유지한다", () => {
  render(<ColorPickerHarness withControls />);

  fireEvent.click(screen.getByRole("button", { name: "선 색 선택" }));
  const dialog = screen.getByRole("dialog", { name: "선 색" });

  expect(dialog.querySelector(".color-picker-foot")).toBeNull();
  expect(within(dialog).queryByRole("button", { name: "취소" })).toBeNull();
  expect(within(dialog).queryByRole("button", { name: "선택" })).toBeNull();
  expect(within(dialog).getByRole("button", { name: "색상 선택 닫기" })).toBeTruthy();

  const redSwatch = within(dialog).getByRole("button", { name: "빨강 #EE6D76" });
  fireEvent.click(redSwatch);
  expect(screen.getByRole("dialog", { name: "선 색" })).toBeTruthy();
  expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ raw: "$pal-red-base", opacity: 0.25, checked: false });

  fireEvent.click(within(dialog).getByRole("switch", { name: "채움 켜기" }));
  fireEvent.change(within(dialog).getByRole("slider", { name: "선 색 불투명도" }), { target: { value: "60" } });
  expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ raw: "$pal-red-base", opacity: 0.6, checked: true });

  fireEvent.click(within(dialog).getByRole("tab", { name: "사용자 지정" }));
  const hue = within(dialog).getByRole("slider", { name: "색조" });
  fireEvent.change(hue, { target: { value: "120" } });
  const afterHue = JSON.parse(screen.getByTestId("state").textContent!) as { raw: string };
  expect(afterHue.raw).toMatch(/^#[0-9A-F]{6}$/);

  const sv = within(dialog).getByRole("group", { name: "채도와 밝기. 화살표로 조절" });
  sv.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
  act(() => {
    sv.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 50, clientY: 50, pointerId: 1 }));
  });
  const afterSv = JSON.parse(screen.getByTestId("state").textContent!) as { raw: string };
  expect(afterSv.raw).not.toBe(afterHue.raw);

  const hexInput = within(dialog).getByRole("textbox", { name: "HEX" });
  fireEvent.change(hexInput, { target: { value: "#12" } });
  expect(within(dialog).getByRole("alert")).toBeTruthy();
  expect((JSON.parse(screen.getByTestId("state").textContent!) as { raw: string }).raw).toBe(afterSv.raw);

  fireEvent.keyDown(hexInput, { key: "Enter" });
  expect(screen.getByRole("dialog", { name: "선 색" })).toBeTruthy();

  fireEvent.change(hexInput, { target: { value: "#224466" } });
  expect((JSON.parse(screen.getByTestId("state").textContent!) as { raw: string }).raw).toBe("#224466");
  expect(screen.getByRole("dialog", { name: "선 색" })).toBeTruthy();
});

test("기본 색상 탭은 $pal-* 토큰을 저장하고 최근 HEX에 남기지 않으며, 사용자 지정 HEX는 최근 색상에 기록한다", () => {
  const { unmount } = render(<ColorPickerHarness />);

  fireEvent.click(screen.getByRole("button", { name: "선 색 선택" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "선 색" })).getByRole("button", { name: "빨강 #EE6D76" }));
  pointerDown(screen.getByTestId("outside"));
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(JSON.parse(screen.getByTestId("state").textContent!).raw).toBe("$pal-red-base");
  expect(screen.getByRole("button", { name: "선 색 선택" }).textContent).toContain("빨강");
  expect(readRecent().map(String)).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "선 색 선택" }));
  const dialog2 = screen.getByRole("dialog", { name: "선 색" });
  expect(within(dialog2).getByRole("button", { name: "빨강 #EE6D76" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(within(dialog2).getByRole("button", { name: "청록 #00A993" }));
  fireEvent.click(within(dialog2).getByRole("button", { name: "색상 선택 닫기" }));
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(JSON.parse(screen.getByTestId("state").textContent!).raw).toBe("$pal-teal-base");
  expect(readRecent().map(String)).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "선 색 선택" }));
  const dialog3 = screen.getByRole("dialog", { name: "선 색" });
  fireEvent.click(within(dialog3).getByRole("tab", { name: "사용자 지정" }));
  const hexInput = within(dialog3).getByRole("textbox", { name: "HEX" });
  fireEvent.change(hexInput, { target: { value: "#336699" } });
  fireEvent.keyDown(hexInput, { key: "Enter" });
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(JSON.parse(screen.getByTestId("state").textContent!).raw).toBe("#336699");
  expect(readRecent().map(String)).toEqual(["#336699"]);
  unmount();
});

test("IndicatorSettingsForm 선 판은 pal-* 유채·무채 토큰을 저장하고 지표 기본색은 다른 색 고르기 앞에 점으로 보이며 처음 색으로 돌아간다", async () => {
  const CELL = windowId("cell-0");
  const initialIndicator = {
    id: "ma",
    spec: { kind: "ma" as const, method: "sma" as const, period: 14 },
    panel: "price" as const,
    visible: true,
    style: { colors: ["ind-2" as const], width: 1 as const },
  };
  useLayoutStore.setState({
    layout: {
      ...structuredClone(DEFAULT_LAYOUT),
      windows: structuredClone(DEFAULT_LAYOUT).windows.map((w) =>
        w.id === CELL && w.kind === "chart"
          ? { ...w, chartSettings: { ...w.chartSettings, indicators: [initialIndicator], panels: [{ id: "p2", stretch: 1 }] } }
          : w,
      ),
    },
  });

  function IndicatorFormHarness() {
    const live = useLiveIndicatorDraft(CELL, initialIndicator);
    return <IndicatorSettingsForm draft={live.draft} errors={live.check.errors} onChange={live.setDraft} />;
  }

  render(<IndicatorFormHarness />);
  const colorOf = () => chartWindow(useLayoutStore.getState().layout, CELL).chartSettings.indicators[0]!.style.colors[0];
  fireEvent.click(screen.getByRole("button", { name: "선 색·굵기·모양" }));
  const colorGroup = screen.getByRole("group", { name: "선 색" });
  const custom = screen.getByRole("button", { name: "다른 색 고르기" });
  expect(custom.querySelector("i")?.style.background).toBe("var(--ind-2)");

  fireEvent.click(custom);
  const customDialog = screen.getByRole("dialog", { name: "선 색" });
  fireEvent.change(within(customDialog).getByRole("textbox", { name: "HEX" }), { target: { value: "#112233" } });
  await waitFor(() => expect(colorOf()).toBe("#112233"));
  fireEvent.keyDown(customDialog, { key: "Escape" });
  await waitFor(() => expect(colorOf()).toBe("ind-2"));

  fireEvent.click(within(colorGroup).getByRole("button", { name: "강한 빨강 #FBA7AA" }));
  await waitFor(() => expect(colorOf()).toBe("pal-red-strong"));

  fireEvent.click(within(colorGroup).getByRole("button", { name: "청록 #00A993" }));
  await waitFor(() => expect(colorOf()).toBe("pal-teal-base"));

  fireEvent.click(within(colorGroup).getByRole("button", { name: "약한 파랑 #3B6DC0" }));
  await waitFor(() => expect(colorOf()).toBe("pal-blue-soft"));

  fireEvent.click(within(colorGroup).getByRole("button", { name: "무채색 1 #E8ECF1" }));
  await waitFor(() => expect(colorOf()).toBe("pal-gray-1"));

  fireEvent.click(within(colorGroup).getByRole("button", { name: "무채색 10 #43474B" }));
  await waitFor(() => expect(colorOf()).toBe("pal-gray-10"));
  expect(custom.querySelector("i")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "처음 색" }));
  await waitFor(() => expect(colorOf()).toBe("ind-1"));
});

test("F7: ColorDialog는 스와치·탭·스위치 버튼에서 Enter를 가로채지 않고 비버튼 컨트롤에서만 확정한다", () => {
  render(<ColorPickerHarness withControls />);
  fireEvent.click(screen.getByRole("button", { name: "선 색 선택" }));
  const dialog = screen.getByRole("dialog", { name: "선 색" });

  const swatch = within(dialog).getByRole("button", { name: "빨강 #EE6D76" });
  const swatchEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  swatch.dispatchEvent(swatchEnter);
  expect(swatchEnter.defaultPrevented).toBe(false);
  expect(screen.getByRole("dialog", { name: "선 색" })).toBeTruthy();

  const customTab = within(dialog).getByRole("tab", { name: "사용자 지정" });
  const tabEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  customTab.dispatchEvent(tabEnter);
  expect(tabEnter.defaultPrevented).toBe(false);
  expect(screen.getByRole("dialog", { name: "선 색" })).toBeTruthy();

  const toggle = within(dialog).getByRole("switch", { name: "채움 켜기" });
  const toggleEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  toggle.dispatchEvent(toggleEnter);
  expect(toggleEnter.defaultPrevented).toBe(false);
  expect(screen.getByRole("dialog", { name: "선 색" })).toBeTruthy();

  fireEvent.click(customTab);
  const hue = within(dialog).getByRole("slider", { name: "색조" });
  const hueEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  act(() => {
    hue.dispatchEvent(hueEnter);
  });
  expect(hueEnter.defaultPrevented).toBe(true);
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
});

test("F8: fill.on=false에서 불투명도 조절 후 토글을 끄고 Escape를 눌러도 fill.on이 true로 뒤집히지 않는다", () => {
  render(<ColorPickerHarness initialRaw="$draw" initialOpacity={0.25} initialChecked={false} withControls coupleOpacityToToggle />);
  fireEvent.click(screen.getByRole("button", { name: "선 색 선택" }));
  const dialog = screen.getByRole("dialog", { name: "선 색" });

  fireEvent.change(within(dialog).getByRole("slider", { name: "선 색 불투명도" }), { target: { value: "50" } });
  expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ raw: "$draw", opacity: 0.5, checked: true });

  fireEvent.click(within(dialog).getByRole("switch", { name: "채움 켜기" }));
  expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ raw: "$draw", opacity: 0.5, checked: false });

  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ raw: "$draw", opacity: 0.25, checked: false });
});

test("F13: 트리거 버튼 재클릭으로 닫을 때도 확정 경로를 거쳐 사용자 지정 최근 색상이 기록된다", () => {
  const { unmount } = render(<ColorPickerHarness />);
  const trigger = screen.getByRole("button", { name: "선 색 선택" });
  fireEvent.click(trigger);
  const dialog1 = screen.getByRole("dialog", { name: "선 색" });
  fireEvent.click(within(dialog1).getByRole("tab", { name: "사용자 지정" }));
  fireEvent.change(within(dialog1).getByRole("textbox", { name: "HEX" }), { target: { value: "#114477" } });
  fireEvent.click(trigger);
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(readRecent().map(String)).toEqual(["#114477"]);
  unmount();

  render(<LinePanelHarness initial="ind-1" />);
  const tableTrigger = screen.getByRole("button", { name: "다른 색 고르기" });
  fireEvent.click(tableTrigger);
  const dialog = screen.getByRole("dialog", { name: "선 색" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "HEX" }), { target: { value: "#336699" } });
  fireEvent.click(tableTrigger);
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(readRecent().map(String)).toEqual(["#336699", "#114477"]);
});

test("F12: 선 판 다른 색 고르기 중 700ms 이상 미리보기와 Esc 복구는 settingsHistory를 오염시키지 않고 확정 시 단일 항목으로 기록된다", async () => {
  const CELL = windowId("cell-0");
  const initialIndicator = {
    id: "ma",
    spec: { kind: "ma" as const, method: "sma" as const, period: 14 },
    panel: "price" as const,
    visible: true,
    style: { colors: ["ind-1" as const], width: 1 as const },
  };
  useLayoutStore.setState({
    layout: {
      ...structuredClone(DEFAULT_LAYOUT),
      windows: structuredClone(DEFAULT_LAYOUT).windows.map((w) =>
        w.id === CELL && w.kind === "chart"
          ? { ...w, chartSettings: { ...w.chartSettings, indicators: [initialIndicator], panels: [{ id: "p2", stretch: 1 }] } }
          : w,
      ),
    },
  });
  let clock = 1000;
  clearSettingsHistory();
  const stopWatch = watchChartSettings(() => clock);

  function IndicatorFormHarness() {
    const live = useLiveIndicatorDraft(CELL, initialIndicator);
    return <IndicatorSettingsForm draft={live.draft} errors={live.check.errors} onChange={live.setDraft} />;
  }

  try {
    render(<IndicatorFormHarness />);
    fireEvent.click(screen.getByRole("button", { name: "선 색·굵기·모양" }));
    const colorOf = () => chartWindow(useLayoutStore.getState().layout, CELL).chartSettings.indicators[0]!.style.colors[0];

    fireEvent.click(screen.getByRole("button", { name: "다른 색 고르기" }));
    const dialog1 = screen.getByRole("dialog", { name: "선 색" });
    fireEvent.change(within(dialog1).getByRole("textbox", { name: "HEX" }), { target: { value: "#112233" } });
    await waitFor(() => expect(colorOf()).toBe("#112233"));
    clock += 1000;
    fireEvent.change(within(dialog1).getByRole("textbox", { name: "HEX" }), { target: { value: "#445566" } });
    await waitFor(() => expect(colorOf()).toBe("#445566"));

    clock += 1000;
    fireEvent.keyDown(dialog1, { key: "Escape" });
    await waitFor(() => expect(colorOf()).toBe("ind-1"));
    expect(undoChartSettings({ kind: "open" })).toBe(false);
    expect(colorOf()).toBe("ind-1");

    fireEvent.click(screen.getByRole("button", { name: "다른 색 고르기" }));
    const dialog2 = screen.getByRole("dialog", { name: "선 색" });
    fireEvent.change(within(dialog2).getByRole("textbox", { name: "HEX" }), { target: { value: "#223344" } });
    await waitFor(() => expect(colorOf()).toBe("#223344"));
    clock += 1000;
    fireEvent.change(within(dialog2).getByRole("textbox", { name: "HEX" }), { target: { value: "#778899" } });
    await waitFor(() => expect(colorOf()).toBe("#778899"));
    clock += 1000;
    fireEvent.keyDown(within(dialog2).getByRole("textbox", { name: "HEX" }), { key: "Enter" });
    expect(colorOf()).toBe("#778899");

    expect(undoChartSettings({ kind: "open" })).toBe(true);
    expect(colorOf()).toBe("ind-1");
    expect(undoChartSettings({ kind: "open" })).toBe(false);
  } finally {
    stopWatch();
    clearSettingsHistory();
  }
});

test("Escape는 열기 직전 raw 색상·불투명도·토글 상태로 복구하고 최근 색상을 기록하지 않는다", () => {
  render(<ColorPickerHarness initialRaw="$draw" initialOpacity={0.25} initialChecked={false} withControls />);

  fireEvent.click(screen.getByRole("button", { name: "선 색 선택" }));
  const dialog = screen.getByRole("dialog", { name: "선 색" });

  fireEvent.click(within(dialog).getByRole("button", { name: "빨강 #EE6D76" }));
  fireEvent.click(within(dialog).getByRole("switch", { name: "채움 켜기" }));
  fireEvent.change(within(dialog).getByRole("slider", { name: "선 색 불투명도" }), { target: { value: "80" } });
  expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ raw: "$pal-red-base", opacity: 0.8, checked: true });

  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ raw: "$draw", opacity: 0.25, checked: false });
  expect(readRecent().map(String)).toEqual([]);
});

test("선 판 다른 색 고르기 ColorDialog도 즉시 적용·확정·Esc 테마 토큰 복구를 동일하게 수행한다", () => {
  render(<LinePanelHarness initial="ind-1" />);

  fireEvent.click(screen.getByRole("button", { name: "다른 색 고르기" }));
  const dialog = screen.getByRole("dialog", { name: "선 색" });
  expect(within(dialog).queryByRole("button", { name: "취소" })).toBeNull();
  expect(within(dialog).queryByRole("button", { name: "선택" })).toBeNull();

  const hexInput = within(dialog).getByRole("textbox", { name: "HEX" });
  fireEvent.change(hexInput, { target: { value: "#336699" } });
  expect(screen.getByTestId("table-value").textContent).toBe("#336699");

  fireEvent.keyDown(hexInput, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(screen.getByTestId("table-value").textContent).toBe("ind-1");
  expect(readRecent().map(String)).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "다른 색 고르기" }));
  const dialog2 = screen.getByRole("dialog", { name: "선 색" });
  const hexInput2 = within(dialog2).getByRole("textbox", { name: "HEX" });
  fireEvent.change(hexInput2, { target: { value: "#336699" } });
  fireEvent.keyDown(hexInput2, { key: "Enter" });
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(screen.getByTestId("table-value").textContent).toBe("#336699");
  expect(readRecent().map(String)).toEqual(["#336699"]);
});

test("다른 색 고르기 중 다른 차트 설정을 변경한 뒤 Esc 취소해도 무관한 설정의 언두 이력이 유지된다", async () => {
  const CELL = windowId("cell-0");
  const initialIndicator = {
    id: "ma",
    spec: { kind: "ma" as const, method: "sma" as const, period: 14 },
    panel: "price" as const,
    visible: true,
    style: { colors: ["ind-1" as const], width: 1 as const },
  };
  useLayoutStore.setState({
    layout: {
      ...structuredClone(DEFAULT_LAYOUT),
      windows: structuredClone(DEFAULT_LAYOUT).windows.map((w) =>
        w.id === CELL && w.kind === "chart"
          ? {
            ...w,
            chartSettings: {
              ...w.chartSettings,
              scale: "normal",
              showOhlcChange: false,
              indicators: [initialIndicator],
              panels: [{ id: "p2", stretch: 1 }],
            },
          }
          : w,
      ),
    },
  });
  let clock = 1000;
  clearSettingsHistory();
  const stopWatch = watchChartSettings(() => clock);

  function IndicatorFormHarness() {
    const live = useLiveIndicatorDraft(CELL, initialIndicator);
    return <IndicatorSettingsForm draft={live.draft} errors={live.check.errors} onChange={live.setDraft} />;
  }

  try {
    render(<IndicatorFormHarness />);
    fireEvent.click(screen.getByRole("button", { name: "선 색·굵기·모양" }));
    const settingsOf = () => chartWindow(useLayoutStore.getState().layout, CELL).chartSettings;

    fireEvent.click(screen.getByRole("button", { name: "다른 색 고르기" }));
    const dialog = screen.getByRole("dialog", { name: "선 색" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "HEX" }), { target: { value: "#112233" } });
    await waitFor(() => expect(settingsOf().indicators[0]!.style.colors[0]).toBe("#112233"));

    clock += 1000;
    useLayoutStore.getState().setChartSettings(CELL, { ...settingsOf(), scale: "log" });
    clock += 1000;
    useLayoutStore.getState().setChartSettings(CELL, { ...settingsOf(), showOhlcChange: true });

    clock += 1000;
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(settingsOf().indicators[0]!.style.colors[0]).toBe("ind-1"));

    expect(settingsOf().scale).toBe("log");
    expect(settingsOf().showOhlcChange).toBe(true);

    expect(undoChartSettings({ kind: "open" })).toBe(true);
    expect(settingsOf().showOhlcChange).toBe(false);
    expect(settingsOf().indicators[0]!.style.colors[0]).toBe("ind-1");

    expect(undoChartSettings({ kind: "open" })).toBe(true);
    expect(settingsOf().scale).toBe("normal");
    expect(settingsOf().indicators[0]!.style.colors[0]).toBe("ind-1");

    expect(undoChartSettings({ kind: "open" })).toBe(false);
  } finally {
    stopWatch();
    clearSettingsHistory();
  }
});
