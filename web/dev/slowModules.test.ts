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

test("지연을 주면 늦추기가 건너뛰어지지 않게 변환 캐시를 끈다", () => {
  const config = slowModules("60")?.config;
  expect(typeof config === "function" ? config.call({} as never, {}, { command: "serve", mode: "test" }) : config).toEqual({ test: { fsModuleCache: false } });
});
