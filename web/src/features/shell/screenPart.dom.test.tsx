// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { Component, lazy, type ReactNode, Suspense } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useAppUpdateStore } from "../../stores/appUpdate";
import { resetDomAfterEach } from "../../test/domSetup";
import { loadScreenPart, ScreenPartBoundary, ScreenPartFailure } from "./screenPart";

resetDomAfterEach();

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  useAppUpdateStore.setState({ reason: null });
});

class Outer extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <p>셸 오류</p> : this.props.children;
  }
}

const shell = (part: ReactNode) => (
  <Outer>
    <p>차트</p>
    <ScreenPartBoundary fallback={<ScreenPartFailure />}>
      <Suspense fallback={null}>{part}</Suspense>
    </ScreenPartBoundary>
  </Outer>
);

test("화면 조각을 받지 못하면 그 자리만 실패로 바뀌고 새로 고침 안내를 남긴다", async () => {
  const Missing = lazy(() => loadScreenPart<{ default: () => ReactNode }>(() => Promise.reject(new TypeError("Failed to fetch"))));
  render(shell(<Missing />));
  expect(await screen.findByRole("button", { name: "새로 고침" })).toBeTruthy();
  expect(screen.getByText("차트")).toBeTruthy();
  expect(useAppUpdateStore.getState().reason).toBe("screen");
});

test("받은 화면이 그리다 낸 오류는 가리지 않고 셸로 올린다", async () => {
  const Broken = () => {
    throw new Error("그리기 오류");
  };
  render(shell(<Broken />));
  expect(await screen.findByText("셸 오류")).toBeTruthy();
  expect(useAppUpdateStore.getState().reason).toBeNull();
});
