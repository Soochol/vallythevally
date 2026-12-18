import { afterEach, expect, test, vi } from "vitest";
import { ruleFromDraft } from "../features/accumulate-page/PublicAccumulatePage";
import { fetchRules, fetchRuns, newRuleId, runText } from "./accumulate";
import { useServerClock } from "../api/serverClock";
import { useServerModeStore } from "../api/serverMode";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useServerClock.setState({ serverTimeOrigin: null });
  useServerModeStore.setState({ kind: "local" });
});

test("실행 결과를 사람이 읽을 문장으로 바꾼다", () => {
  expect(runText({ type: "accepted", orderNo: "0000777", duplicate: false })).toBe("주문 접수 0000777");
  expect(runText({ type: "skipped", reason: "order_switch_off" })).toBe("건너뜀 · 계좌를 쓸 수 없음");
  expect(runText({ type: "refused", error: { code: "rate_limited", manualActionRequired: false } })).toBe("거절 · rate_limited");
});

test("규칙 id는 계약의 형식을 지킨다", () => {
  expect(newRuleId(() => 0.5)).toMatch(/^rule-[0-9a-z]{8}$/);
});

test("입력에서 규칙을 만들고 계약 범위 밖은 사람이 읽을 문장으로 막는다", () => {
  const draft = { symbol: "005930", broker: "kiwoom" as "kiwoom" | "kis", account: "1234567890", basisKind: "amount" as const, basisValue: "100000", cycleKind: "weekly" as const, weekdays: 0b101, monthDay: "1", time: "09:30", orderKind: "limit_current" as const, cap: "80000", days: 30 };
  expect(ruleFromDraft(draft, "rule-00000001", 0)).toEqual({ id: "rule-00000001", target: { broker: "kiwoom", brokerAccount: "1234567890" }, symbol: "005930", basis: { kind: "amount", won: 100000 }, cycle: { kind: "weekly", weekdays: 5 }, atMinute: 570, orderKind: "limit_current", priceCapWon: 80000, expiresAtMs: 30 * 86_400_000 });
  expect(ruleFromDraft({ ...draft, cycleKind: "monthly", monthDay: "last", cap: "" }, "rule-00000001", 0)).toMatchObject({ cycle: { kind: "monthly", day: null }, priceCapWon: null });
  expect(ruleFromDraft({ ...draft, symbol: "5930" }, "rule-00000001", 0)).toBe("종목 코드는 영문·숫자 6자리입니다");
  expect(ruleFromDraft({ ...draft, symbol: "0000d0" }, "rule-00000001", 0)).toMatchObject({ symbol: "0000D0" });
  expect(ruleFromDraft({ ...draft, cap: "9007199254740993" }, "rule-00000001", 0)).toBe("상한가를 확인하세요");
  expect(ruleFromDraft({ ...draft, time: "15:30" }, "rule-00000001", 0)).toBe("실행 시각은 09:05~15:15입니다");
  expect(ruleFromDraft({ ...draft, weekdays: 0 }, "rule-00000001", 0)).toBe("요일을 하나 이상 고르세요");
  expect(ruleFromDraft({ ...draft, basisValue: "999" }, "rule-00000001", 0)).toBe("회당 금액은 1,000원~1억 원입니다");
  expect(ruleFromDraft({ ...draft, basisValue: "100000001" }, "rule-00000001", 0)).toBe("회당 금액은 1,000원~1억 원입니다");
  expect(ruleFromDraft({ ...draft, basisKind: "quantity", basisValue: "100001" }, "rule-00000001", 0)).toBe("회당 수량은 1~100,000주입니다");
  expect(ruleFromDraft({ ...draft, broker: "kis", account: "12345678-01" }, "rule-00000001", 0)).toMatchObject({ target: { broker: "kis", brokerAccount: "12345678-01" } });
  expect(ruleFromDraft({ ...draft, broker: "kis", account: "1234567890" }, "rule-00000001", 0)).toBe("한국투자 계좌는 8자리-2자리입니다");
});

