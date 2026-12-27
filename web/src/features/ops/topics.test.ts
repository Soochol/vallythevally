import { expect, test } from "vitest";
import { attentionCount, orderTopics, type Topic } from "./topics";

const topic = (id: string, attention: string | null): Topic<string> => ({ id, title: id, state: "", attention, detail: "", aside: "" });

test("확인할 것이 있는 항목이 원래 순서를 지킨 채 위로 오고 그 수만 센다", () => {
  const topics = [topic("a", null), topic("b", "늦음"), topic("c", null), topic("d", "끊김")];
  expect(orderTopics(topics).map((entry) => entry.id)).toEqual(["b", "d", "a", "c"]);
  expect(attentionCount(topics)).toBe(2);
  expect(attentionCount([topic("a", null)])).toBe(0);
});
