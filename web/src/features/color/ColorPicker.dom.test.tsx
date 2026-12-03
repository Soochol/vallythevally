// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { FALLBACK_PICKED_COLOR, type HexColor } from "../../lib/colors";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ColorPicker, readRecent } from "./ColorPicker";
import { ColorTable, type ThemeSwatch } from "./ColorTable";

function pointerDown(target: Element) {
  act(() => {
    target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
  });
}

function ColorPickerHarness({
  initialRaw = "$draw",
  initialColor = FALLBACK_PICKED_COLOR,
  initialOpacity = 0.25,
  initialChecked = false,
  withControls = false,
}: {
  initialRaw?: string;
  initialColor?: HexColor;
  initialOpacity?: number;
  initialChecked?: boolean;
  withControls?: boolean;
}) {
  const [raw, setRaw] = useState(initialRaw);
  const [opacity, setOpacity] = useState(initialOpacity);
  const [checked, setChecked] = useState(initialChecked);
  const display = raw.startsWith("#") ? raw : initialColor;

  return (
    <div>
      <button type="button" data-testid="outside">바깥</button>
      <output data-testid="state">{JSON.stringify({ raw, opacity, checked })}</output>
      <ColorPicker
        label="선 색"
        value={display}
        rawValue={raw}
        opacity={withControls ? { value: opacity, min: 0, max: 1, onChange: setOpacity } : undefined}
        toggle={withControls ? { label: "채움 켜기", checked, onChange: setChecked } : undefined}
        onChange={(next) => setRaw(next)}
        onRevert={(prev) => setRaw(prev)}
      />
    </div>
  );
}

const THEME: readonly ThemeSwatch<"ind-1" | "ind-2">[] = [
  { name: "테마 1", value: "ind-1", css: "#E3BE76" },
  { name: "테마 2", value: "ind-2", css: "#B9A6FF" },
];

function ColorTableHarness({ initial = "ind-1" }: { initial?: HexColor | "ind-1" | "ind-2" }) {
  const [value, setValue] = useState<HexColor | "ind-1" | "ind-2">(initial);
  return (
    <div>
      <button type="button" data-testid="outside">바깥</button>
      <output data-testid="table-value">{value}</output>
      <ColorTable<"ind-1" | "ind-2"> label="선 색" value={value} theme={THEME} onChange={setValue} />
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

  const redSwatch = within(dialog).getByRole("button", { name: "빨강 #FF6B78" });
  fireEvent.click(redSwatch);
  expect(screen.getByRole("dialog", { name: "선 색" })).toBeTruthy();
  expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ raw: "#FF6B78", opacity: 0.25, checked: false });

  fireEvent.click(within(dialog).getByRole("switch", { name: "채움 켜기" }));
  fireEvent.change(within(dialog).getByRole("slider", { name: "선 색 불투명도" }), { target: { value: "60" } });
  expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ raw: "#FF6B78", opacity: 0.6, checked: true });

  fireEvent.click(within(dialog).getByRole("tab", { name: "사용자 지정" }));
  const hue = within(dialog).getByRole("slider", { name: "색조" });
  fireEvent.change(hue, { target: { value: "120" } });
  const afterHue = JSON.parse(screen.getByTestId("state").textContent!) as { raw: string };
  expect(afterHue.raw).not.toBe("#FF6B78");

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

test("바깥 클릭·상단 닫기 버튼·Enter는 현재 적용된 색과 최근 색상 기록을 유지한 채 팝오버를 닫는다", () => {
  const { unmount } = render(<ColorPickerHarness />);

  fireEvent.click(screen.getByRole("button", { name: "선 색 선택" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "선 색" })).getByRole("button", { name: "빨강 #FF6B78" }));
  pointerDown(screen.getByTestId("outside"));
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(JSON.parse(screen.getByTestId("state").textContent!).raw).toBe("#FF6B78");
  expect(readRecent().map(String)).toEqual(["#FF6B78"]);

  fireEvent.click(screen.getByRole("button", { name: "선 색 선택" }));
  const dialog2 = screen.getByRole("dialog", { name: "선 색" });
  fireEvent.click(within(dialog2).getByRole("button", { name: "청록 #5FCDB8" }));
  fireEvent.click(within(dialog2).getByRole("button", { name: "색상 선택 닫기" }));
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(JSON.parse(screen.getByTestId("state").textContent!).raw).toBe("#5FCDB8");
  expect(readRecent().map(String)).toEqual(["#5FCDB8", "#FF6B78"]);

  fireEvent.click(screen.getByRole("button", { name: "선 색 선택" }));
  const dialog3 = screen.getByRole("dialog", { name: "선 색" });
  const blueSwatch = within(dialog3).getByRole("button", { name: "진한 파랑 #4A7FE0" });
  fireEvent.click(blueSwatch);
  fireEvent.keyDown(blueSwatch, { key: "Enter" });
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(JSON.parse(screen.getByTestId("state").textContent!).raw).toBe("#4A7FE0");
  expect(readRecent().map(String)).toEqual(["#4A7FE0", "#5FCDB8", "#FF6B78"]);
  unmount();
});

test("Escape는 열기 직전 raw 색상·불투명도·토글 상태로 복구하고 최근 색상을 기록하지 않는다", () => {
  render(<ColorPickerHarness initialRaw="$draw" initialColor={FALLBACK_PICKED_COLOR} initialOpacity={0.25} initialChecked={false} withControls />);

  fireEvent.click(screen.getByRole("button", { name: "선 색 선택" }));
  const dialog = screen.getByRole("dialog", { name: "선 색" });

  fireEvent.click(within(dialog).getByRole("button", { name: "빨강 #FF6B78" }));
  fireEvent.click(within(dialog).getByRole("switch", { name: "채움 켜기" }));
  fireEvent.change(within(dialog).getByRole("slider", { name: "선 색 불투명도" }), { target: { value: "80" } });
  expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ raw: "#FF6B78", opacity: 0.8, checked: true });

  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ raw: "$draw", opacity: 0.25, checked: false });
  expect(readRecent().map(String)).toEqual([]);
});

test("ColorTable 직접 고르기 ColorDialog도 즉시 적용·확정·Esc 테마 토큰 복구를 동일하게 수행한다", () => {
  render(<ColorTableHarness initial="ind-1" />);

  fireEvent.click(screen.getByRole("button", { name: "직접 고르기" }));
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

  fireEvent.click(screen.getByRole("button", { name: "직접 고르기" }));
  const dialog2 = screen.getByRole("dialog", { name: "선 색" });
  const hexInput2 = within(dialog2).getByRole("textbox", { name: "HEX" });
  fireEvent.change(hexInput2, { target: { value: "#336699" } });
  fireEvent.keyDown(hexInput2, { key: "Enter" });
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(screen.getByTestId("table-value").textContent).toBe("#336699");
  expect(readRecent().map(String)).toEqual(["#336699"]);
});