test("모으기 주문 방식 이름은 로컬 화면과 같다", async () => {
  const { ORDER_KIND_LABEL } = await import("../features/accumulate-page/accumulateModel");
  expect(ORDER_KIND_LABEL.best_limit).toBe("최유리 지정가");
});

test("규칙 저장은 읽은 판 번호로 바로 쓰고, 서버가 기기 키를 묶으라고 할 때만 묶고 다시 쓴다", async () => {
  const { saveRule } = await import("./accumulate");
  const order: string[] = [];
  const sent: RequestInit[] = [];
  const replies: Response[] = [];
  const original = globalThis.fetch;
  useServerModeStore.setState({ kind: "public" });
  globalThis.fetch = (async (_url: string, init: RequestInit) => (order.push("put"), sent.push(init), replies.shift() ?? new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }))) as unknown as typeof fetch;
  try {
    const signer = { publicKey: async () => new Uint8Array(65), sign: async () => new Uint8Array(64) };
    const rule = ruleFromDraft({ symbol: "005930", broker: "kiwoom", account: "1234567890", basisKind: "amount", basisValue: "100000", cycleKind: "daily", weekdays: 1, monthDay: "1", time: "09:30", orderKind: "limit_current", cap: "", days: 30 }, "rule-00000002", 0);
    if (typeof rule === "string") throw new Error(rule);
    await saveRule(signer, rule, 5, 3, async () => void order.push("bind"));
    expect(order).toEqual(["put"]);
    expect(JSON.parse(String(sent[0]!.body))).toMatchObject({ readVersion: 3 });
    order.length = 0;
    replies.push(new Response(JSON.stringify({ code: "device_key_required", message: "기기 키를 먼저 묶어야 합니다" }), { status: 409, headers: { "Content-Type": "application/json" } }));
    await saveRule(signer, rule, 6, 3, async () => void order.push("bind"));
    expect(order).toEqual(["put", "bind", "put"]);
    order.length = 0;
    replies.push(new Response(JSON.stringify({ code: "version_conflict", latest: null }), { status: 409, headers: { "Content-Type": "application/json" } }));
    await expect(saveRule(signer, rule, 7, 3, async () => void order.push("bind"))).rejects.toMatchObject({ code: "conflict" });
    expect(order).toEqual(["put"]);
  } finally {
    globalThis.fetch = original;
    useServerModeStore.setState({ kind: "local" });
  }
});

test("fetchRules와 fetchRuns는 signal을 전달하고 fetchRuns는 Date 헤더와 네트워크 오류를 처리한다", async () => {
  const controller = new AbortController();
  const serverMs = Date.parse("2026-11-09T10:00:00Z");
  const rulesFetch = vi.fn(async () => Response.json([]));
  vi.stubGlobal("fetch", rulesFetch);
  await expect(fetchRules(controller.signal)).resolves.toEqual([]);
  expect((rulesFetch.mock.calls[0] as unknown[] | undefined)?.[1]).toMatchObject({ signal: controller.signal });

  const runsFetch = vi.fn(async () =>
    new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json", Date: new Date(serverMs).toUTCString() } }),
  );
  await expect(fetchRuns(runsFetch as unknown as typeof fetch, controller.signal)).resolves.toEqual([]);
  expect((runsFetch.mock.calls[0] as unknown[] | undefined)?.[1]).toMatchObject({ signal: controller.signal });
  expect(useServerClock.getState().serverTimeOrigin).not.toBeNull();

  await expect(fetchRuns(vi.fn(async () => { throw new TypeError("offline"); }) as unknown as typeof fetch, controller.signal)).rejects.toMatchObject({
    code: "network",
    message: "서버에 연결하지 못했습니다",
  });

  const abortError = new DOMException("Aborted", "AbortError");
  controller.abort(abortError);
  await expect(fetchRuns(vi.fn(async () => { throw abortError; }) as unknown as typeof fetch, controller.signal)).rejects.toBe(abortError);
});
