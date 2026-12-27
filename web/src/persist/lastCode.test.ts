import { expect, it } from "vitest";
import { parseLastCode } from "./lastCode";

it("마지막에 보던 코드를 읽는다", () => {
  expect(parseLastCode('{"kind":"mine","indicatorId":"a"}')).toEqual({ kind: "mine", indicatorId: "a" });
  expect(parseLastCode('{"kind":"builtin","configId":"m5","indicator":"ma"}')).toEqual({ kind: "builtin", configId: "m5", indicator: "ma" });
});

it("비었거나 깨진 값은 보던 코드가 없는 것으로 본다", () => {
  for (const raw of [null, "", "{", "null", "3", '{"kind":"mine"}', '{"kind":"builtin","configId":"m5"}', '{"kind":"new"}']) expect(parseLastCode(raw)).toBeNull();
});
