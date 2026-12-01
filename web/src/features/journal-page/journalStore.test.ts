import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  JOURNAL_TF_STORAGE_KEY,
  loadJournalTf,
  parseJournalTf,
  saveJournalTf,
  useJournalStore,
} from "./journalStore";
import { JOURNAL_TFS, type JournalTf } from "./journalTypes";

const memory = new Map<string, string>();

beforeEach(() => {
  memory.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memory.set(key, value);
    },
    removeItem: (key: string) => {
      memory.delete(key);
    },
  });
  useJournalStore.setState({ tf: null, selection: null, demoMode: false });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("parseJournalTf accepts all valid timeframes and rejects invalid values", () => {
  const valid: readonly JournalTf[] = ["1", "3", "5", "10", "D"];
  for (const tf of valid) {
    expect(parseJournalTf(tf)).toBe(tf);
  }
  expect(JOURNAL_TFS.map((entry) => entry.tf)).toEqual(valid);

  for (const invalid of ["", "1m", "15", "d", null, undefined, 1, 10, {}, []]) {
    expect(parseJournalTf(invalid)).toBeNull();
  }
});

test("loadJournalTf and saveJournalTf round-trip valid values, reject corrupt values, and clear on null", () => {
  expect(loadJournalTf()).toBeNull();

  for (const { tf } of JOURNAL_TFS) {
    saveJournalTf(tf);
    expect(memory.get(JOURNAL_TF_STORAGE_KEY)).toBe(tf);
    expect(loadJournalTf()).toBe(tf);
  }

  saveJournalTf(null);
  expect(memory.has(JOURNAL_TF_STORAGE_KEY)).toBe(false);
  expect(loadJournalTf()).toBeNull();

  for (const corrupt of ["", "1m", "15", "d", "invalid", "{}"]) {
    memory.set(JOURNAL_TF_STORAGE_KEY, corrupt);
    expect(loadJournalTf()).toBeNull();
  }
});

test("loadJournalTf and saveJournalTf do not throw when localStorage is unavailable or throws", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("read");
    },
    setItem: () => {
      throw new Error("write");
    },
    removeItem: () => {
      throw new Error("remove");
    },
  });
  expect(loadJournalTf()).toBeNull();
  expect(() => saveJournalTf("10")).not.toThrow();
  expect(() => saveJournalTf(null)).not.toThrow();

  vi.stubGlobal("localStorage", undefined);
  expect(loadJournalTf()).toBeNull();
  expect(() => saveJournalTf("5")).not.toThrow();
  expect(() => saveJournalTf(null)).not.toThrow();
});

test("fresh store initialization hydrates valid stored tf and falls back to null on invalid stored values", async () => {
  memory.set(JOURNAL_TF_STORAGE_KEY, "10");
  vi.resetModules();
  const validModule = await import("./journalStore");
  expect(validModule.useJournalStore.getState().tf).toBe("10");

  memory.set(JOURNAL_TF_STORAGE_KEY, "bad");
  vi.resetModules();
  const invalidModule = await import("./journalStore");
  expect(invalidModule.useJournalStore.getState().tf).toBeNull();
});

test("setTf persists tf and selectTrade, selectGroup, and setDemoMode preserve it", () => {
  useJournalStore.getState().setTf("10");
  expect(useJournalStore.getState().tf).toBe("10");
  expect(memory.get(JOURNAL_TF_STORAGE_KEY)).toBe("10");

  useJournalStore.getState().selectTrade("trade-1");
  expect(useJournalStore.getState().selection).toEqual({ kind: "trade", id: "trade-1" });
  expect(useJournalStore.getState().tf).toBe("10");

  useJournalStore.getState().selectGroup("2026-11-27|005930");
  expect(useJournalStore.getState().selection).toEqual({ kind: "group", key: "2026-11-27|005930" });
  expect(useJournalStore.getState().tf).toBe("10");

  useJournalStore.getState().setDemoMode(true);
  expect(useJournalStore.getState().demoMode).toBe(true);
  expect(useJournalStore.getState().selection).toBeNull();
  expect(useJournalStore.getState().tf).toBe("10");

  useJournalStore.getState().setTf(null);
  expect(useJournalStore.getState().tf).toBeNull();
  expect(memory.has(JOURNAL_TF_STORAGE_KEY)).toBe(false);
});
