import { expect, test } from "vitest";
import { parseStoredJournalRules } from "./journalRules";
import { parseUiState, toUiState } from "./uiState";

const known = { id: "r1", kind: "stop", on: true, percent: 2 };
const newer = { id: "r2", kind: "trailing_stop", on: false, width: 3 };

test("새 판에서 만든 규칙 종류는 읽고 다시 저장해도 남는다", () => {
  const parsed = parseUiState({ journalRules: [known, newer] });
  expect(toUiState(parsed.prefs, parsed.extra).journalRules).toEqual([known, newer]);
});

test("모양이 깨진 규칙만 버리고 깨끗하지 않다고 알린다", () => {
  expect(parseStoredJournalRules([known, { kind: "stop" }, null, 3])).toEqual({ rules: [known], clean: false });
  expect(parseStoredJournalRules("규칙")).toEqual({ rules: [], clean: false });
  expect(parseStoredJournalRules(undefined)).toEqual({ rules: [], clean: true });
});
