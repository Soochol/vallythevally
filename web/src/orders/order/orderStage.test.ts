import { describe, expect, test } from "vitest";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentOpen } from "../../api/generated/contract/OrderIntentOpen";
import { advanceView, closedViewOf, openLinesOf, openStageOf, shownYet, STAGE_SHOW_AFTER_MS, type EngineView } from "./orderStage";

const PLACE: OrderCommand = { type: "place", target: { broker: "kiwoom", brokerAccount: "5000000100" }, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 70000 }, quantity: 3 };
const CANCEL: OrderCommand = { type: "cancel", target: { broker: "kiwoom", brokerAccount: "5000000100" }, symbol: "005930", originalOrderNo: "0000123" };
const row = (key: string, origin: OrderIntentOpen["origin"] = "web", command: OrderCommand = PLACE): OrderIntentOpen => ({ origin, idempotencyKey: key, command, atMs: 10, sendStarted: true, unknownReported: false });

describe("open line stage", () => {
  test("follows the table of server row and engine view", () => {
    expect(openStageOf(row("a"), "probing", true)).toBe("checking");
    expect(openStageOf(row("a"), "decided", true)).toBe("checking");
    expect(openStageOf(row("a"), "manual", true)).toBe("manual");
    expect(openStageOf(row("a"), "accepted", false)).toBe("recording");
    expect(openStageOf(row("a", "app"), undefined, true)).toBe("outside");
    expect(openStageOf(row("a", "gateway"), undefined, false)).toBe("outside");
    expect(openStageOf(row("a"), undefined, false)).toBe("manual");
    expect(openStageOf(row("a"), undefined, true)).toBe("checking");
  });

  test("probing and manual follow the engine both ways, decided and accepted only move forward, and no view opens or closes a line (F111)", () => {
    const steps: EngineView[] = ["manual", "probing", "decided", "manual", "accepted", "decided", "probing"];
    let view: EngineView | undefined;
    const seen: EngineView[] = [];
    for (const next of steps) seen.push((view = advanceView(view, next)));
    expect(seen).toEqual(["manual", "probing", "decided", "decided", "accepted", "accepted", "accepted"]);
    expect(openLinesOf({ version: 3, open: [], claimed: [] }, new Map([["a", "manual"]]), true, new Map(), 10_000)).toEqual([]);
  });

  test("a row open less than the threshold draws no line, so a normal order never blinks", () => {
    expect(shownYet(1_000, 1_000 + STAGE_SHOW_AFTER_MS - 1)).toBe(false);
    expect(shownYet(1_000, 1_000 + STAGE_SHOW_AFTER_MS)).toBe(true);
    const firstSeen = new Map([["new", 9_000], ["old", 1_000]]);
    const lines = openLinesOf({ version: 3, open: [row("new"), row("old")], claimed: [] }, new Map(), true, firstSeen, 10_000);
    expect(lines.map((line) => line.key)).toEqual(["old"]);
  });

  test("lines are exactly the open places of the snapshot, whatever the engine said before (invariant d, F51, F61)", () => {
    const views = new Map<string, EngineView>([["closed-before-lock", "manual"], ["open", "probing"]]);
    const open = [row("open"), row("cancel", "web", CANCEL), row("other", "app")];
    const firstSeen = new Map(open.map((line) => [line.idempotencyKey, 0]));
    const lines = openLinesOf({ version: 9, open, claimed: [] }, views, false, firstSeen, 100_000);
    expect(lines.map((line) => [line.key, line.stage])).toEqual([
      ["open", "checking"],
      ["other", "outside"],
    ]);
  });
});

describe("closed line view", () => {
  test("an acknowledged order from another device is not drawn as not placed (Q2)", () => {
    expect(closedViewOf({ result: "resolved", by: "user" }, "app")).toEqual({ kind: "acknowledged" });
    expect(closedViewOf({ result: "resolved", by: "user" }, "gateway")).toEqual({ kind: "acknowledged" });
    expect(closedViewOf({ result: "resolved", by: "user" }, "web")).toEqual({ kind: "not_placed" });
    expect(closedViewOf({ result: "resolved", by: "probe" }, "app")).toEqual({ kind: "not_placed" });
  });

  test("numbered results show the number whoever found it", () => {
    expect(closedViewOf({ result: "accepted", orderNo: "0000222" }, "web")).toEqual({ kind: "placed", orderNo: "0000222" });
    expect(closedViewOf({ result: "resolved", orderNo: "0000222", by: "user" }, "app")).toEqual({ kind: "placed", orderNo: "0000222" });
    expect(closedViewOf({ result: "duplicate" }, null)).toEqual({ kind: "placed", orderNo: null });
    expect(closedViewOf({ result: "refused", code: "not_connected" }, "web")).toEqual({ kind: "not_placed" });
    expect(closedViewOf({ result: "unknown" }, "web")).toBeNull();
  });
});
