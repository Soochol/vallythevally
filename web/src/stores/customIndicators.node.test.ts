import { readFile } from "node:fs/promises";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api/customIndicators";
import type { CustomIndicator } from "../api/generated/CustomIndicator";
import type { CustomIndicatorInput } from "../api/generated/CustomIndicatorInput";
import { ApiRequestError } from "../api/http";
import initScript from "../wasm/script/script.js";
import { discardDocument, flushDocuments, readLocalCustomIndicators, resetCustomIndicators } from "./customIndicatorLibrary";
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

test("계정으로 못 옮긴 지표를 지우면 다음에 열 때 되살아나지 않는다", async () => {
  await saveEntry(draft("a", "못 옮김"));
  const account = new Map<string, CustomIndicator>();
  let online = false;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(api, "fetchCustomIndicators").mockImplementation(async () => [...account.values()]);
  vi.spyOn(api, "saveCustomIndicator").mockImplementation(async (input) => {
    if (!online) throw new ApiRequestError("network", "연결할 수 없습니다");
    account.set(input.id, stored(input));
    return stored(input);
  });
  const removed = vi.spyOn(api, "deleteCustomIndicator").mockImplementation(async (id) => void account.delete(id));
  usePersistStore.setState({ phase: { kind: "ready" } });
  await ensureCustomIndicators();
  expect(names()).toEqual(["못 옮김"]);
  online = true;
  removeEntry("a");
  await vi.waitFor(() => expect(removed).toHaveBeenCalled());
  await new Promise((done) => setTimeout(done, 0));
  resetCustomIndicators();
  await ensureCustomIndicators();
  expect(names()).toEqual([]);
  expect(readLocalCustomIndicators()).toEqual([]);
});

test("브라우저에 남은 공백 있는 이름은 다듬어 계정으로 옮긴다", async () => {
  localStorage.setItem(LOCAL_CUSTOM_INDICATORS_KEY, JSON.stringify([{ ...draft("a", "내 평균 "), revision: 5 }]));
  const sent: string[] = [];
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue([]);
  vi.spyOn(api, "saveCustomIndicator").mockImplementation(async (input) => {
    sent.push(input.name);
    return stored(input);
  });
  usePersistStore.setState({ phase: { kind: "ready" } });
  await ensureCustomIndicators();
  expect(sent).toEqual(["내 평균"]);
  expect(names()).toEqual(["내 평균"]);
  expect(readLocalCustomIndicators()).toEqual([]);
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

test("계정에는 잇달아 고친 것 중 마지막 것만 잠시 뒤에 보낸다", async () => {
  usePersistStore.setState({ phase: { kind: "ready" } });
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue([]);
  const put = vi.spyOn(api, "saveCustomIndicator").mockImplementation(async (input) => stored(input));
  await ensureCustomIndicators();

  const saves = ["가", "나", "다"].map((name) => saveEntry(draft("a", name)));
  await vi.waitFor(() => expect(names()).toEqual(["다"]));
  expect(put).not.toHaveBeenCalled();

  await Promise.all(saves);
  expect(put.mock.calls.map(([input]) => input.name)).toEqual(["다"]);
});

test("판을 닫거나 화면을 떠나면 기다리던 저장을 바로 보낸다", async () => {
  usePersistStore.setState({ phase: { kind: "ready" } });
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue([]);
  const put = vi.spyOn(api, "saveCustomIndicator").mockImplementation(async (input) => stored(input));
  await ensureCustomIndicators();

  const saved = saveEntry(draft("a", "첫째"));
  await vi.waitFor(() => expect(names()).toEqual(["첫째"]));
  flushDocuments(true);
  await saved;
  expect(put.mock.calls).toEqual([[expect.objectContaining({ name: "첫째" }), true]]);
});

test("만들자마자 버린 지표는 계정에 올리지 않는다", async () => {
  usePersistStore.setState({ phase: { kind: "ready" } });
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue([]);
  const put = vi.spyOn(api, "saveCustomIndicator").mockImplementation(async (input) => stored(input));
  const remove = vi.spyOn(api, "deleteCustomIndicator").mockRejectedValue(new ApiRequestError("not_found", "없습니다"));
  await ensureCustomIndicators();
  const before = toasts();

  const saved = saveEntry(draft("a", "첫째"));
  await vi.waitFor(() => expect(names()).toEqual(["첫째"]));
  await discardDocument("a");
  await saved;
  expect(put).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledWith("a");
  expect(names()).toEqual([]);
  expect(toasts()).toEqual(before);
});

test("브라우저 저장소를 쓸 수 없어도 로그인 상태가 바뀔 때 앱 부팅을 막지 않는다", () => {
  const blocked = () => {
    throw new DOMException("denied", "SecurityError");
  };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked, clear: blocked });
  expect(() => usePersistStore.setState({ phase: { kind: "ready" } as never })).not.toThrow();
});

