// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import "./workspaceAwake";

let Page: (props: { onWorkspace: boolean }) => React.ReactNode;

beforeEach(async () => {
  vi.resetModules();
  const { useWakeWorkspace } = await import("./workspaceAwake");
  Page = ({ onWorkspace }) => {
    const awake = useWakeWorkspace(onWorkspace);
    return (
      <>
        <output>{awake ? "깨움" : "잠듦"}</output>
        <button type="button" data-opens-chart=""><span>종목 줄</span></button>
        <button type="button" data-opens-chart="press">히트맵 칸</button>
        <button type="button" data-opens-chart="hover">차트 메뉴</button>
        <button type="button">다른 단추</button>
      </>
    );
  };
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const state = () => screen.getByRole("status").textContent;
const rest = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

test("차트를 여는 줄에 포인터가 머물면 깨우고, 스쳐 지나가면 깨우지 않는다", () => {
  render(<Page onWorkspace={false} />);
  fireEvent.pointerOver(screen.getByText("종목 줄"));
  rest(30);
  fireEvent.pointerOver(screen.getByText("다른 단추"));
  rest(1_000);
  expect(state()).toBe("잠듦");
  fireEvent.pointerOver(screen.getByText("종목 줄"));
  rest(100);
  expect(state()).toBe("깨움");
});

test("차트 메뉴는 포인터가 닿으면 바로 깨운다", () => {
  render(<Page onWorkspace={false} />);
  fireEvent.pointerOver(screen.getByText("차트 메뉴"));
  expect(state()).toBe("깨움");
});

test("누를 때만 깨우는 칸은 머물러도 그대로이고 누르면 바로 깨운다", () => {
  render(<Page onWorkspace={false} />);
  fireEvent.pointerOver(screen.getByText("히트맵 칸"));
  rest(1_000);
  expect(state()).toBe("잠듦");
  fireEvent.pointerDown(screen.getByText("히트맵 칸"));
  expect(state()).toBe("깨움");
});

test("키보드 초점이 차트를 여는 줄에 오면 깨운다", () => {
  render(<Page onWorkspace={false} />);
  fireEvent.focusIn(screen.getByText("다른 단추"));
  expect(state()).toBe("잠듦");
  fireEvent.focusIn(screen.getByText("종목 줄"));
  expect(state()).toBe("깨움");
});

test("작업 영역을 열면 깨우고, 시장으로 돌아가도 깬 채로 둔다", () => {
  const { rerender } = render(<Page onWorkspace />);
  expect(state()).toBe("깨움");
  rerender(<Page onWorkspace={false} />);
  expect(state()).toBe("깨움");
});
