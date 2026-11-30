// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useBookReplayStore } from "../../stores/bookReplay";
import { useTickReplayStore } from "../../stores/tickReplay";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import type { ExploreReplayTarget } from "../tick-replay/useExploreReplayTarget";
import { ExploreReplayLayer, ReplayMorph, type ReplayToolbarMode } from "./ReplayMorph";

function makeTarget(overrides: Partial<ExploreReplayTarget> = {}): ExploreReplayTarget {
  return {
    symbolName: "삼성전자",
    barTimeText: "09:02",
    canStartTick: true,
    startDisabledReason: "수집 데이터 없음",
    statusNote: undefined,
    startTick: vi.fn(),
    ...overrides,
  };
}

function renderLayer(
  overrides: Partial<ExploreReplayTarget> = {},
  variant: "desktop" | "phone" = "desktop",
) {
  const target = makeTarget(overrides);
  const onExit = vi.fn();
  const result = render(
    <div role="toolbar" aria-label="호가 복기 툴바">
      <ExploreReplayLayer target={target} onExit={onExit} variant={variant} />
    </div>,
  );
  return { ...result, target, onExit };
}

function renderMorph(mode: ReplayToolbarMode | null) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  const wrap = (nextMode: ReplayToolbarMode | null) => (
    <QueryClientProvider client={client}>
      <ReplayMorph mode={nextMode} />
    </QueryClientProvider>
  );
  const result = render(wrap(mode));
  return {
    ...result,
    rerenderMode: (nextMode: ReplayToolbarMode | null) => result.rerender(wrap(nextMode)),
  };
}

