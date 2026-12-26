// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useJournalStore } from "./journalStore";

const NOTES_KEY = "vally.journal.notes.v1";
const note = (memo: string) => ({ memo, tags: [] });

function saveInOtherTab(notes: Record<string, { memo: string; tags: string[] }>): void {
  localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
  window.dispatchEvent(new StorageEvent("storage", { key: NOTES_KEY }));
}

beforeEach(() => {
  localStorage.clear();
  useJournalStore.setState({ notes: {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  useJournalStore.setState({ notes: {} });
});

test("브라우저에 둔 메모도 다른 탭에서 고치면 보이고, 이어서 저장해도 다른 탭의 메모를 지우지 않는다", () => {
  saveInOtherTab({ first: note("다른 탭 메모") });
  expect(useJournalStore.getState().notes).toEqual({ first: note("다른 탭 메모") });
  useJournalStore.getState().saveMemo("second", "이 탭 메모", []);
  expect(JSON.parse(localStorage.getItem(NOTES_KEY)!)).toEqual({ first: note("다른 탭 메모"), second: note("이 탭 메모") });
});

test("브라우저에 저장하지 못한 메모는 다른 탭의 메모가 덮지 않는다", () => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new DOMException("가득 참", "QuotaExceededError"); } });
  useJournalStore.getState().saveMemo("first", "저장하지 못한 메모", []);
  vi.unstubAllGlobals();
  saveInOtherTab({ first: note("다른 탭 메모") });
  expect(useJournalStore.getState().notes.first).toEqual(note("저장하지 못한 메모"));
  useJournalStore.getState().saveMemo("first", "다시 저장한 메모", []);
  expect(JSON.parse(localStorage.getItem(NOTES_KEY)!)).toEqual({ first: note("다시 저장한 메모") });
});
