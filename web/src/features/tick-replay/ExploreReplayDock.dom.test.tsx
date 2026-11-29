// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { windowId } from "../../layout/kinds";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ExploreReplayDock, type ExploreReplayDockProps } from "./TickReplayDock";

const SAMPLE_POINTED_AT = Math.floor(Date.UTC(2026, 2, 16, 0, 2, 59) / 1_000);

function renderDock(overrides: Partial<ExploreReplayDockProps> = {}) {
  const onStartTick = vi.fn();
  const onExit = vi.fn();
  const onPosChange = vi.fn();
  const workspaceRef = createRef<HTMLElement>();
  const props: ExploreReplayDockProps = {
    symbolName: "삼성전자",
    pointedAt: SAMPLE_POINTED_AT,
    canStartTick: true,
    anchorCellId: windowId("chart-1"),
    workspaceRef,
    pos: null,
    onPosChange,
    onStartTick,
    onExit,
    ...overrides,
  };
  const result = render(<ExploreReplayDock {...props} />);
  return { ...result, onStartTick, onExit, onPosChange };
}

beforeEach(() => {
  installDomShims();
});

resetDomAfterEach();

describe("ExploreReplayDock", () => {
  test("시작 버튼은 시간 없이 Space kbd와 여기서 틱 재생 라벨만 표시하고 탐색 시각은 메타 영역에 유지한다", () => {
    renderDock({ pointedAt: SAMPLE_POINTED_AT, canStartTick: true });

    const startBtn = screen.getByTestId("explore-replay-start-tick");
    const kbd = startBtn.querySelector("kbd");
    expect(kbd).not.toBeNull();
    expect(kbd?.textContent).toBe("Space");
    expect(startBtn.textContent?.trim()).toBe("Space 여기서 틱 재생");
    expect(startBtn.textContent ?? "").not.toMatch(/\d{2}:\d{2}/);

    expect(screen.getByTestId("explore-replay-time").textContent ?? "").toMatch(/09:02/);
  });

  test("canStartTick이 false이면 시작 버튼이 비활성화되고 클릭해도 onStartTick이 호출되지 않는다", () => {
    const { onStartTick } = renderDock({
      symbolName: null,
      pointedAt: null,
      canStartTick: false,
      startDisabledReason: "분봉 차트의 봉을 먼저 가리키세요",
    });

    const startBtn = screen.getByTestId("explore-replay-start-tick");
    expect(startBtn.hasAttribute("disabled")).toBe(true);
    expect(startBtn.querySelector("kbd")?.textContent).toBe("Space");
    expect(startBtn.textContent?.trim()).toBe("Space 여기서 틱 재생");
    expect(startBtn.textContent ?? "").not.toMatch(/\d{2}:\d{2}/);

    fireEvent.click(startBtn);
    expect(onStartTick).not.toHaveBeenCalled();
  });

  test("canStartTick이 true이면 시작 버튼 클릭으로 onStartTick이 호출된다", () => {
    const { onStartTick } = renderDock({ canStartTick: true });

    const startBtn = screen.getByTestId("explore-replay-start-tick");
    expect(startBtn.hasAttribute("disabled")).toBe(false);

    fireEvent.click(startBtn);
    expect(onStartTick).toHaveBeenCalledTimes(1);
  });

  test("실시간 복귀 버튼 클릭으로 onExit이 호출된다", () => {
    const { onExit } = renderDock();

    fireEvent.click(screen.getByTestId("explore-replay-exit"));
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});