beforeEach(() => {
  installDomShims();
  useServerModeStore.setState({ kind: "public" });
  useUiStore.getState().setBookReplay(false);
  useBookReplayStore.getState().clear();
  useTickReplayStore.getState().stop();
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

describe("ExploreReplayLayer", () => {
  test("데스크톱 탐색 레이어는 복기 탐색 라벨, 종목명, 봉 시각, Space 틱 재생 버튼, Esc 키캡, 종료 버튼을 순서대로 표시한다", () => {
    renderLayer({ canStartTick: true, barTimeText: "09:02" });

    const toolbar = screen.getByRole("toolbar", { name: "호가 복기 툴바" });
    const startBtn = screen.getByTestId("explore-replay-start-tick");
    const symbol = screen.getByTestId("explore-replay-symbol");
    const time = screen.getByTestId("explore-replay-time");
    const exitBtn = screen.getByTestId("explore-replay-exit");
    const kbds = [...toolbar.querySelectorAll("kbd.replay-kbd")];

    expect(toolbar.textContent ?? "").toContain("복기 탐색");
    expect(symbol.textContent).toBe("삼성전자");
    expect(time.textContent).toBe("09:02");
    expect(startBtn.querySelector("kbd")?.textContent).toBe("Space");
    expect(startBtn.textContent?.trim()).toBe("Space 여기서 틱 재생");
    expect(startBtn.textContent ?? "").not.toMatch(/\d{2}:\d{2}/);
    expect(kbds.map((el) => el.textContent)).toEqual(["Space", "Esc"]);
    expect(exitBtn.getAttribute("aria-label")).toBe("실시간 복귀");

    expect(screen.queryByTestId("explore-replay-status")).toBeNull();
    expect(screen.queryByTestId("explore-replay-guide")).toBeNull();
    expect(toolbar.textContent ?? "").not.toContain("1분 스냅샷");
    expect(toolbar.textContent ?? "").not.toContain("포인터 탐색");

    expect(symbol.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(time.compareDocumentPosition(startBtn) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(startBtn.compareDocumentPosition(kbds[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(kbds[1]!.compareDocumentPosition(exitBtn) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  test("종목이 아직 가리켜지지 않으면 시작 버튼이 비활성화되고 차트 가리키기 안내를 표시한다", () => {
    const { target } = renderLayer({
      symbolName: null,
      barTimeText: null,
      canStartTick: false,
      startDisabledReason: "분봉 차트의 봉을 먼저 가리키세요",
    });

    const startBtn = screen.getByTestId("explore-replay-start-tick");
    expect(startBtn.hasAttribute("disabled")).toBe(true);
    expect(startBtn.getAttribute("title")).toBe("분봉 차트의 봉을 먼저 가리키세요");
    expect(screen.getByTestId("explore-replay-guide").textContent).toBe("차트 가리키기");
    expect(screen.queryByTestId("explore-replay-symbol")).toBeNull();
    expect(screen.queryByTestId("explore-replay-time")).toBeNull();

    fireEvent.click(startBtn);
    expect(target.startTick).not.toHaveBeenCalled();
  });

  test("비수집일이면 시작 버튼이 비활성화되고 종목명 옆에 수집 없음 안내를 표시한다", () => {
    const { target } = renderLayer({
      symbolName: "삼성전자",
      barTimeText: "09:05",
      canStartTick: false,
      startDisabledReason: "수집 데이터 없음",
      statusNote: "수집 없음",
    });

    const startBtn = screen.getByTestId("explore-replay-start-tick");
    expect(startBtn.hasAttribute("disabled")).toBe(true);
    expect(startBtn.getAttribute("title")).toBe("수집 데이터 없음");
    expect(screen.getByTestId("explore-replay-symbol").textContent).toBe("삼성전자");
    expect(screen.getByTestId("explore-replay-time").textContent).toBe("09:05");
    expect(screen.getByTestId("explore-replay-status").textContent).toBe("수집 없음");

    fireEvent.click(startBtn);
    expect(target.startTick).not.toHaveBeenCalled();
  });

  test("canStartTick이 true이면 시작 버튼 클릭으로 startTick이 호출된다", () => {
    const { target } = renderLayer({ canStartTick: true });

    const startBtn = screen.getByTestId("explore-replay-start-tick");
    expect(startBtn.hasAttribute("disabled")).toBe(false);

    fireEvent.click(startBtn);
    expect(target.startTick).toHaveBeenCalledTimes(1);
  });

  test("종료 × 버튼 클릭으로 onExit이 호출된다", () => {
    const { onExit } = renderLayer();

    fireEvent.click(screen.getByRole("button", { name: "실시간 복귀" }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  test("폰 탐색 레이어는 터치 안내 문구와 축약 CTA를 표시한다", () => {
    renderLayer({ symbolName: null, barTimeText: null, canStartTick: false }, "phone");

    expect(screen.getByTestId("explore-replay-guide").textContent).toBe("차트를 눌러 가리키기");
    expect(screen.getByTestId("explore-replay-start-tick").textContent?.trim()).toBe("여기서 재생");
  });
});

describe("ReplayMorph", () => {
  test("mode가 null이면 아무것도 그리지 않는다", () => {
    const { container } = renderMorph(null);
    expect(container.firstChild).toBeNull();
  });

  test("idle, explore, tick 모드에 따라 버튼과 툴바 접근성 상태를 전환한다", () => {
    const { container, rerenderMode } = renderMorph("idle");

    const shell = container.querySelector(".replay-morph")!;
    const idleBtn = screen.getByRole("button", { name: "호가 복기" });
    const toolbarEl = container.querySelector(".replay-morph-bar") as HTMLElement;

    expect(shell.getAttribute("data-mode")).toBe("idle");
    expect(idleBtn.getAttribute("aria-pressed")).toBe("false");
    expect(idleBtn.getAttribute("data-replay-mode")).toBe("idle");
    expect(idleBtn.getAttribute("tabindex")).toBe("0");
    expect(toolbarEl.getAttribute("aria-hidden")).toBe("true");
    expect(toolbarEl.hasAttribute("inert")).toBe(true);

    fireEvent.click(idleBtn);
    expect(useUiStore.getState().prefs.bookReplay).toBe(true);

    rerenderMode("explore");
    expect(shell.getAttribute("data-mode")).toBe("explore");
    expect(idleBtn.getAttribute("aria-hidden")).toBe("true");
    expect(idleBtn.getAttribute("tabindex")).toBe("-1");
    expect(toolbarEl.getAttribute("aria-hidden")).toBeNull();
    expect(toolbarEl.hasAttribute("inert")).toBe(false);
    expect(screen.getByRole("toolbar", { name: "호가 복기 툴바" })).toBe(toolbarEl);

    fireEvent.click(screen.getByTestId("explore-replay-exit"));
    expect(useUiStore.getState().prefs.bookReplay).toBe(false);

    rerenderMode("tick");
    expect(shell.getAttribute("data-mode")).toBe("tick");
    expect(idleBtn.getAttribute("aria-pressed")).toBe("true");
    expect(idleBtn.getAttribute("aria-hidden")).toBeNull();
    expect(idleBtn.getAttribute("tabindex")).toBe("0");
    expect(idleBtn.getAttribute("data-replay-mode")).toBe("tick");
    expect(idleBtn.getAttribute("title")).toBe("호가 복기 끄기 (틱 재생 중)");
    expect(toolbarEl.hasAttribute("inert")).toBe(true);
  });

  test("초기 마운트에서는 포커스를 옮기지 않고 idle↔explore 전환에서만 포커스를 이동한다", () => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 100, 30)] as unknown as DOMRectList);

    const { container, rerenderMode } = renderMorph("explore");
    const idleBtn = container.querySelector(".replay-morph-idle") as HTMLElement;
    const toolbarEl = container.querySelector(".replay-morph-bar") as HTMLElement;
    expect(document.activeElement).not.toBe(toolbarEl);

    rerenderMode("idle");
    expect(document.activeElement).toBe(idleBtn);

    rerenderMode("explore");
    expect(document.activeElement).toBe(toolbarEl);

    rerenderMode("tick");
    expect(document.activeElement).not.toBe(idleBtn);

    rerenderMode("explore");
    expect(document.activeElement).toBe(toolbarEl);

    rerenderMode("idle");
    expect(document.activeElement).toBe(idleBtn);
  });
});
