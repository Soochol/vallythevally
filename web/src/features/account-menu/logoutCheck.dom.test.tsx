// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiRequestError } from "../../api/http";
import type { StoredRule } from "../../session/accumulate";
import { type LogoutPreflight, useLogoutPreflight } from "./logoutCheck";

const limited = () =>
  new ApiRequestError("rate_limited", "한도 초과", {
    reason: "rate_limited",
    retryAt: Math.ceil(Date.now() / 1000) + 1,
  });

const activeRule: StoredRule = {
  version: 1,
  signed: {
    rule: {
      id: "r1",
      target: { broker: "kiwoom", brokerAccount: "5000000100" },
      symbol: "005930",
      basis: { kind: "amount", won: 100_000 },
      cycle: { kind: "daily" },
      atMinute: 570,
      orderKind: "market",
      priceCapWon: null,
      expiresAtMs: Date.now() + 86_400_000,
    },
    deviceKey: "D".repeat(43),
    signedAtMs: 1_000,
    signature: "S".repeat(64),
  },
};

function Harness({ fetchRules, onState }: { readonly fetchRules: () => Promise<readonly StoredRule[]>; readonly onState: (s: LogoutPreflight) => void }) {
  onState(useLogoutPreflight({ isDesktopApp: () => true, fetchRules, orders: () => null, now: () => 2_000 }));
  return null;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useLogoutPreflight 429 retry", () => {
  test("retries fetchRules after 429, stops after 3 consecutive 429s, and aborts on unmount", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const latest: { current: LogoutPreflight | null } = { current: null };
    let calls = 0;
    const first = render(
      <Harness
        fetchRules={async () => {
          calls += 1;
          if (calls === 1) throw limited();
          return [activeRule];
        }}
        onState={(s) => { latest.current = s; }}
      />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(calls).toBe(2);
    expect(latest.current?.accumulate).toEqual({ kind: "active_live" });
    first.unmount();

    let failCalls = 0;
    const failed = render(
      <Harness
        fetchRules={async () => {
          failCalls += 1;
          throw limited();
        }}
        onState={(s) => { latest.current = s; }}
      />,
    );
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_500);
      });
    }
    expect(failCalls).toBe(3);
    expect(latest.current?.accumulate).toEqual({ kind: "none" });
    failed.unmount();

    let abortCalls = 0;
    const second = render(
      <Harness
        fetchRules={async () => {
          abortCalls += 1;
          throw limited();
        }}
        onState={(s) => { latest.current = s; }}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    second.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(abortCalls).toBe(1);
  });
});
