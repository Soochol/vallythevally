// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NO_JOURNAL_RULES } from "../../../persist/journalRules";
import { useUiStore } from "../../../stores/ui";
import { MAX_JOURNAL_RULES, readRuleSpec } from "./ruleModel";
import { resetDemoRules, useJournalRules } from "./useJournalRules";

afterEach(() => {
  cleanup();
  resetDemoRules();
  useUiStore.getState().setJournalRules(NO_JOURNAL_RULES);
});

const saved = () => useUiStore.getState().prefs.journalRules;

describe("규칙 저장", () => {
  it("추가, 끄기, 고치기, 지우고 되돌리기를 설정에 남긴다", () => {
    const { result } = renderHook(() => useJournalRules(false));
    act(() => {
      result.current.add({ kind: "stop", percent: 2 });
      result.current.add({ kind: "no_add_down" });
    });
    const id = saved()[0]!.id;
    act(() => result.current.setOn(id, false));
    expect(saved()[0]).toMatchObject({ kind: "stop", on: false, percent: 2 });
    act(() => result.current.change(id, { kind: "stop", percent: 3 }));
    expect(saved()[0]).toMatchObject({ on: true, percent: 3 });
    const removed = result.current.remove(id);
    expect(saved().map((rule) => rule.kind)).toEqual(["no_add_down"]);
    act(() => result.current.restore(removed!));
    expect(saved().map((rule) => rule.kind)).toEqual(["stop", "no_add_down"]);
  });

  it("같은 규칙은 다시 켜기만 하고 개수 한도를 넘기지 않는다", () => {
    const { result } = renderHook(() => useJournalRules(false));
    act(() => {
      for (let count = 1; count <= MAX_JOURNAL_RULES; count += 1) result.current.add({ kind: "daily_count", count });
    });
    act(() => {
      expect(result.current.add({ kind: "daily_count", count: 1 })).toBe(saved()[0]!.id);
      expect(result.current.add({ kind: "no_add_up" })).toBeNull();
    });
    expect(saved()).toHaveLength(MAX_JOURNAL_RULES);
    expect(result.current.full).toBe(true);
  });

  it("예시에서 만든 규칙은 설정에 저장하지 않는다", () => {
    const { result } = renderHook(() => useJournalRules(true));
    act(() => {
      result.current.add({ kind: "no_add_down" });
    });
    expect(result.current.rules).toHaveLength(1);
    expect(saved()).toEqual([]);
  });

  it("범위를 벗어난 값은 규칙으로 읽지 않는다", () => {
    expect(readRuleSpec({ kind: "stop", percent: 0 })).toBeNull();
    expect(readRuleSpec({ kind: "daily_count", count: 1.5 })).toBeNull();
    expect(readRuleSpec({ kind: "tag", tag: "" })).toBeNull();
    expect(readRuleSpec({ kind: "trailing_stop" })).toBeNull();
  });
});
