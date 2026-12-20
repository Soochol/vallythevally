import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as autosave from "../../persist/autosave";
import { useDrawingSave } from "../../chart/drawings/sync";
import { usePersistStore } from "../../stores/persist";
import { layoutMenu } from "../layouts/presentation";
import { retryAll } from "./SaveStatus";

beforeEach(() => {
  usePersistStore.setState({
    phase: { kind: "ready" },
    saves: { layout: { kind: "idle" }, ui: { kind: "idle" }, watchlist: { kind: "idle" } },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("retryAll은 레이아웃 저장이 오류로 실패했을 때 layoutMenu.save()도 다시 부른다", () => {
  const retryOthers = vi.spyOn(autosave, "retryFailedSaves").mockImplementation(() => {});
  const retryDrawings = vi.spyOn(useDrawingSave.getState(), "retry").mockImplementation(() => {});
  const saveLayout = vi.spyOn(layoutMenu, "save").mockResolvedValue(undefined);

  usePersistStore.setState((s) => ({
    saves: { ...s.saves, layout: { kind: "failed", reason: "error", message: "네트워크 오류" } },
  }));

  retryAll();

  expect(retryOthers).toHaveBeenCalledOnce();
  expect(retryDrawings).toHaveBeenCalledOnce();
  expect(saveLayout).toHaveBeenCalledOnce();
});

test("retryAll은 레이아웃이 too_large이거나 실패가 아니면 layoutMenu.save()를 부르지 않는다", () => {
  vi.spyOn(autosave, "retryFailedSaves").mockImplementation(() => {});
  vi.spyOn(useDrawingSave.getState(), "retry").mockImplementation(() => {});
  const saveLayout = vi.spyOn(layoutMenu, "save").mockResolvedValue(undefined);

  retryAll();
  expect(saveLayout).not.toHaveBeenCalled();

  usePersistStore.setState((s) => ({
    saves: { ...s.saves, layout: { kind: "failed", reason: "too_large" } },
  }));
  retryAll();
  expect(saveLayout).not.toHaveBeenCalled();
});
