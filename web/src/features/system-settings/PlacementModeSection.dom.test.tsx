// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useUiStore } from "../../stores/ui";
import { PlacementModeSection } from "./PlacementModeSection";

const media = vi.hoisted(() => ({ desktop: true }));
vi.mock("../../lib/media", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/media")>();
  return { ...original, useMediaQuery: (query: string) => (query === original.DESKTOP_QUERY ? media.desktop : original.useMediaQuery(query)) };
});

beforeEach(() => {
  media.desktop = true;
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, placementMode: "canvas" } }));
});

afterEach(cleanup);

test("시스템 설정 화면의 창 배치 방식에서 고르면 앱 전체 배치 방식이 바뀐다", () => {
  render(<PlacementModeSection />);
  const group = screen.getByRole("radiogroup", { name: "창 배치 방식" });
  expect(within(group).getByRole("radio", { name: "캔버스" }).getAttribute("aria-checked")).toBe("true");

  fireEvent.click(within(group).getByRole("radio", { name: "도킹" }));

  expect(useUiStore.getState().prefs.placementMode).toBe("dock");
  expect(within(group).getByRole("radio", { name: "도킹" }).getAttribute("aria-checked")).toBe("true");
});

test("휴대폰 화면에서는 창 배치 방식을 보이지 않는다", () => {
  media.desktop = false;
  render(<PlacementModeSection />);
  expect(screen.queryByRole("radiogroup", { name: "창 배치 방식" })).toBeNull();
});
