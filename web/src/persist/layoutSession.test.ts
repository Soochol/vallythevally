import { afterEach, expect, test, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../stores/layout";
import { usePersistStore } from "../stores/persist";
import { type Autosave, startAutosave } from "./autosave";
import { clearLayoutDraft, clearUnsaved, readLayoutDraft, readUnsaved, writeLayoutDraft, writeUnsaved } from "./unsaved";
import { createLayoutReceipt } from "./layoutReceipt";

let active: Autosave | undefined;
afterEach(() => { active?.stop(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test.each([true, false])("다음 레이아웃의 수동 저장은 새 경로와 revision을 쓰고 옛 응답에 영향받지 않는다: %s", async (ok) => {
  vi.useFakeTimers();
  useLayoutStore.getState().load(DEFAULT_LAYOUT);
  let resolve = () => {};
  let reject = (_e: unknown) => {};
  const sent: { path: string; body: { revision: number; id: string } }[] = [];
  const drafts: string[] = [];
  const receipt = createLayoutReceipt();
  active = startAutosave({
    receipt,
    put: (path, json) => {
      sent.push({ path, body: JSON.parse(json) });
      return sent.length === 1 ? new Promise<void>((a, b) => { resolve = a; reject = b; }) : Promise.resolve();
    },
    toast: () => {},
    revisions: { layout: 1, ui: 1, watchlist: 1 },
    layoutDraft: { write: (d) => { drafts.push(d.layoutId); return true; }, clear: (id) => drafts.push(`clear:${id}`) },
  });
  const cell = chartWindows(DEFAULT_LAYOUT)[0]!.id;
  useLayoutStore.getState().setStyle(cell, "line");
  const firstSave = active.savers.layout.save();
  const next = { ...DEFAULT_LAYOUT, id: "next" };
  useLayoutStore.getState().load(next);
  const revision = Date.now() + 100_000;
  active.replaceLayout(next, { baseRevision: revision, serverRevision: revision, savedAt: null, serverCharts: [cell] });
  useLayoutStore.getState().setStyle(cell, "bar");
  const second = await active.savers.layout.save();
  expect(second.kind).toBe("saved");
  expect(sent[1]).toMatchObject({ path: "/api/layouts/next", body: { id: "next" } });
  expect(sent[1]!.body.revision).toBeGreaterThan(revision);
  const state = usePersistStore.getState().saves.layout;
  const draftCalls = [...drafts];
  if (ok) resolve(); else reject(new Error("이전 실패"));
  await firstSave;
  await vi.advanceTimersByTimeAsync(100_000);
  expect(usePersistStore.getState().saves.layout).toEqual(state);
  expect(drafts).toEqual(draftCalls);
  expect(receipt.holds("next", cell)).toBe(false);
  expect(sent).toHaveLength(2);
});

test("레이아웃마다 초안 키가 분리되어 다른 레이아웃 초안을 덮거나 지우지 않는다", () => {
  const memory = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  });
  writeLayoutDraft({ layoutId: "other", baseRevision: 10, body: "{}", dirty: true, updatedAt: 10 });
  writeLayoutDraft({ layoutId: "current", baseRevision: 10, body: "{}", dirty: true, updatedAt: 10 });
  clearLayoutDraft("current");
  expect(readLayoutDraft("current")).toBeNull();
  expect(readLayoutDraft("other")?.layoutId).toBe("other");

  writeUnsaved("layout", { path: "/api/layouts/other", revision: 10, body: "{}" });
  clearUnsaved("layout", 10, "/api/layouts/current");
  expect(readUnsaved("layout")?.path).toBe("/api/layouts/other");
  clearUnsaved("layout", 10, "/api/layouts/other");
  expect(readUnsaved("layout")).toBeNull();
});
