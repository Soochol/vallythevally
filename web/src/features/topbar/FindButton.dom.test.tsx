// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useUiStore } from "../../stores/ui";
import { FindButton } from "./FindButton";

const initialPrefs = useUiStore.getState().prefs;

afterEach(() => {
  cleanup();
  useUiStore.setState({ prefs: initialPrefs });
});

it("검색 단축키를 앞에 보이고 단축키를 비우면 돋보기로 바꾼다", () => {
  const { unmount } = render(<FindButton label="종목 찾기" onClick={() => undefined} />);
  const button = () => screen.getByRole("button", { name: "종목 찾기" });
  expect(button().querySelector("kbd")?.textContent).toBe("/");
  expect(button().querySelector("svg")).toBeNull();
  unmount();
  useUiStore.setState({ prefs: { ...initialPrefs, hotkeys: { ...initialPrefs.hotkeys, search: [] } } });
  render(<FindButton label="종목 찾기" onClick={() => undefined} />);
  expect(button().querySelector("kbd")).toBeNull();
  expect(button().querySelector("svg")).not.toBeNull();
});
