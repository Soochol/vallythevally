// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { FlowPlot } from "./FlowPlot";
import { frameFromRows, STRENGTH_SPEC } from "./sampleFrames";

const FRAME = frameFromRows([
  { minute: 540, main: 100, aux: 101, up: 4, down: 3 },
  { minute: 541, main: 110.5, aux: 120.25, up: 9, down: 1 },
  { minute: 542, main: 120, aux: 118, up: 2, down: 6 },
]);

beforeEach(() => {
  installDomShims();
});

resetDomAfterEach();

test("처음에는 마지막 값을 윗줄에 읽어 준다", () => {
  render(<FlowPlot frame={FRAME} spec={STRENGTH_SPEC} height={120} ariaLabel="체결강도 흐름" />);
  expect(screen.getByText("09:02")).toBeTruthy();
  expect(screen.getByText("120.0%")).toBeTruthy();
});

test("방향키로 1분씩 값을 읽고 벗어나면 마지막 값으로 돌아온다", () => {
  render(<FlowPlot frame={FRAME} spec={STRENGTH_SPEC} height={120} ariaLabel="체결강도 흐름" />);
  const canvas = screen.getByRole("img");
  fireEvent.keyDown(canvas, { key: "ArrowLeft" });
  expect(screen.getByText("09:01")).toBeTruthy();
  expect(screen.getByText("110.5%")).toBeTruthy();
  fireEvent.keyDown(canvas, { key: "Home" });
  expect(screen.getByText("09:00")).toBeTruthy();
  fireEvent.keyDown(canvas, { key: "Escape" });
  expect(screen.getByText("09:02")).toBeTruthy();
});

test("복기 시각까지만 읽는다", () => {
  render(<FlowPlot frame={FRAME} spec={STRENGTH_SPEC} height={120} ariaLabel="체결강도 흐름" throughMinute={541} />);
  expect(screen.getByText("09:01")).toBeTruthy();
  expect(screen.queryByText("120.0%")).toBeNull();
  const canvas = screen.getByRole("img");
  fireEvent.keyDown(canvas, { key: "End" });
  expect(canvas.getAttribute("data-points")).toBe("2");
  expect(screen.getByText("110.5%")).toBeTruthy();
});

test("빈 상태·불러오는 중·실패는 공용 부품으로 보이고 실패는 다시 시도를 준다", () => {
  const retry = vi.fn();
  const { rerender } = render(<FlowPlot frame={FRAME} spec={STRENGTH_SPEC} height={120} ariaLabel="흐름" status={{ kind: "empty", title: "아직 체결이 없습니다", note: "09:00부터 그립니다" }} />);
  expect(screen.getByText("아직 체결이 없습니다")).toBeTruthy();
  expect(screen.getByText("09:00부터 그립니다")).toBeTruthy();
  rerender(<FlowPlot frame={FRAME} spec={STRENGTH_SPEC} height={120} ariaLabel="흐름" status={{ kind: "loading" }} />);
  expect(screen.getByRole("status")).toBeTruthy();
  rerender(<FlowPlot frame={FRAME} spec={STRENGTH_SPEC} height={120} ariaLabel="흐름" status={{ kind: "failed", message: "흐름을 불러오지 못했습니다", retry }} />);
  act(() => screen.getByRole("button", { name: "다시 시도" }).click());
  expect(retry).toHaveBeenCalledTimes(1);
});
