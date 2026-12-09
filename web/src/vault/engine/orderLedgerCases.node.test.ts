import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { OrderAuditOrigin } from "../../api/generated/contract/OrderAuditOrigin";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { IntentVerdict, ResultVerdict } from "./orderAudit";
import { FakeLedgerServer } from "./orderAuditFake";

type Step =
  | { readonly do: "intent"; readonly at: number; readonly key: string; readonly command: string; readonly origin: OrderAuditOrigin; readonly expect: string }
  | { readonly do: "result"; readonly at: number; readonly key: string; readonly result: OrderAuditResult; readonly expect: string }
  | { readonly do: "send_started"; readonly at: number; readonly key: string; readonly expect: string }
  | { readonly do: "read"; readonly at: number; readonly asked: readonly string[]; readonly expect: unknown };

interface Table {
  readonly commands: Readonly<Record<string, OrderCommand>>;
  readonly cases: readonly { readonly name: string; readonly steps: readonly Step[] }[];
}

const table = JSON.parse(readFileSync(new URL("../../../../crates/api/tests/fixtures/order_ledger_cases.json", import.meta.url), "utf8")) as Table;

const intentWord = (verdict: IntentVerdict): string => {
  switch (verdict.kind) {
    case "recorded":
    case "duplicate":
      return verdict.kind;
    case "refused":
      return verdict.code === "idempotency_conflict" ? "conflict" : verdict.code;
    case "unreachable":
      return "unreachable";
  }
};

const resultWord = (verdict: ResultVerdict): string => (verdict.kind === "gone" ? "not_found" : verdict.kind);

async function replay(steps: readonly Step[]): Promise<unknown[]> {
  const server = new FakeLedgerServer();
  const answers: unknown[] = [];
  for (const step of steps) {
    server.nowMs = step.at;
    switch (step.do) {
      case "intent": {
        const command = table.commands[step.command]!;
        answers.push(intentWord(await server.intent({ order: { deviceKey: "D".repeat(43), command, idempotencyKey: step.key, signedAtMs: step.at, signature: "S".repeat(86) }, origin: step.origin })));
        break;
      }
      case "result":
        answers.push(resultWord(await server.result({ idempotencyKey: step.key, result: step.result })));
        break;
      case "send_started":
        answers.push(await server.sendStarted(step.key));
        break;
      case "read": {
        const view = await server.ledger(step.asked);
        answers.push(view === null ? null : { version: view.version, open: view.open.map((row) => row.idempotencyKey), sendStarted: view.open.filter((row) => row.sendStarted).map((row) => row.idempotencyKey), unknownReported: view.open.filter((row) => row.unknownReported).map((row) => row.idempotencyKey), results: Object.fromEntries(view.results.map((row) => [row.idempotencyKey, row.result])), claimed: view.claimed });
        break;
      }
    }
  }
  return answers;
}

describe("가짜 서버 장부와 MemoryStore가 같은 사례 표를 따른다", () => {
  test("사례 표가 비어 있지 않다", () => {
    expect(table.cases.length).toBeGreaterThanOrEqual(17);
  });

  test.each(table.cases.map((ledgerCase) => [ledgerCase.name, ledgerCase.steps] as const))("%s", async (_name, steps) => {
    expect(await replay(steps)).toEqual(steps.map((step) => step.expect));
  });
});
