import { describe, expect, test } from "vitest";
import type { PresenceKey } from "../../stores/keyPresence";
import type { EnginePoolView } from "../../vault/engine/types";
import { brokerGroups, brokerRows, problemOfKey, rowStatusOf } from "./brokerRows";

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

  test("rowStatusOf는 연결·앱 전용·경고·보조 상태를 톤과 고침 동작으로 나눈다", () => {
    const rows = brokerRows(
      [
        key("ok", "kiwoom"),
        key("off", "kiwoom", { disabled: true, view: { type: "disabled" } }),
        key("connecting", "kiwoom", { view: { type: "issuing" } }),
        key("elsewhere", "kiwoom", { view: { type: "blocked", reason: "in_use_elsewhere", sinceMs: 1 }, owner: "elsewhere" }),
        key("rejected", "kiwoom", { view: { type: "blocked", reason: "token_rejected", sinceMs: 1 } }),
        key("lost", "kiwoom", { view: { type: "blocked", reason: "token_lost", sinceMs: 1 } }),
        key("toss-lost", "toss", { view: { type: "blocked", reason: "token_lost", sinceMs: 1 } }),
      ],
      [{ id: "app-only", broker: "kis", brokerAccount: "50000001-01", alias: "한투 1" }],
      {},
      null,
    );
    const byId = Object.fromEntries(rows.map((row) => [row.rowId, rowStatusOf(row)]));
    expect(byId["ok"]).toEqual({ tone: "ok", text: "연결됨", fix: null });
    expect(byId["app-only"]).toEqual({ tone: "muted", text: "앱에서 연결", fix: null });
    expect(byId["off"]).toEqual({ tone: "muted", text: "쓰지 않음", fix: "resume" });
    expect(byId["connecting"]).toEqual({ tone: "muted", text: "연결 중", fix: null });
    expect(byId["elsewhere"]).toEqual({ tone: "muted", text: "다른 곳에서 쓰는 중", fix: "takeover" });
    expect(byId["rejected"]).toEqual({ tone: "bad", text: "키 확인 필요", fix: "key" });
    expect(byId["lost"]).toEqual({ tone: "bad", text: "다시 연결 필요", fix: "retry" });
    expect(byId["toss-lost"]).toEqual({ tone: "bad", text: "다른 곳에서 토스에 연결함", fix: "retry" });

    const ipRows = brokerRows([key("ip", "kiwoom")], [], {}, IP_NEEDED);
    expect(rowStatusOf(ipRows[0]!)).toEqual({ tone: "bad", text: "IP 등록 필요", fix: "ip" });
  });

  test("brokerGroups는 계좌가 있는 증권사만 순서대로 묶고 키움 IP 거절 시 키움만 멈춤과 거절 상태가 된다", () => {
    const rows = brokerRows(
      [key("k1", "kiwoom"), key("k2", "kiwoom")],
      [
        { id: "kis1", broker: "kis", brokerAccount: "50000001-01", alias: "한투 1" },
        { id: "toss1", broker: "toss", brokerAccount: null, alias: "토스 1" },
      ],
      {},
      null,
    );
    const running = brokerGroups(rows, { type: "running" }, 396);
    expect(running.map((g) => [g.broker, g.subtitle, g.subtitleOff, g.ipRefused, g.rows.length])).toEqual([
      ["kiwoom", "실시간 396종목", false, false, 2],
      ["kis", "주문은 앱에서", false, false, 1],
      ["toss", "주문은 앱에서", false, false, 1],
    ]);

    const refusedRows = brokerRows(
      [key("k1", "kiwoom")],
      [{ id: "toss1", broker: "toss", brokerAccount: null, alias: "토스 1" }],
      {},
      IP_NEEDED,
    );
    const refused = brokerGroups(refusedRows, IP_NEEDED, 0);
    expect(refused.map((g) => [g.broker, g.subtitle, g.subtitleOff, g.ipRefused, g.rows.length])).toEqual([
      ["kiwoom", "실시간 멈춤", true, true, 1],
      ["toss", "주문은 앱에서", false, false, 1],
    ]);
  });

  test("토스 키가 ip_blocked면 토스 계좌와 토스 묶음만 IP 등록 필요와 거절 상태가 되고 키움은 유지된다", () => {
    const rows = brokerRows(
      [
        key("k1", "kiwoom"),
        key("t-ip", "toss", { view: { type: "blocked", reason: "ip_blocked", sinceMs: 3 } }),
        key("t-off", "toss", { disabled: true, view: { type: "blocked", reason: "ip_blocked", sinceMs: 3 } }),
      ],
      [],
      {},
      { type: "running" },
    );
    const byId = Object.fromEntries(rows.map((row) => [row.rowId, row]));
    expect(byId["k1"]?.problem).toBeNull();
    expect(byId["k1"]?.link).toBe("direct");
    expect(byId["t-ip"]?.problem).toEqual({ text: "IP 등록 필요", fix: "ip" });
    expect(rowStatusOf(byId["t-ip"]!)).toEqual({ tone: "bad", text: "IP 등록 필요", fix: "ip" });
    expect(byId["t-off"]?.problem).toEqual({ text: "쓰지 않음", fix: "resume" });

    const groups = brokerGroups(rows, { type: "running" }, 198);
    expect(groups.map((g) => [g.broker, g.subtitle, g.subtitleOff, g.ipRefused])).toEqual([
      ["kiwoom", "실시간 198종목", false, false],
      ["toss", "실시간 99건까지", false, true],
    ]);

    const rejectedRows = brokerRows(
      [key("t-bad", "toss", { view: { type: "blocked", reason: "token_rejected", sinceMs: 4 } })],
      [],
      {},
      { type: "running" },
    );
    expect(rejectedRows[0]?.problem).toEqual({ text: "키 확인 필요", fix: "key" });
    expect(brokerGroups(rejectedRows, { type: "running" }, 0)[0]?.ipRefused).toBe(false);
  });
});
