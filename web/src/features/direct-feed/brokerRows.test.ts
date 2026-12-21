import { describe, expect, test } from "vitest";
import type { PresenceKey } from "../../stores/keyPresence";
import type { EnginePoolView } from "../../vault/engine/types";
import { brokerRows, problemOfKey } from "./brokerRows";

const key = (id: string, broker: PresenceKey["broker"], overrides: Partial<PresenceKey> = {}): PresenceKey => ({
  id,
  broker,
  alias: id,
  view: { type: "ready" },
  owner: "owned",
  ownerDetail: null,
  account: null,
  disabled: false,
  ...overrides,
});

const IP_NEEDED: EnginePoolView = { type: "ip_registration_needed", sinceMs: 5 };

describe("brokerRows", () => {
  test("키움 풀이 ip_registration_needed여도 IP 등록 필요는 키움 계좌에만 붙고 한국투자·토스는 자기 상태를 유지한다", () => {
    const keys: readonly PresenceKey[] = [
      key("kiwoom-1", "kiwoom"),
      key("kis-ready", "kis"),
      key("kis-bad", "kis", { view: { type: "blocked", reason: "token_rejected", sinceMs: 7 } }),
      key("toss-ready", "toss"),
      key("toss-lost", "toss", { view: { type: "blocked", reason: "token_lost", sinceMs: 9 } }),
      key("toss-issuing", "toss", { view: { type: "issuing" } }),
    ];

    const rows = brokerRows(keys, [], {}, IP_NEEDED);
    const byId = Object.fromEntries(rows.map((row) => [row.rowId, row]));

    expect(byId["kiwoom-1"]?.problem).toEqual({ text: "IP 등록 필요", fix: "ip" });
    expect(byId["kiwoom-1"]?.link).toBe("relay");

    expect(byId["kis-ready"]?.problem).toBeNull();
    expect(byId["kis-ready"]?.link).toBe("direct");
    expect(byId["kis-ready"]?.directNote).toBe("실시간 40건까지");

    expect(byId["kis-bad"]?.problem).toEqual({ text: "키 확인 필요", fix: "key" });
    expect(byId["kis-bad"]?.link).toBe("relay");

    expect(byId["toss-ready"]?.problem).toBeNull();
    expect(byId["toss-ready"]?.link).toBe("direct");
    expect(byId["toss-ready"]?.directNote).toBe("실시간 99건까지");

    expect(byId["toss-lost"]?.problem).toEqual({ text: "다른 곳에서 토스에 연결함", fix: "retry" });
    expect(byId["toss-lost"]?.link).toBe("relay");

    expect(byId["toss-issuing"]?.problem).toEqual({ text: "연결 중", fix: null });
    expect(byId["toss-issuing"]?.link).toBe("relay");
  });

  test("problemOfKey는 끈 키움 키에서는 IP 등록 필요보다 쓰지 않음을 우선한다", () => {
    const disabled = key("kiwoom-off", "kiwoom", { disabled: true, view: { type: "disabled" } });
    expect(problemOfKey(disabled, IP_NEEDED)).toEqual({ text: "쓰지 않음", fix: "resume" });
  });
});
