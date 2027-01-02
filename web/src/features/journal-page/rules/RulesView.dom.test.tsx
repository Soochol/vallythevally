// @vitest-environment happy-dom
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fetchBarsPage, fetchJumpPage } from "../../../api/bars";
import { NO_JOURNAL_RULES } from "../../../persist/journalRules";
import { useUiStore } from "../../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../../test/domSetup";
import { useJournalStore } from "../journalStore";
import type { JournalTrade } from "../journalTypes";
import type { RuleSpec } from "./ruleModel";
import * as engine from "./ruleEngine";
import { RulesView } from "./RulesView";
import { resetDemoRules, useJournalRules } from "./useJournalRules";

vi.mock("../../../api/bars", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchBarsPage: vi.fn(),
  fetchJumpPage: vi.fn(),
}));
vi.mock("./ruleEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof engine>();
  return { ...actual, simulateRules: vi.fn(actual.simulateRules) };
});

const EMPTY_PAGE = { bars: [], nextBefore: null } as never;

beforeEach(() => {
  installDomShims();
  vi.mocked(fetchBarsPage).mockResolvedValue(EMPTY_PAGE);
  vi.mocked(fetchJumpPage).mockResolvedValue(EMPTY_PAGE);
});
resetDomAfterEach();
afterEach(() => {
  resetDemoRules();
  useUiStore.getState().setJournalRules(NO_JOURNAL_RULES);
  useJournalStore.setState({ demoMode: false, selection: null });
});

const trade = (id: string, code: string, name: string, net: number, entryMin: number, extra: Partial<JournalTrade> = {}) =>
  ({
    id, code, name, venue: "krx", entryDay: "2026-07-20", exitDay: "2026-07-20", entryMin, exitMin: entryMin + 10, qty: 1,
    entryOrd: entryMin, exitOrd: entryMin + 10, gross: net, net, cost: 0, styleIdx: 0, buys: [], sells: [], defaultTags: [], defaultMemo: "", ...extra,
  }) as unknown as JournalTrade;

const pair = [trade("a", "005930", "삼성전자", 30_000, 540), trade("b", "000660", "SK하이닉스", -50_000, 840)];

function addRules(demo: boolean, specs: readonly RuleSpec[]) {
  const { result } = renderHook(() => useJournalRules(demo));
  act(() => specs.forEach((spec) => result.current.add(spec)));
}

