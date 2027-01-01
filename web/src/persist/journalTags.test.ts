import { expect, test } from "vitest";
import { parseStoredJournalTags } from "./journalTags";

test("저장한 적이 없으면 기본 태그를 쓰도록 비워 둔다", () => {
  expect(parseStoredJournalTags(undefined)).toEqual({ tags: null, clean: true });
  expect(parseStoredJournalTags(null)).toEqual({ tags: null, clean: true });
});

test("틀린 항목과 같은 키의 두 번째 항목은 버리고 나머지를 살린다", () => {
  const kept = { key: "눌림목", name: "눌림", removed: false };
  expect(parseStoredJournalTags([kept, { key: "스윙" }, { ...kept, name: "다른 이름" }])).toEqual({ tags: [kept], clean: false });
  expect(parseStoredJournalTags("눌림목")).toEqual({ tags: null, clean: false });
});
