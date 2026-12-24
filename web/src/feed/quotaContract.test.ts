import { expect, test } from "vitest";
import quotaSource from "../../../crates/feed-hub/src/quota.rs?raw";
import { RELAY_CHIP_TEXT, RELAY_EXPLANATION_LINES, RELAY_SYMBOL_LIMIT } from "../features/relay-limits/copy";
import { ACCOUNT_SYMBOL_QUOTA } from "./hub";

test("계정 하나가 허브로 받는 실시간 종목 상한의 처음 값은 100이다", () => {
  expect(ACCOUNT_SYMBOL_QUOTA).toBe(100);
});

test("웹의 종목 상한은 허브 서버의 처음 값과 같다", () => {
  const declared = /pub const DEFAULT_ACCOUNT_SYMBOLS: usize = (\d+);/.exec(quotaSource)?.[1];
  expect(Number(declared)).toBe(ACCOUNT_SYMBOL_QUOTA);
});

test("화면 안내는 같은 상한을 말한다", () => {
  expect(RELAY_SYMBOL_LIMIT).toBe(ACCOUNT_SYMBOL_QUOTA);
  expect(RELAY_CHIP_TEXT).toBe(`실시간 ${ACCOUNT_SYMBOL_QUOTA}종목까지`);
  expect(RELAY_EXPLANATION_LINES.join(" ")).toContain(`${ACCOUNT_SYMBOL_QUOTA}종목까지`);
});
