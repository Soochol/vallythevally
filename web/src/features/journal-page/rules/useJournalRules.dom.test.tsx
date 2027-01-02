// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NO_JOURNAL_RULES } from "../../../persist/journalRules";
import { useUiStore } from "../../../stores/ui";
import { MAX_JOURNAL_RULES, readRuleSpec, ruleSince } from "./ruleModel";
import { resetDemoRules, useJournalRules } from "./useJournalRules";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetDemoRules();
  useUiStore.getState().setJournalRules(NO_JOURNAL_RULES);
});

const saved = () => useUiStore.getState().prefs.journalRules;

describe("규칙 저장", () => {
  it("추가, 고치기, 지우고 되돌리기를 설정에 남긴다", () => {
    const { result } = renderHook(() => useJournalRules(false));
    act(() => {
      result.current.add({ kind: "stop", percent: 2 });
      result.current.add({ kind: "add", when: "down" });
    });
    const id = saved()[0]!.id;
    act(() => result.current.change(id, { kind: "stop", percent: 3 }));
    expect(saved()[0]).toMatchObject({ on: true, percent: 3 });
    const removed = result.current.remove(id);
    expect(saved().map((rule) => rule.kind)).toEqual(["add"]);
    act(() => result.current.restore(removed!));
    expect(saved().map((rule) => rule.kind)).toEqual(["stop", "add"]);
  });

  it("같은 규칙은 다시 넣지 않고 개수 한도를 넘기지 않는다", () => {
    const { result } = renderHook(() => useJournalRules(false));
    act(() => {
      for (let count = 1; count <= MAX_JOURNAL_RULES; count += 1) result.current.add({ kind: "daily_count", count });
    });
    act(() => {
      expect(result.current.add({ kind: "daily_count", count: 1 })).toBe(saved()[0]!.id);
      expect(result.current.add({ kind: "add", when: "up" })).toBeNull();
    });
    expect(saved()).toHaveLength(MAX_JOURNAL_RULES);
    expect(result.current.full).toBe(true);
  });

  it("예시에서 만든 규칙은 설정에 저장하지 않는다", () => {
    const { result } = renderHook(() => useJournalRules(true));
    act(() => {
      result.current.add({ kind: "add", when: "down" });
    });
    expect(result.current.rules).toHaveLength(1);
    expect(saved()).toEqual([]);
  });

  it("찾은 값은 같은 종류의 규칙 자리에 넣는다", () => {
    const { result } = renderHook(() => useJournalRules(false));
    act(() => {
      result.current.add({ kind: "stop", percent: 2 });
      result.current.place({ kind: "stop", percent: 1 });
      result.current.place({ kind: "cool", minutes: 20 });
    });
    expect(result.current.rules).toMatchObject([{ kind: "stop", percent: 1 }, { kind: "cool", minutes: 20 }]);
  });

  it("태그와 종목은 있던 것에 더하고, 뺄 때는 더한 것만 뺀다", () => {
    const { result } = renderHook(() => useJournalRules(false));
    act(() => {
      result.current.add({ kind: "tags", tags: ["추격매수", "돌파매매"] });
      result.current.place({ kind: "tags", tags: ["종가베팅"] });
      result.current.place({ kind: "tags", tags: ["종가베팅"] });
    });
    expect(result.current.rules).toMatchObject([{ kind: "tags", tags: ["추격매수", "돌파매매", "종가베팅"] }]);
    act(() => { result.current.withdraw({ kind: "tags", tags: ["종가베팅"] }); });
    expect(result.current.rules).toMatchObject([{ kind: "tags", tags: ["추격매수", "돌파매매"] }]);
  });

  it("시간 규칙은 있던 것을 바꾸지 않고 하나 더 넣는다", () => {
    const { result } = renderHook(() => useJournalRules(false));
    act(() => {
      result.current.add({ kind: "hours", from: 840, to: 1200, mode: "never" });
      result.current.place({ kind: "hours", from: 480, to: 570, mode: "never" });
      result.current.place({ kind: "hours", from: 480, to: 570, mode: "never" });
    });
    expect(result.current.rules).toHaveLength(2);
  });

  it("꺼 둔 채 저장된 규칙은 지키는 규칙으로 읽지 않고 저장소에 남긴다", () => {
    useUiStore.getState().setJournalRules([{ id: "off", kind: "stop", percent: 1, on: false }, { id: "on", kind: "stop", percent: 3, on: true }]);
    const { result } = renderHook(() => useJournalRules(false));
    expect(result.current.rules).toEqual([{ id: "on", kind: "stop", percent: 3, since: null }]);
    act(() => { result.current.add({ kind: "add", when: "down" }); });
    expect(saved().map(({ id }) => id).slice(0, 2)).toEqual(["off", "on"]);
  });

  it("만든 때를 남기고, 값을 고치면 그때부터 다시 센다", () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-02T09:00:00+09:00") });
    const { result } = renderHook(() => useJournalRules(false));
    act(() => { result.current.add({ kind: "stop", percent: 2 }); });
    const made = Date.now();
    const { id } = saved()[0]!;
    vi.advanceTimersByTime(60_000);
    act(() => result.current.change(id, { kind: "stop", percent: 2 }));
    expect(result.current.rules[0]!.since).toBe(made);
    act(() => result.current.change(id, { kind: "stop", percent: 3 }));
    expect(result.current.rules[0]!.since).toBe(made + 60_000);
  });

  it("만든 때를 적지 않던 규칙은 id에서 읽는다", () => {
    const made = Date.parse("2026-12-24T10:00:00+09:00");
    expect(ruleSince({ id: `r${made.toString(36)}ab12`, kind: "stop", on: true })).toBe(made);
    expect(ruleSince({ id: "rule", kind: "stop", on: true })).toBeNull();
  });

  it("전에 저장한 규칙은 같은 뜻의 새 규칙으로 읽는다", () => {
    expect(readRuleSpec({ kind: "time", minute: 840, side: "after" })).toEqual({ kind: "hours", from: 840, to: 1200, mode: "never" });
    expect(readRuleSpec({ kind: "time", minute: 570, side: "before" })).toEqual({ kind: "hours", from: 480, to: 570, mode: "never" });
    expect(readRuleSpec({ kind: "slot", slot: 1 })).toEqual({ kind: "hours", from: 540, to: 570, mode: "never" });
    expect(readRuleSpec({ kind: "tag", tag: "추격매수" })).toEqual({ kind: "tags", tags: ["추격매수"] });
    expect(readRuleSpec({ kind: "symbol", code: "005930" })).toEqual({ kind: "symbols", codes: ["005930"] });
    expect(readRuleSpec({ kind: "no_add_down" })).toEqual({ kind: "add", when: "down" });
  });

  it("범위를 벗어난 값은 규칙으로 읽지 않는다", () => {
    expect(readRuleSpec({ kind: "stop", percent: 0 })).toBeNull();
    expect(readRuleSpec({ kind: "daily_count", count: 1.5 })).toBeNull();
    expect(readRuleSpec({ kind: "tag", tag: "" })).toBeNull();
    expect(readRuleSpec({ kind: "trailing_stop" })).toBeNull();
  });
});
