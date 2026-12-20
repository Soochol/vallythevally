import { beforeEach, expect, test } from "vitest";
import { workArea } from "../../layout/canvas/geometry";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { setPlacementMode } from "./canvasCommands";

beforeEach(() => {
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setWorkspaceArea({ w: 1280, h: 720 });
  useLayoutStore.getState().setCanvasArea(workArea(1280, 720));
});

test("이미 고른 배치 방식을 다시 실행하면 빈 배치를 채우거나 저장 버전을 올리지 않는다", () => {
  useUiStore.getState().setPlacementMode("dock");
  const revisionBefore = useLayoutStore.getState().revision;
  setPlacementMode("dock");
  expect(useLayoutStore.getState().revision).toBe(revisionBefore);
  expect(useLayoutStore.getState().layout.placement).toEqual({ v: 1, dock: null, canvas: null });
});

test("다른 배치 방식으로 바꾸면 배치를 맞추고 UI 설정만 갱신하며 레이아웃 변경됨은 켜지 않는다", () => {
  useUiStore.getState().setPlacementMode("canvas");
  const revisionBefore = useLayoutStore.getState().revision;
  setPlacementMode("dock");
  expect(useUiStore.getState().prefs.placementMode).toBe("dock");
  expect(useLayoutStore.getState().revision).toBe(revisionBefore);
  expect(useLayoutStore.getState().dirty).toBe(false);
  expect(useLayoutStore.getState().layout.placement.dock).not.toBeNull();
});
