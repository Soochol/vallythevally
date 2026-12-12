import { describe, expect, it } from "vitest";
import type { AccountStatus } from "../../api/generated/AccountStatus";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { Connection } from "../../feed/marketSocket";
import { DEFAULT_ME_SECTION, formatMeHeaderStatus, parseMeSection } from "./meModel";

describe("공개 모드 헤더", () => {
  it.each([
    ["connected", "mint", "연결됨"],
    ["connecting", "amber", "연결 중"],
    ["failed", "red", "연결 안 됨"],
    ["noKey", "gray", "실시간 아님"],
  ] as const)("직결 상태 %s를 헤더에 보인다", (state, tone, text) => {
    const publicLink = { state, tone, detail: "" };
    expect(formatMeHeaderStatus({ connection: { socket: "connecting" }, link: null, publicLink, account: null, publicMode: true })).toEqual({ tone, text });
  });
});

const FORBIDDEN_WORDS = ["키움", "한투", "한국투자", "점검", "장애", "kiwoom", "kis"];

function makeLink(state: KiwoomLinkStatus["state"]): KiwoomLinkStatus {
  return {
    environment: "real",
    keySource: state === "noKey" ? "none" : "file",
    appKeyTail: null,
    credentialId: null,
    state,
    problem: state === "failed" ? "upstreamNotAnswering" : null,
    message: "키움 서버 점검 중 장애",
    retryAt: null,
    needsAcknowledgement: false,
    step: null,
    tokenExpiresAt: null,
    realtimeRegistered: null,
    symbolCount: null,
    registeredIp: null,
    atStart: null,
  };
}

const SIGNED_IN_SYNCED: AccountStatus = {
  state: "signed_in",
  provider: "google",
  accountId: "abc1234567",
  signedInAt: 1_700_000_000,
  sync: { state: "running", lastSuccessAt: 1_700_000_100, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};

const SIGNED_IN_PENDING: AccountStatus = {
  ...SIGNED_IN_SYNCED,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 2, refusedDocuments: 0, lastError: null },
};

const SIGNED_IN_ERROR: AccountStatus = {
  ...SIGNED_IN_SYNCED,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: "unreachable" },
};

describe("meModel", () => {
  it("구획 이름을 안전하게 해석하고 알 수 없는 값은 기본 구획으로 돌린다", () => {
    expect(parseMeSection("account")).toBe("account");
    expect(parseMeSection("journal")).toBe("journal");
    expect(parseMeSection("accumulate")).toBe("accumulate");
    expect(parseMeSection("backtest")).toBe("backtest");
    expect(parseMeSection("unknown")).toBe(DEFAULT_ME_SECTION);
    expect(parseMeSection(null)).toBe(DEFAULT_ME_SECTION);
  });

  it("연결됨과 동기화됨을 중립 문구로 합쳐 보인다", () => {
    const conn: Connection = {
      socket: "open",
      status: { realtime: "live", since: 0, backfilling: false },
    };
    expect(
      formatMeHeaderStatus({
        connection: conn,
        link: makeLink("connected"),
        account: SIGNED_IN_SYNCED,
        publicMode: false,
      }),
    ).toEqual({ tone: "mint", text: "연결됨 · 동기화됨" });
  });

  it("모든 연결·링크·계정·공개 모드 조합에서 증권사 이름과 점검·장애 표현을 쓰지 않는다", () => {
    const connections: readonly Connection[] = [
      { socket: "connecting" },
      { socket: "closed" },
      { socket: "open", status: { realtime: "live", since: 0, backfilling: false } },
      { socket: "open", status: { realtime: "reconnecting", since: 0, backfilling: false } },
      { socket: "open", status: { realtime: "notConnected", since: 0, backfilling: false } },
      { socket: "open", status: { realtime: "halted", since: 0, backfilling: false } },
    ];
    const links: readonly (KiwoomLinkStatus | null)[] = [
      null,
      makeLink("noKey"),
      makeLink("disconnected"),
      makeLink("connecting"),
      makeLink("connected"),
      makeLink("failed"),
    ];
    const accounts: readonly (AccountStatus | null)[] = [
      null,
      { state: "local_only" },
      { state: "signed_out" },
      SIGNED_IN_SYNCED,
      SIGNED_IN_PENDING,
      SIGNED_IN_ERROR,
    ];

    for (const publicMode of [false, true]) {
      for (const connection of connections) {
        for (const link of links) {
          for (const account of accounts) {
            const result = formatMeHeaderStatus({ connection, link, account, publicMode });
            expect(result.text.length).toBeGreaterThan(0);
            const lower = result.text.toLowerCase();
            for (const forbidden of FORBIDDEN_WORDS) {
              expect(lower).not.toContain(forbidden);
            }
          }
        }
      }
    }
  });
});
