// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useSelectionStore } from "../../stores/selection";
import { resetDomAfterEach } from "../../test/domSetup";
import { lazyDialog } from "./lazyDialog";

resetDomAfterEach();

afterEach(() => useSelectionStore.setState({ dialog: null }));

const loaded = () => function Loaded() {
  return <p>열린 대화상자</p>;
};

test("대화상자가 닫혀 있으면 코드를 받지 않는다", () => {
  const load = vi.fn(async () => loaded());
  const Dialog = lazyDialog("screen", load);
  render(<Dialog />);
  expect(load).not.toHaveBeenCalled();
  expect(screen.queryByText("열린 대화상자")).toBeNull();
});

test("그 종류의 대화상자를 열면 코드를 받아 그린다", async () => {
  const load = vi.fn(async () => loaded());
  const Dialog = lazyDialog("screen", load);
  render(<Dialog />);
  act(() => useSelectionStore.getState().openScreenEditor(null));
  expect(await screen.findByText("열린 대화상자")).toBeTruthy();
  expect(load).toHaveBeenCalledOnce();
});

test("다른 종류의 대화상자가 열려도 받지 않는다", () => {
  const load = vi.fn(async () => loaded());
  const Dialog = lazyDialog("screen", load);
  render(<Dialog />);
  act(() => useSelectionStore.getState().openSearch("open"));
  expect(load).not.toHaveBeenCalled();
});

test("미리 받은 대화상자는 열 때 다시 받지 않는다", async () => {
  const load = vi.fn(async () => loaded());
  const Dialog = lazyDialog("screen", load);
  Dialog.preload();
  render(<Dialog />);
  act(() => useSelectionStore.getState().openScreenEditor(null));
  expect(await screen.findByText("열린 대화상자")).toBeTruthy();
  expect(load).toHaveBeenCalledOnce();
});
