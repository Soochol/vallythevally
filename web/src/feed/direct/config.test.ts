import { expect, test } from "vitest";
import { readDirectEnabled } from "./config";

const docWith = (content: string | null) => ({ querySelector: () => (content === null ? null : { content }) }) as unknown as Pick<Document, "querySelector">;

test("meta tikk-direct가 on일 때만 직결이 켜진다", () => {
  expect(readDirectEnabled(docWith("on"))).toBe(true);
  expect(readDirectEnabled(docWith("off"))).toBe(false);
  expect(readDirectEnabled(docWith(""))).toBe(false);
  expect(readDirectEnabled(docWith(null))).toBe(false);
  expect(readDirectEnabled(null)).toBe(false);
});