function renderView(trades: readonly JournalTrade[], demo = true) {
  useJournalStore.setState({ demoMode: demo });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <RulesView
          allTrades={trades}
          held={[]}
          trades={trades}
          notes={{}}
          patterns={new Map()}
          range={["2026-05-01", "2026-07-31"]}
          first="2025-01-01"
          cutFrom={null}
          today="2026-07-31"
          gap={null}
          gapText=""
          fillRequest={null}
          isSyncingHistory={false}
          pendingDays={0}
          historyError={null}
          onRetryHistory={() => undefined}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const resultText = () => screen.getByTestId("journal-rule-result").textContent;

describe("규칙을 지켰다면", () => {
  it("규칙이 없으면 목록 없이 넣기만 권한다", () => {
    renderView(pair);
    expect(resultText()).toBe("규칙을 정해 보세요");
    expect(screen.queryByTestId("journal-rule")).toBeNull();
  });

  it("규칙의 효과와 달라진 매매를 보이고, 지운 규칙은 되돌린다", () => {
    addRules(true, [{ kind: "symbols", codes: ["000660"] }]);
    renderView(pair);
    expect(resultText()).toBe("+50,000원");
    expect(screen.getByTestId("journal-rules").textContent).toContain("실제 −20,000원 → 규칙대로 +30,000원");
    expect(screen.getByTestId("journal-rule-effect").textContent).toBe("+5만");
    expect(screen.getByTestId("journal-rule-changed").textContent).toContain("SK하이닉스7.20 14:00사지 않음−50,0000+50,000");
    fireEvent.click(within(screen.getByTestId("journal-rule")).getByRole("button", { name: /규칙 지우기$/ }));
    expect(screen.queryByTestId("journal-rule")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
    expect(screen.getByTestId("journal-rule")).toBeTruthy();
  });

  it("규칙 옆 금액은 그 규칙을 뺄 때 합계가 달라지는 만큼이다", () => {
    addRules(true, [{ kind: "symbols", codes: ["000660"] }, { kind: "daily_count", count: 1 }]);
    renderView(pair);
    expect(resultText()).toBe("+50,000원");
    expect(screen.getAllByTestId("journal-rule-effect").map((effect) => effect.textContent)).toEqual(["없음", "없음"]);
    fireEvent.click(within(screen.getAllByTestId("journal-rule")[0]!).getByRole("button", { name: /규칙 지우기$/ }));
    expect(resultText()).toBe("+50,000원");
    expect(screen.getByTestId("journal-rule-effect").textContent).toBe("+5만");
    expect(screen.getByTestId("journal-rule-effect").title).toBe("이 규칙을 빼면 합계가 5만원 줄어듭니다");
  });

  it("종목을 고르기 전의 규칙은 아무 매매도 바꾸지 않고, 고르면 바로 계산한다", () => {
    renderView(pair);
    fireEvent.click(screen.getByTestId("journal-rule-add"));
    fireEvent.click(screen.getByRole("menuitem", { name: /이 종목은 사지 않기/ }));
    expect(resultText()).toBe("그대로");
    fireEvent.click(screen.getByRole("button", { name: "종목 고르기" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "SK하이닉스" }));
    expect(resultText()).toBe("+50,000원");
    fireEvent.click(screen.getByRole("button", { name: "SK하이닉스 빼기" }));
    expect(resultText()).toBe("그대로");
  });

  it("이미 넣은 종류는 메뉴에서 고르지 못한다", () => {
    addRules(true, [{ kind: "stop", percent: 1 }]);
    renderView(pair);
    fireEvent.click(screen.getByTestId("journal-rule-add"));
    const added = screen.getByRole("menuitem", { name: /^손절/ });
    expect(added.textContent).toContain("추가함");
    expect(added.getAttribute("aria-disabled") === "true" || added.hasAttribute("disabled")).toBe(true);
  });

  it("달라진 매매를 누르면 그 매매의 주로 매매복기를 연다", () => {
    addRules(true, [{ kind: "symbols", codes: ["000660"] }]);
    renderView(pair);
    fireEvent.click(screen.getByRole("button", { name: "SK하이닉스 매매 열기" }));
    expect(useJournalStore.getState()).toMatchObject({ selection: { kind: "trade", id: "b" }, period: { type: "week", anchor: "2026-07-20" } });
  });

  it("숫자를 고치면 고친 규칙이 드는 값만 다시 계산한다", () => {
    addRules(true, [{ kind: "daily_count", count: 2 }, { kind: "daily_loss", manwon: 10 }, { kind: "add", when: "down" }]);
    renderView(pair);
    const simulate = vi.mocked(engine.simulateRules);
    simulate.mockClear();
    fireEvent.change(screen.getByRole("spinbutton", { name: "횟수" }), { target: { value: "1" } });
    expect(simulate.mock.calls.length).toBeGreaterThan(0);
    expect(simulate.mock.calls.length).toBeLessThanOrEqual(3);
  });
});

describe("나에게 맞는 규칙은", () => {
  const trades = Array.from({ length: 20 }, (_, index) => {
    const day = `2026-07-${String(1 + index).padStart(2, "0")}`;
    const on = (order: number) => ({ entryDay: day, exitDay: day, entryOrd: index * 10 + order, exitOrd: index * 10 + order });
    return [
      ...(index % 2 === 0 ? [trade(`early${index}`, "000660", "SK하이닉스", -30_000, 545, on(0))] : []),
      trade(`noon${index}`, "005930", "삼성전자", 50_000, 700, on(1)),
    ];
  }).flat();
  const findingNamed = async (name: string) => (await screen.findByText(name, { selector: "b" }, { timeout: 5_000 })).closest("li")!;

  it("찾은 규칙과 까닭을 보이고, 넣은 규칙은 다시 눌러 뺀다", async () => {
    renderView(trades);
    const row = await findingNamed("09:30 전에는 사지 않기");
    expect(row.textContent).toContain("10건이 달라짐 · 앞 절반 +15만, 뒤 절반 +15만");
    if (within(row).queryByTestId("journal-rule-evidence") === null) fireEvent.click(within(row).getByRole("button", { expanded: false }));
    expect(within(row).getByTestId("journal-rule-evidence").textContent).toContain("09:30 전에 산 10건 중 10건을 잃었습니다−300,000원");
    fireEvent.click(within(row).getByRole("button", { name: "09:30 전에는 사지 않기 규칙에 넣기" }));
    expect(resultText()).toBe("+300,000원");
    fireEvent.click(within(row).getByRole("button", { name: "09:30 전에는 사지 않기 규칙에서 빼기" }));
    expect(resultText()).toBe("규칙을 정해 보세요");
  });

  it("함께 지킬 규칙을 한 번에 넣고, 메뉴에도 찾은 값을 보인다", async () => {
    renderView(trades);
    fireEvent.click(await screen.findByTestId("journal-rule-place-all", {}, { timeout: 5_000 }));
    expect(resultText()).toBe("+300,000원");
    expect(screen.getByTestId("journal-rule-place-all").textContent).toBe("모두 넣음");
    fireEvent.click(screen.getByTestId("journal-rule-add"));
    expect(screen.getByRole("menuitem", { name: /^사는 시간/ }).textContent).toContain("09:30 전+30만");
  });
});

describe("분봉이 없는 매매 안내", () => {
  const traded = (id: string, code: string, day: string, tags: readonly string[] = []) =>
    trade(id, code, code, -1000, 600, { entryDay: day, exitDay: day, entryOrd: Date.parse(day), exitOrd: Date.parse(day), defaultTags: tags });

  it("상한을 넘었어도 다른 규칙이 뺀 매매는 실제 손익으로 둔 수에 넣지 않는다", async () => {
    addRules(false, [{ kind: "tags", tags: ["x"] }, { kind: "stop", percent: 1 }]);
    renderView(Array.from({ length: 130 }, (_, index) => traded(`t${index}`, "005930", new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10), index < 10 ? ["x"] : [])), false);
    await waitFor(() => expect(screen.getByTestId("journal-rule-missing").textContent).toContain("120건"), { timeout: 10_000 });
    expect(screen.queryByTestId("journal-rule-capped")).toBeNull();
  }, 20_000);

  it("봉 받기에 실패하면 계산 중에 머물지 않고 받은 매매로 계산하고 다시 받게 한다", async () => {
    vi.mocked(fetchJumpPage).mockImplementation(async (query) => {
      if (query.symbol === "000660") throw new Error("down");
      return EMPTY_PAGE;
    });
    addRules(false, [{ kind: "stop", percent: 1 }]);
    renderView([traded("a", "005930", "2026-07-20"), traded("b", "000660", "2026-07-20")], false);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("분봉을 받지 못한 1건은 실제 손익 그대로 넣었습니다"), { timeout: 10_000 });
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
    expect(resultText()).toBe("그대로");
  }, 20_000);
});
