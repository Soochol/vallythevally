// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { windowId } from "../../layout/kinds";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ExploreReplayDock, type ExploreReplayDockProps } from "./TickReplayDock";

function renderDock(overrides: Partial<ExploreReplayDockProps> = {}) {
  const onStartTick = vi.fn();
  const onExit = vi.fn();
  const onPosChange = vi.fn();
  const workspaceRef = createRef<HTMLElement>();
  const props: ExploreReplayDockProps = {
    symbolName: "삼성전자",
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
  test("공용 .ui-mode-bar 탐색 바는 드래그 핸들, Space 틱 재생 버튼, 구분선, 종목명, Esc 키캡, 종료 × 버튼을 표시한다", () => {
    renderDock({ canStartTick: true });

    const dock = screen.getByTestId("explore-replay-dock");
    const dragHandle = screen.getByTestId("explore-replay-drag-handle");
    const startBtn = screen.getByTestId("explore-replay-start-tick");
    const symbol = screen.getByTestId("explore-replay-symbol");
    const exitBtn = screen.getByTestId("explore-replay-exit");
    const kbds = [...dock.querySelectorAll("kbd.ui-mode-bar-kbd")];
    const seps = dock.querySelectorAll(".ui-mode-bar-sep");

    expect(dock.classList.contains("ui-mode-bar")).toBe(true);
    expect(startBtn.querySelector("kbd")?.textContent).toBe("Space");
    expect(startBtn.textContent?.trim()).toBe("Space 여기서 틱 재생");
    expect(startBtn.textContent ?? "").not.toMatch(/\d{2}:\d{2}/);
    expect(symbol.textContent).toBe("삼성전자");
    expect(kbds.map((el) => el.textContent)).toEqual(["Space", "Esc"]);
    expect(seps).toHaveLength(2);
    expect(exitBtn.getAttribute("aria-label")).toBe("실시간 복귀");

    expect(screen.queryByTestId("replay-mode-switch")).toBeNull();
    expect(screen.queryByTestId("explore-replay-time")).toBeNull();
    expect(screen.queryByTestId("explore-replay-status")).toBeNull();
    expect(dock.textContent ?? "").not.toContain("1분 스냅샷");
    expect(dock.textContent ?? "").not.toContain("포인터 탐색");

    expect(dragHandle.compareDocumentPosition(startBtn) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(startBtn.compareDocumentPosition(symbol) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(symbol.compareDocumentPosition(kbds[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(kbds[1]!.compareDocumentPosition(exitBtn) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  test("종목이 아직 가리켜지지 않으면 시작 버튼이 비활성화되고 차트 가리키기 안내를 표시한다", () => {
    const { onStartTick } = renderDock({
      symbolName: null,
      canStartTick: false,
      startDisabledReason: "분봉 차트의 봉을 먼저 가리키세요",
    });

    const startBtn = screen.getByTestId("explore-replay-start-tick");
    expect(startBtn.hasAttribute("disabled")).toBe(true);
    expect(startBtn.getAttribute("title")).toBe("분봉 차트의 봉을 먼저 가리키세요");
    expect(screen.getByTestId("explore-replay-guide").textContent).toBe("차트 가리키기");
    expect(screen.queryByTestId("explore-replay-symbol")).toBeNull();

    fireEvent.click(startBtn);
    expect(onStartTick).not.toHaveBeenCalled();
  });

  test("비수집일이면 시작 버튼이 비활성화되고 종목명 옆에 수집 없음 안내를 표시한다", () => {
    const { onStartTick } = renderDock({
      symbolName: "삼성전자",
      canStartTick: false,
      startDisabledReason: "수집 데이터 없음",
      statusNote: "수집 없음",
    });

    const startBtn = screen.getByTestId("explore-replay-start-tick");
    expect(startBtn.hasAttribute("disabled")).toBe(true);
    expect(startBtn.getAttribute("title")).toBe("수집 데이터 없음");
    expect(screen.getByTestId("explore-replay-symbol").textContent).toBe("삼성전자");
    expect(screen.getByTestId("explore-replay-status").textContent).toBe("수집 없음");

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

  test("종료 × 버튼 클릭으로 onExit이 호출된다", () => {
    const { onExit } = renderDock();

    fireEvent.click(screen.getByRole("button", { name: "실시간 복귀" }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});
