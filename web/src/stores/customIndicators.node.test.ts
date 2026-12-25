import { readFile } from "node:fs/promises";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api/customIndicators";
import type { CustomIndicator } from "../api/generated/CustomIndicator";
import type { CustomIndicatorInput } from "../api/generated/CustomIndicatorInput";
import { ApiRequestError } from "../api/http";
import initScript from "../wasm/script/script.js";
import { readLocalCustomIndicators, resetCustomIndicators } from "./customIndicatorLibrary";
import { ensureCustomIndicators, LOCAL_CUSTOM_INDICATORS_KEY, removeEntry, saveEntry, useCustomIndicators } from "./customIndicators";
import { usePersistStore } from "./persist";
import { runLatestToastUndo, useSelectionStore, visibleToasts } from "./selection";

beforeAll(async () => {
  await initScript({ module_or_path: await readFile(new URL("../wasm/script/script_bg.wasm", import.meta.url)) });
});

beforeEach(() => {
  const held = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
    clear: () => held.clear(),
  });
  usePersistStore.setState({ phase: { kind: "visitor" } });
  resetCustomIndicators();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  usePersistStore.setState({ phase: { kind: "restoring" } });
});

const draft = (id: string, name = id) => ({ id, name, source: "plot(close, \"값\")", look: { plots: [], place: null } });
const names = () => useCustomIndicators.getState().entries.map((entry) => entry.name);
const toasts = () => visibleToasts(useSelectionStore.getState()).map((toast) => toast.text);
const stored = (input: CustomIndicatorInput) => input as unknown as CustomIndicator;

test("로그인 전에는 이 브라우저에 저장하고, 다시 열면 코드를 읽어 낸 지표로 돌려준다", async () => {
  await saveEntry(draft("a", "첫째"));
  expect(readLocalCustomIndicators().map((doc) => doc.name)).toEqual(["첫째"]);

  resetCustomIndicators();
  await ensureCustomIndicators();
  expect(useCustomIndicators.getState().status).toBe("ready");
  expect(useCustomIndicators.getState().entries[0]?.definition?.plots.map((plot) => plot.label)).toEqual(["값"]);
});

test("지우면 바로 빠지고 되돌리기를 누르면 다시 저장된다", async () => {
  await saveEntry(draft("a", "첫째"));
  removeEntry("a");
  expect(names()).toEqual([]);
  await vi.waitFor(() => expect(localStorage.getItem(LOCAL_CUSTOM_INDICATORS_KEY)).toBeNull());
  expect(toasts()).toContain("‘첫째’ 지표를 지웠습니다");

  runLatestToastUndo();
  await vi.waitFor(() => expect(readLocalCustomIndicators().map((doc) => doc.name)).toEqual(["첫째"]));
  expect(names()).toEqual(["첫째"]);
});

test("로그인하면 브라우저의 지표를 계정으로 옮기고 저장된 것만 브라우저에서 지운다", async () => {
  await saveEntry(draft("a", "옮김"));
  await saveEntry(draft("b", "남음"));
  const uploaded: string[] = [];
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue([]);
  vi.spyOn(api, "saveCustomIndicator").mockImplementation(async (input) => {
    if (input.id === "b") throw new ApiRequestError("network", "연결할 수 없습니다");
    uploaded.push(input.id);
    return stored(input);
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});

  usePersistStore.setState({ phase: { kind: "ready" } });
  await ensureCustomIndicators();

  expect(uploaded).toEqual(["a"]);
  expect(readLocalCustomIndicators().map((doc) => doc.name)).toEqual(["남음"]);
  expect(names().sort()).toEqual(["남음", "옮김"]);
});

test("계정 저장이 실패하면 알리고, 고친 내용은 화면에 남는다", async () => {
  usePersistStore.setState({ phase: { kind: "ready" } });
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue([]);
  vi.spyOn(api, "saveCustomIndicator").mockRejectedValue(new ApiRequestError("network", "연결할 수 없습니다"));

  await expect(saveEntry(draft("a", "첫째"))).rejects.toThrow();
  expect(names()).toEqual(["첫째"]);
  expect(toasts()).toContain("‘첫째’ 지표를 저장하지 못했습니다");
});
test("브라우저 저장소를 쓸 수 없어도 로그인 상태가 바뀔 때 앱 부팅을 막지 않는다", () => {
  const blocked = () => {
    throw new DOMException("denied", "SecurityError");
  };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked, clear: blocked });
  expect(() => usePersistStore.setState({ phase: { kind: "ready" } as never })).not.toThrow();
});
