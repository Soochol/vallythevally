import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  clearLayoutDraft,
  clearUnsaved,
  layoutDraftValue,
  readLayoutDraft,
  readLegacyLayoutUnsaved,
  readUnsaved,
  writeLayoutDraft,
  writeUnsaved,
  type LayoutDraft,
} from "./unsaved";

const memory = new Map<string, string>();

beforeEach(() => {
  memory.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("레이아웃 초안은 id마다 따로 쓰고 읽고 지운다", () => {
  const draftA: LayoutDraft = { layoutId: "L1", baseRevision: 10, body: JSON.stringify({ id: "L1", name: "기본" }), dirty: true, updatedAt: 100 };
  const draftB: LayoutDraft = { layoutId: "L2", baseRevision: 20, body: JSON.stringify({ id: "L2", name: "복기" }), dirty: false, updatedAt: 200 };
  writeLayoutDraft(draftA);
  writeLayoutDraft(draftB);

  expect(readLayoutDraft("L1")).toEqual(draftA);
  expect(readLayoutDraft("L2")).toEqual(draftB);
  expect(layoutDraftValue(draftA)).toEqual({ id: "L1", name: "기본" });

  clearLayoutDraft("L1");
  expect(readLayoutDraft("L1")).toBeNull();
  expect(readLayoutDraft("L2")).toEqual(draftB);
});

test("clearLayoutDraft는 같은 경로의 옛 vv.unsaved.layout도 함께 지우고 다른 레이아웃 것은 남긴다", () => {
  writeUnsaved("layout", { path: "/api/layouts/L1", revision: 15, body: JSON.stringify({ id: "L1" }) });
  clearLayoutDraft("L2");
  expect(readUnsaved("layout")?.path).toBe("/api/layouts/L1");
  clearLayoutDraft("L1");
  expect(readUnsaved("layout")).toBeNull();
});

test("readLegacyLayoutUnsaved는 서버보다 새 옛 미저장본만 dirty 초안으로 읽는다", () => {
  writeUnsaved("layout", { path: "/api/layouts/L1", revision: 12, body: JSON.stringify({ id: "L1", name: "기본", revision: 12 }) });
  expect(readLegacyLayoutUnsaved("L1", 10)).toEqual({
    layoutId: "L1",
    baseRevision: 10,
    body: JSON.stringify({ id: "L1", name: "기본", revision: 12 }),
    dirty: true,
    updatedAt: 12,
  });
  expect(readLegacyLayoutUnsaved("L1", 12)).toBeNull();
  expect(readLegacyLayoutUnsaved("L2", 10)).toBeNull();
  clearUnsaved("layout", 12, "/api/layouts/L1");
  expect(readLegacyLayoutUnsaved("L1", 10)).toBeNull();
});

test("깨진 JSON이나 layoutId가 어긋난 초안은 없는 것으로 본다", () => {
  memory.set("vv.layout.draft.L1", "{bad");
  expect(readLayoutDraft("L1")).toBeNull();
  memory.set("vv.layout.draft.L1", JSON.stringify({ layoutId: "OTHER", baseRevision: 1, body: "{}", dirty: true, updatedAt: 1 }));
  expect(readLayoutDraft("L1")).toBeNull();
});
