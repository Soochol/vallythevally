import { expect, test } from "vitest";
import type { StoredJournalTags } from "../../persist/journalTags";
import { addTag, MAX_SHOWN_TAGS, nameInTags, removeTag, renameTag, tagName, withAddedTag, withoutRemovedTags, withRemovedTag, withRenamedTag } from "./journalTags";
import { useUiStore } from "../../stores/ui";
import { useJournalStore } from "./journalStore";
import type { JournalTrade } from "./journalTypes";

const TAGS: StoredJournalTags = [
  { key: "눌림목", name: "눌림목", removed: false },
  { key: "스윙", name: "스윙", removed: false },
];

test("이름 앞의 #과 공백은 떼고 더하며 빈 이름은 더하지 않는다", () => {
  expect(withAddedTag(TAGS, " #상한가 따라잡기 ")).toEqual({ tags: [...TAGS, { key: "상한가 따라잡기", name: "상한가 따라잡기", removed: false }], key: "상한가 따라잡기" });
  expect(withAddedTag(TAGS, " # ")).toBeNull();
});

test("이미 있는 이름을 더하면 있던 태그를 쓴다", () => {
  expect(withAddedTag(TAGS, "스윙")).toEqual({ tags: TAGS, key: "스윙" });
});

test("이름을 바꾸면 매매에 붙은 키는 그대로이고 보이는 이름만 바뀐다", () => {
  const renamed = withRenamedTag(TAGS, "눌림목", "눌림 매수")!;
  expect(renamed.map(({ key }) => key)).toEqual(["눌림목", "스윙"]);
  expect(nameInTags(renamed, "눌림목")).toBe("눌림 매수");
});

test("바꾸기 전 이름으로 새 태그를 만들어도 예전 매매와 섞이지 않는다", () => {
  const renamed = withRenamedTag(TAGS, "눌림목", "눌림 매수")!;
  const added = withAddedTag(renamed, "눌림목")!;
  expect(added.key).not.toBe("눌림목");
  expect(nameInTags(added.tags, added.key)).toBe("눌림목");
  expect(nameInTags(added.tags, "눌림목")).toBe("눌림 매수");
});

test("다른 태그가 쓰는 이름으로는 바꾸지 않는다", () => {
  expect(withRenamedTag(TAGS, "눌림목", "스윙")).toBeNull();
  expect(withRenamedTag(TAGS, "눌림목", "눌림목")).toBe(TAGS);
});

test("지운 태그도 이름은 남고 다시 더하면 같은 태그로 돌아온다", () => {
  const removed = withRemovedTag(withRenamedTag(TAGS, "눌림목", "눌림 매수")!, "눌림목");
  expect(nameInTags(removed, "눌림목")).toBe("눌림 매수");
  expect(withAddedTag(removed, "눌림 매수")?.key).toBe("눌림목");
});

test("태그가 상한까지 찼으면 더하지 않는다", () => {
  const full = Array.from({ length: MAX_SHOWN_TAGS }, (_, index) => ({ key: `t${index}`, name: `t${index}`, removed: false }));
  expect(withAddedTag(full, "하나 더")).toBeNull();
  expect(withAddedTag(withRemovedTag(full, "t0"), "하나 더")?.key).toBe("하나 더");
});

test("지운 태그는 앱이 처음부터 붙이는 태그에서도 빠지고 나머지 매매는 같은 객체다", () => {
  const swing = { id: "a", defaultTags: ["스윙", "돌파매매"] } as unknown as JournalTrade;
  const plain = { id: "b", defaultTags: ["돌파매매"] } as unknown as JournalTrade;
  const shown = withoutRemovedTags([swing, plain], new Set(["스윙"]));
  expect(shown[0]!.defaultTags).toEqual(["돌파매매"]);
  expect(shown[1]).toBe(plain);
});

test("예시 화면에서 고친 태그는 계정 설정에 저장하지 않는다", () => {
  const before = useUiStore.getState().prefs.journalTags;
  useJournalStore.setState({ demoMode: true });
  const key = addTag("예시 태그")!;
  renameTag(key, "예시 이름");
  removeTag("스윙");
  expect(tagName(key)).toBe("예시 이름");
  useJournalStore.setState({ demoMode: false });
  expect(tagName(key)).toBe(key);
  expect(useUiStore.getState().prefs.journalTags).toBe(before);
});
