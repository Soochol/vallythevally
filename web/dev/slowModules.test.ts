import { expect, test } from "vitest";
import { slowModules } from "./slowModules";

test("지연을 주지 않으면 아무것도 끼우지 않는다", () => {
  expect(slowModules(undefined)).toBeNull();
  expect(slowModules("")).toBeNull();
});

test("수가 아니거나 음수인 지연은 거절한다", () => {
  expect(() => slowModules("느리게")).toThrow("VALLY_UNIT_MODULE_DELAY_MS");
  expect(() => slowModules("-1")).toThrow("VALLY_UNIT_MODULE_DELAY_MS");
});
