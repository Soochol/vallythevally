import { describe, expect, test } from "vitest";
import ENGINE_MOD from "../../../../crates/direct-engine/src/engine/mod.rs?raw";
import RATE_LIMIT from "../../../../crates/broker-core/src/limit.rs?raw";
import { ENGINE_READY_WAIT_MS as PORT_READY_WAIT_MS } from "../../feed/enginePort";
import {
  ANSWER_SLACK_MS,
  ENGINE_ANSWER_LATEST_MS,
  ENGINE_HTTP_TIMEOUT_MS,
  ENGINE_ORDER_RATE_LIMIT_RESENDS,
  ENGINE_READY_WAIT_MS,
  ENGINE_SEND_WINDOW_MS,
  ENGINE_WINDOW_MARGIN_MS,
  INTENT_TIMEOUT_MS,
  LEDGER_TIMEOUT_MS,
  MARK_TIMEOUT_MS,
  ORDER_WAIT_MS,
  REPORT_RETRY_FIRST_MS,
  REPORT_RETRY_MAX_MS,
  RESEND_WAIT_MAX_MS,
  RESOLVE_TIMEOUT_MS,
  SEND_DEADLINE_MS,
} from "./orderBudget";

const rustConst = (source: string, name: string): number => {
  const found = new RegExp(`pub const ${name}: [a-z0-9]+ = ([0-9_]+);`).exec(source);
  if (!found) throw new Error(`${name} not found`);
  return Number(found[1]!.replaceAll("_", ""));
};

describe("order budget", () => {
  test("the engine constants the budget leans on match the engine source", () => {
    expect(ENGINE_ORDER_RATE_LIMIT_RESENDS).toBe(rustConst(ENGINE_MOD, "ORDER_RATE_LIMIT_RESENDS"));
    expect(ENGINE_SEND_WINDOW_MS).toBe(rustConst(RATE_LIMIT, "SEND_WINDOW_MS"));
    expect(ENGINE_WINDOW_MARGIN_MS).toBe(rustConst(RATE_LIMIT, "WINDOW_MARGIN_MS"));
  });

  test("the worker answers before the tab stops waiting, rate-limit resends included", () => {
    expect(RESEND_WAIT_MAX_MS).toBe((ENGINE_ORDER_RATE_LIMIT_RESENDS + 1) * (ENGINE_SEND_WINDOW_MS + ENGINE_WINDOW_MARGIN_MS));
    expect(ENGINE_ANSWER_LATEST_MS).toBe(SEND_DEADLINE_MS + RESEND_WAIT_MAX_MS + MARK_TIMEOUT_MS + ENGINE_HTTP_TIMEOUT_MS + ANSWER_SLACK_MS);
    expect(ENGINE_ANSWER_LATEST_MS).toBeLessThanOrEqual(ORDER_WAIT_MS);
  });

  test("the single intent call fits inside the send deadline", () => {
    expect(INTENT_TIMEOUT_MS).toBeLessThan(SEND_DEADLINE_MS);
  });

  test("calls off the order path never outlast the tab's wait", () => {
    expect(RESOLVE_TIMEOUT_MS).toBeLessThan(ORDER_WAIT_MS);
    expect(LEDGER_TIMEOUT_MS).toBeLessThan(ORDER_WAIT_MS);
    expect(REPORT_RETRY_FIRST_MS).toBeLessThan(REPORT_RETRY_MAX_MS);
  });

  test("engine ready waits only for the module and keys, the same budget the port uses", () => {
    expect(ENGINE_READY_WAIT_MS).toBe(PORT_READY_WAIT_MS);
  });
});
