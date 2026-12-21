import { describe, expect, test } from "vitest";
import type { Connection } from "../../api/connection";
import type { QuoteLink } from "../account-menu/accountMenuView";
import { formatPhoneBrokerStatus, formatPhoneQuoteStatus } from "./meModel";

const OPEN_LIVE: Connection = {
  socket: "open",
  status: { realtime: "live", since: 1_794_186_000, backfilling: false },
};

describe("meModel", () => {
  test.each([
    ["connected", "mint", "연결됨"],
    ["connecting", "amber", "연결 중"],
    ["failed", "red", "연결 안 됨"],
    ["noKey", "gray", "연결 안 됨"],
    ["disconnected", "gray", "연결 안 됨"],
  ] as const)("public mode %s maps to neutral status %s", (state, tone, text) => {
    const publicLink: QuoteLink = { state, tone, detail: "ignored" };
    expect(
      formatPhoneQuoteStatus({
        connection: { socket: "connecting" },
        link: null,
        publicLink,
        publicMode: true,
      }),
    ).toEqual({ tone, text });
  });

  test("local mode maps connection and link states without broker names", () => {
    expect(
      formatPhoneQuoteStatus({
        connection: { socket: "closed" },
        link: null,
        publicMode: false,
      }),
    ).toEqual({ tone: "red", text: "연결 안 됨" });

    expect(
      formatPhoneQuoteStatus({
        connection: { socket: "connecting" },
        link: null,
        publicMode: false,
      }),
    ).toEqual({ tone: "amber", text: "연결 중" });

    expect(
      formatPhoneQuoteStatus({
        connection: OPEN_LIVE,
        link: { state: "connected" },
        publicMode: false,
      }),
    ).toEqual({ tone: "mint", text: "연결됨" });
  });

  test("broker status shows tail when connected and 연결 안 됨 otherwise", () => {
    expect(formatPhoneBrokerStatus({ reachable: false, accountState: "on", tail: "42" })).toBe("연결 안 됨");
    expect(formatPhoneBrokerStatus({ reachable: true, accountState: "off", tail: "42" })).toBe("연결 안 됨");
    expect(formatPhoneBrokerStatus({ reachable: true, accountState: "on", tail: null })).toBe("연결됨");
    expect(formatPhoneBrokerStatus({ reachable: true, accountState: "on", tail: "42" })).toBe("끝 42");
  });
});