test("지운 지표를 다른 길로 되살린 뒤에는 알림의 되돌리기가 새 코드를 덮지 않는다", async () => {
  await saveEntry(draft("a", "내것"));
  const { definition: _definition, revision: _revision, ...held } = useCustomIndicators.getState().entries[0]!;
  removeEntry("a");
  await saveEntry(held);
  await saveEntry({ ...held, source: 'plot(open, "o")' });
  expect(runLatestToastUndo()).toBe(false);
  expect(useCustomIndicators.getState().entries[0]!.source).toBe('plot(open, "o")');
});

test("설명과 처음 코드와 저장한 시각을 브라우저에서 계정으로 옮기고 지웠다 되돌려도 지킨다", async () => {
  await saveEntry({ ...draft("a", "첫째"), description: "  한 줄\n설명  ", originSource: "plot(open, \"처음\")" });
  expect(readLocalCustomIndicators()).toMatchObject([{ description: "한 줄 설명", originSource: "plot(open, \"처음\")" }]);

  resetCustomIndicators();
  const account = new Map<string, CustomIndicator>();
  vi.spyOn(api, "fetchCustomIndicators").mockImplementation(async () => [...account.values()]);
  vi.spyOn(api, "saveCustomIndicator").mockImplementation(async (input) => {
    account.set(input.id, { ...input, updatedAt: 1234 });
    return account.get(input.id)!;
  });
  vi.spyOn(api, "deleteCustomIndicator").mockImplementation(async (id) => void account.delete(id));
  usePersistStore.setState({ phase: { kind: "ready" } });
  await ensureCustomIndicators();
  const kept = { description: "한 줄 설명", originSource: "plot(open, \"처음\")" };
  expect(useCustomIndicators.getState().entries).toMatchObject([{ ...kept, updatedAt: 1234 }]);

  removeEntry("a");
  await vi.waitFor(() => expect(account.size).toBe(0));
  runLatestToastUndo();
  await vi.waitFor(() => expect([...account.values()]).toMatchObject([kept]));
});

test("설명 칸과 처음 코드 칸이 없는 옛 문서와 빈 문자열로 온 문서가 그대로 열린다", async () => {
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue([
    { ...draft("old", "옛것"), revision: 1, updatedAt: 1 },
    { ...draft("empty", "빈 칸"), revision: 1, updatedAt: 2, description: "", originSource: "" },
  ]);
  usePersistStore.setState({ phase: { kind: "ready" } });
  await ensureCustomIndicators();
  const { entries } = useCustomIndicators.getState();
  expect(entries.map((entry) => [entry.name, "description" in entry, "originSource" in entry, entry.definition !== null])).toEqual([["옛것", false, false, true], ["빈 칸", false, false, true]]);
});

test("계정에 저장하지 못한 지표는 저장 실패로 남는다", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue([]);
  vi.spyOn(api, "saveCustomIndicator").mockRejectedValue(new ApiRequestError("network", "연결할 수 없습니다"));
  usePersistStore.setState({ phase: { kind: "ready" } });
  await ensureCustomIndicators();
  const saving = saveEntry(draft("a", "첫째"));
  await vi.waitFor(() => expect(useCustomIndicators.getState().entries[0]?.unsaved).toBe("saving"));
  flushDocuments();
  await expect(saving).rejects.toThrow();
  expect(useCustomIndicators.getState().entries).toMatchObject([{ unsaved: "failed" }]);
});
