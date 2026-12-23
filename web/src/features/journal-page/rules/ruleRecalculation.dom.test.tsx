// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../../test/domSetup";
import type { JournalTrade } from "../journalTypes";
import * as engine from "./ruleEngine";
import { JournalRulesSection } from "./JournalRulesSection";
import { resetDemoRules } from "./useJournalRules";

vi.mock("./ruleEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof engine>();
  return { ...actual, simulateRules: vi.fn(actual.simulateRules) };
});

const TRADE_COUNT = 5_000;

const trades = Array.from({ length: TRADE_COUNT }, (_, index) => {
  const day = `2026-${String(1 + Math.floor(index / 500)).padStart(2, "0")}-${String(1 + (index % 20)).padStart(2, "0")}`;
  const minutes = 540 + (index % 300);
  const net = (index % 7) - 3;
  return {
    id: `t${index}`,
    code: `${index % 40}`.padStart(6, "0"),
    name: `종목 ${index % 40}`,
    venue: "krx",
    entryDay: day,
    exitDay: day,
    entryMin: minutes,
    exitMin: minutes + 5,
    entryOrd: index,
    exitOrd: index,
    entrySlot: 0,
    styleIdx: index % 3,
    defaultTags: [],
    defaultMemo: "",
    qty: 2,
    cost: 10,
    net: net * 1_000,
    gross: net * 1_000 + 10,
    buys: [{ day, minutes, price: 1_000, qty: 2 }],
    sells: [{ day, minutes: minutes + 5, price: 1_000 + net * 500, qty: 2 }],
  } as unknown as JournalTrade;
});

beforeEach(() => {
  installDomShims();
  resetDemoRules();
});
resetDomAfterEach();

const simulate = vi.mocked(engine.simulateRules);

describe("매매가 5천 건일 때 규칙 계산", () => {
  it("숫자를 고치면 고친 규칙과 합친 값만 다시 계산하고, 메뉴의 미리보기는 다시 계산하지 않는다", () => {
    render(<JournalRulesSection trades={trades} periodTradeCount={TRADE_COUNT} notes={{}} patterns={new Map()} afterCost demo today="2026-12-23" onClearFilters={vi.fn()} />);
    const add = (name: string) => {
      fireEvent.click(screen.getByTestId("journal-rule-add"));
      fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(name) }));
    };
    add("하루에 2번까지만 사기");
    add("하루에 10만원");
    add("내릴 때 더 사지 않기");
    fireEvent.click(screen.getByTestId("journal-rule-add"));
    expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(5);

    simulate.mockClear();
    fireEvent.change(screen.getByRole("spinbutton", { name: "횟수" }), { target: { value: "3" } });
    expect(simulate.mock.calls.length).toBeGreaterThan(0);
    expect(simulate.mock.calls.length).toBeLessThanOrEqual(2);
    cleanup();
  });
});
