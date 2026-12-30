import { beforeEach, describe, expect, test } from "vitest";
import type { EngineAppEvent, EngineKeyView } from "../vault/engine/types";
import { accountSignatureOf, countsAsSeatKey, directFeedIpBlocked, directFeedLive, directKiwoomUsable, directUsable, hasDirectAccount, ipRegistrationNeeded, isKeyIpBlocked, kiwoomSeatReadyCount, liveDirectSeats, presenceAccountsSettling, presenceHasAccount, seatDirectLive, startsKiwoomReconnect, tossDirectOnly, tossSeatReadyCount, usableDirectKeyCount, useKeyPresenceStore, watchlistSymbolCap } from "./keyPresence";

const A = "A".repeat(43);
const B = "B".repeat(43);
const LIST = [{ id: A, broker: "kiwoom" as const, alias: "주계좌" }, { id: B, broker: "kiwoom" as const, alias: "보조" }];
const view = (key: string, type: "ready" | "issuing" | "disabled"): EngineAppEvent => ({ type: "key", key, view: { type } });
const seats = (subscribe: [string, string][], release: [string, string][] = [], overflow: string[] = [], running = true): EngineAppEvent => ({ type: "seats", subscribe, release, overflow, pool: running ? { type: "running" } : { type: "ip_registration_needed", sinceMs: 5 } });
const state = () => useKeyPresenceStore.getState();
const usable = () => directUsable(state());

beforeEach(() => {
  state().setEngine("off");
});

describe("키 보유 스토어", () => {
  test("사건이 어떤 순서로 와도 같은 상태가 된다", () => {
    const orders: (() => void)[][] = [
      [() => state().receiveKeys(LIST), () => state().receiveEvent(view(A, "ready")), () => state().receiveEvent({ type: "key_account", key: A, account: "5000000100" }), () => state().setOwner(A, "owned")],
      [() => state().setOwner(A, "owned"), () => state().receiveEvent({ type: "key_account", key: A, account: "5000000100" }), () => state().receiveEvent(view(A, "ready")), () => state().receiveKeys(LIST)],
    ];
    const results = orders.map((steps) => {
      state().setEngine("off");
      state().setEngine("ready");
      for (const step of steps) step();
      return JSON.stringify(state().keys);
    });
    expect(results[0]).toBe(results[1]);
    expect(state().keys[0]).toEqual({ id: A, broker: "kiwoom", alias: "주계좌", view: { type: "ready" }, owner: "owned", ownerDetail: null, account: "5000000100", disabled: false });
    expect(state().keys[1]).toMatchObject({ id: B, view: null, owner: "pending", account: null });
  });

  test("자리 사건은 풀고 받은 순서로 지도를 만들고 넘침과 풀을 갱신한다", () => {
    state().setEngine("ready");
    state().receiveEvent(seats([["005930", A], ["000660", B]]));
    state().receiveEvent(seats([["035420", A]], [["000660", B]], ["068270"]));
    expect([...state().seats]).toEqual([["005930", A], ["035420", A]]);
    expect([...state().overflow]).toEqual(["068270"]);
    expect(state().pool).toEqual({ type: "running" });
  });

  test("잠금(engine_keys 빈 목록) 뒤에는 키·자리·넘침이 모두 비워진다", () => {
    state().setEngine("ready");
    state().receiveKeys(LIST);
    state().receiveEvent(view(A, "ready"));
    state().receiveEvent(seats([["005930", A]], [], ["068270"]));
    state().setOwner(A, "owned");
    state().receiveKeys([]);
    expect(state().keys).toEqual([]);
    expect(state().seats.size).toBe(0);
    expect(state().overflow.size).toBe(0);
    expect(state().owners).toEqual({});
    expect(usable()).toBe(false);
  });

  test("목록에서 빠진 키의 상태만 지운다", () => {
    state().setEngine("ready");
    state().receiveKeys(LIST);
    state().receiveEvent(view(A, "ready"));
    state().receiveEvent(view(B, "ready"));
    state().receiveKeys([LIST[0]!]);
    expect(state().keys.map((key) => key.id)).toEqual([A]);
    expect(Object.keys(state().views)).toEqual([A]);
  });

  test("directUsable은 엔진 준비·풀 가동·주인이면서 준비된 키가 하나 이상일 때만 참이다", () => {
    state().receiveKeys(LIST);
    state().receiveEvent(view(A, "ready"));
    state().setOwner(A, "owned");
    expect(usable()).toBe(false);
    state().setEngine("starting");
    expect(usable()).toBe(false);
    state().setEngine("ready");
    state().receiveKeys(LIST);
    state().receiveEvent(view(A, "ready"));
    state().setOwner(A, "owned");
    expect(usable()).toBe(true);
    state().receiveEvent(view(A, "issuing"));
    expect(usable()).toBe(false);
    state().receiveEvent(view(A, "ready"));
    state().setOwner(A, "elsewhere", { place: "app", sinceMs: 1 });
    expect(usable()).toBe(false);
    expect(state().keys[0]!.ownerDetail).toEqual({ place: "app", sinceMs: 1 });
    state().setOwner(A, "owned");
    state().receiveEvent(view(B, "ready"));
    expect(usable()).toBe(true);
  });

  test("8050 풀이면 모든 키가 준비돼도 거짓이다", () => {
    state().setEngine("ready");
    state().receiveKeys(LIST);
    state().receiveEvent(view(A, "ready"));
    state().setOwner(A, "owned");
    state().receiveEvent(seats([], [], [], false));
    expect(usable()).toBe(false);
    state().receiveEvent(seats([], [], [], true));
    expect(usable()).toBe(true);
  });

  test("락을 못 쥔 탭도 엔진 키 상태 전이에 따라 주인과 자리 수를 정확히 집계한다", () => {
    const cases: readonly { readonly name: string; readonly views: readonly EngineKeyView[]; readonly owner: string; readonly seat: boolean }[] = [
      { name: "ready", views: [{ type: "ready" }], owner: "owned", seat: true },
      { name: "issuing", views: [{ type: "issuing" }], owner: "owned", seat: true },
      { name: "waiting", views: [{ type: "waiting" }], owner: "owned", seat: true },
      { name: "token_rejected", views: [{ type: "blocked", reason: "token_rejected", sinceMs: 1 }], owner: "owned", seat: true },
      { name: "in_use_elsewhere", views: [{ type: "blocked", reason: "in_use_elsewhere", sinceMs: 1 }], owner: "elsewhere", seat: false },
      { name: "takeover(elsewhere->issuing)", views: [{ type: "blocked", reason: "in_use_elsewhere", sinceMs: 1 }, { type: "issuing" }], owner: "owned", seat: true },
      { name: "taken_over(ready->elsewhere)", views: [{ type: "ready" }, { type: "blocked", reason: "in_use_elsewhere", sinceMs: 2 }], owner: "elsewhere", seat: false },
      { name: "keepOff(ready->disabled)", views: [{ type: "ready" }, { type: "disabled" }], owner: "pending", seat: false },
    ];
    for (const row of cases) {
      state().setEngine("off");
      state().setEngine("ready");
      state().receiveKeys([LIST[0]!]);
      for (const nextView of row.views) state().receiveEvent({ type: "key", key: A, view: nextView });
      expect([state().keys[0]!.owner, countsAsSeatKey(state().keys[0]!)], row.name).toEqual([row.owner, row.seat]);
    }
    state().setEngine("off");
    state().setEngine("ready");
    state().receiveKeys(LIST);
    state().receiveEvent(view(A, "ready"));
    state().receiveEvent(view(B, "issuing"));
    expect(state().keys.filter(countsAsSeatKey)).toHaveLength(2);
  });

  test("엔진이 물러나면 모두 비운다", () => {
    state().setEngine("ready");
    state().receiveKeys(LIST);
    state().receiveEvent(seats([["005930", A]]));
    state().setEngine("unavailable");
    expect(state().keys).toEqual([]);
    expect(state().seats.size).toBe(0);
    expect(state().engine).toBe("unavailable");
  });

  test("계좌가 알려진 직결 키만 계좌 서명과 직결 계좌 여부에 든다", () => {
    state().setEngine("ready");
    state().receiveKeys(LIST);
    expect(accountSignatureOf(state())).toBe("");
    expect(hasDirectAccount(state())).toBe(false);
    state().receiveEvent({ type: "key_account", key: A, account: "5000000100" });
    expect(accountSignatureOf(state())).toBe("kiwoom:5000000100");
    expect(hasDirectAccount(state())).toBe(true);
    state().setEngine("off");
    expect(hasDirectAccount(state())).toBe(false);
  });

  test("배운 계좌는 키가 꺼지거나 다른 곳으로 넘어가거나 막히면 빠지고, 다시 쓸 수 있게 되면 사건 없이도 돌아온다", () => {
    state().setEngine("ready");
    state().receiveKeys(LIST);
    state().receiveEvent({ type: "key_account", key: A, account: "5000000100" });
    state().receiveEvent(view(A, "ready"));
    state().setOwner(A, "owned");
    expect(hasDirectAccount(state())).toBe(true);

    state().receiveEvent(view(A, "disabled"));
    expect([state().keys[0]!.account, accountSignatureOf(state()), hasDirectAccount(state())]).toEqual([null, "", false]);
    state().receiveEvent(view(A, "ready"));
    expect(state().keys[0]!.account).toBe("5000000100");

    state().receiveEvent({ type: "key", key: A, view: { type: "blocked", reason: "token_rejected", sinceMs: 3 } });
    expect(hasDirectAccount(state())).toBe(true);
    state().receiveEvent({ type: "key", key: A, view: { type: "blocked", reason: "token_lost", sinceMs: 3 } });
    expect(hasDirectAccount(state())).toBe(true);
    state().receiveEvent({ type: "key", key: A, view: { type: "blocked", reason: "in_use_elsewhere", sinceMs: 4 } });
    expect(hasDirectAccount(state())).toBe(false);
    state().receiveEvent(view(A, "ready"));
    state().setOwner(A, "taken_over");
    expect(hasDirectAccount(state())).toBe(false);
    state().setOwner(A, "owned");
    expect(accountSignatureOf(state())).toBe("kiwoom:5000000100");

    state().receiveKeys([{ ...LIST[0]!, disabled: true }, LIST[1]!]);
    expect(hasDirectAccount(state())).toBe(false);
    state().receiveKeys(LIST);
    expect(hasDirectAccount(state())).toBe(true);
  });

  test("계좌번호를 모르는 앱 전용 키는 키 현황에는 들지만 계좌 서명에는 들지 않는다", () => {
    state().setEngine("ready");
    state().receiveKeys([], [{ id: "K".repeat(43), broker: "kis", brokerAccount: null, alias: "한투" }, { id: "L".repeat(43), broker: "kis", brokerAccount: "12345678-01", alias: "한투 2" }]);
    expect(state().appOnlyAccounts).toHaveLength(2);
    expect(accountSignatureOf(state())).toBe("kis:12345678-01");
  });

  test("데스크톱 앱 안에서는 한투 계좌만 있어도 hasDirectAccount가 참이다", () => {
    state().setEngine("ready");
    state().receiveKeys([{ id: A, broker: "kis", alias: "한투", disabled: false }]);
    state().receiveEvent({ type: "key_account", key: A, account: "50112233-01" });
    expect(hasDirectAccount(state())).toBe(false);
    const hadWindow = "window" in globalThis;
    const prevWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, "window", { value: { __TAURI_INTERNALS__: {} }, configurable: true, writable: true });
    try {
      expect(hasDirectAccount(state())).toBe(true);
    } finally {
      if (hadWindow) Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  test("엔진 기동 중이나 키 계좌 도착 전에는 계좌 목록이 확정되지 않은 것으로 본다", () => {
    state().setVault({ type: "unknown" });
    expect(presenceAccountsSettling(state())).toBe(true);

    state().setVault({ type: "keys", count: 0 });
    expect(presenceAccountsSettling(state())).toBe(false);

    state().setVault({ type: "keys", count: 2 });
    expect(presenceAccountsSettling(state())).toBe(true);
    state().setEngine("starting");
    expect(presenceAccountsSettling(state())).toBe(true);

    state().setEngine("ready");
    expect(presenceAccountsSettling(state())).toBe(true);

    state().receiveKeys(LIST);
    state().receiveEvent({ type: "key_account", key: A, account: "5000000100" });
    state().receiveEvent(view(A, "ready"));
    expect(presenceAccountsSettling(state())).toBe(true);

    state().receiveEvent({ type: "key_account", key: B, account: "50000501" });
    expect(presenceAccountsSettling(state())).toBe(false);
    expect(presenceHasAccount(state(), "kiwoom:50000501")).toBe(true);
    expect(presenceHasAccount(state(), "kiwoom:99999999")).toBe(false);

    state().setEngine("off");
    state().setVault({ type: "keys", count: 2 });
    state().setEngine("ready");
    state().receiveKeys([LIST[0]!, { ...LIST[1]!, disabled: true }]);
    state().receiveEvent({ type: "key_account", key: A, account: "5000000100" });
    expect(presenceAccountsSettling(state())).toBe(false);

    state().receiveKeys(LIST);
    state().receiveEvent({ type: "key", key: B, view: { type: "waiting" } });
    expect(presenceAccountsSettling(state())).toBe(false);

    state().setVault({ type: "silent" });
    expect(presenceAccountsSettling(state())).toBe(false);
  });

  test("키움이 아닌 직결 키는 엔진이 계좌를 알아내지 않으므로 기다리지 않는다", () => {
    const hadWindow = "window" in globalThis;
    const prevWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, "window", { value: { __TAURI_INTERNALS__: {} }, configurable: true, writable: true });
    try {
      state().setVault({ type: "keys", count: 2 });
      state().setEngine("ready");
      state().receiveKeys([LIST[0]!, { id: B, broker: "kis", alias: "한투" }]);
      state().receiveEvent(view(B, "ready"));
      expect(presenceAccountsSettling(state())).toBe(true);
      state().receiveEvent({ type: "key_account", key: A, account: "5000000100" });
      expect(presenceAccountsSettling(state())).toBe(false);
    } finally {
      if (hadWindow) Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  test("켜진 키가 아직 주인을 정하지 못해 엔진에서 꺼져 보이면 계좌를 기다린다", () => {
    state().setVault({ type: "keys", count: 2 });
    state().setEngine("ready");
    state().receiveKeys(LIST);
    state().receiveEvent({ type: "key_account", key: A, account: "5000000100" });
    state().receiveEvent(view(B, "disabled"));
    expect(state().keys[1]).toMatchObject({ owner: "pending", view: { type: "disabled" }, disabled: false });
    expect(presenceAccountsSettling(state())).toBe(true);

    state().setOwner(B, "elsewhere");
    expect(presenceAccountsSettling(state())).toBe(false);

    state().setOwner(B, "owned");
    expect(presenceAccountsSettling(state())).toBe(false);

    state().setOwner(B, "pending");
    expect(presenceAccountsSettling(state())).toBe(true);
    state().receiveKeys([LIST[0]!, { ...LIST[1]!, disabled: true }]);
    expect(presenceAccountsSettling(state())).toBe(false);
  });

  test("세션이 reconnecting인 키에 앉은 종목만 seatDirectLive와 liveDirectSeats에서 빠지고 connected로 돌아오면 복구된다", () => {
    state().setEngine("ready");
    state().receiveKeys(LIST);
    state().receiveEvent(view(A, "ready"));
    state().receiveEvent(view(B, "ready"));
    state().setOwner(A, "owned");
    state().setOwner(B, "owned");
    state().receiveEvent(seats([["005930", A], ["000660", B]]));

    expect(seatDirectLive(state(), "005930")).toBe(true);
    expect(seatDirectLive(state(), "000660")).toBe(true);
    expect(seatDirectLive(state(), "035420")).toBe(false);
    expect([...liveDirectSeats(state())]).toEqual(["005930", "000660"]);

    state().receiveEvent({ type: "session", key: A, state: "reconnecting" });
    expect(directUsable(state())).toBe(true);
    expect(seatDirectLive(state(), "005930")).toBe(false);
    expect(seatDirectLive(state(), "000660")).toBe(true);
    expect([...liveDirectSeats(state())]).toEqual(["000660"]);

    state().receiveEvent({ type: "session", key: A, state: "connected" });
    expect(seatDirectLive(state(), "005930")).toBe(true);
    expect([...liveDirectSeats(state())]).toEqual(["005930", "000660"]);

    state().receiveKeys([LIST[1]!]);
    expect(state().sessions).toEqual({});
    state().receiveEvent({ type: "session", key: B, state: "closed" });
    expect(seatDirectLive(state(), "000660")).toBe(false);
    state().receiveKeys([]);
    expect(state().sessions).toEqual({});
  });

  test("다중 키 환경에서 한 키가 ready를 벗어나면 세션 이벤트가 없어도 그 키의 자리만 직결에서 빠지고 오래된 connected 세션을 비운다", () => {
    state().setEngine("ready");
    state().receiveKeys(LIST);
    state().receiveEvent(view(A, "ready"));
    state().receiveEvent(view(B, "ready"));
    state().setOwner(A, "owned");
    state().setOwner(B, "owned");
    state().receiveEvent({ type: "session", key: A, state: "connected" });
    state().receiveEvent({ type: "session", key: B, state: "connected" });
    state().receiveEvent(seats([["005930", A], ["000660", B]]));

    expect(seatDirectLive(state(), "005930")).toBe(true);
    expect(seatDirectLive(state(), "000660")).toBe(true);

    state().receiveEvent({ type: "key", key: B, view: { type: "waiting" } });
    expect(directUsable(state())).toBe(true);
    expect(seatDirectLive(state(), "005930")).toBe(true);
    expect(seatDirectLive(state(), "000660")).toBe(false);
    expect([...liveDirectSeats(state())]).toEqual(["005930"]);
    expect(state().sessions[B]).toBeUndefined();

    state().receiveEvent(view(B, "issuing"));
    expect(seatDirectLive(state(), "000660")).toBe(false);
    expect([...liveDirectSeats(state())]).toEqual(["005930"]);

    state().receiveEvent(view(B, "ready"));
    expect(seatDirectLive(state(), "000660")).toBe(true);
    expect([...liveDirectSeats(state())]).toEqual(["005930", "000660"]);
  });

  test("usableDirectKeyCount와 watchlistSymbolCap은 공개 모드와 사용 가능 키 수에 따라 150×N 또는 null을 돌려준다", () => {
    expect(usableDirectKeyCount(state())).toBe(0);
    expect(watchlistSymbolCap(state(), false)).toBeNull();
    expect(watchlistSymbolCap(state(), true)).toBeNull();

    state().setEngine("starting");
    state().receiveKeys(LIST);
    state().receiveEvent(view(A, "ready"));
    state().setOwner(A, "owned");
    expect(usableDirectKeyCount(state())).toBe(0);
    expect(watchlistSymbolCap(state(), true)).toBeNull();

    state().setEngine("ready");
    expect(usableDirectKeyCount(state())).toBe(1);
    expect(watchlistSymbolCap(state(), false)).toBeNull();
    expect(watchlistSymbolCap(state(), true)).toBe(150);

    state().receiveEvent(view(B, "ready"));
    state().setOwner(B, "owned");
    expect(usableDirectKeyCount(state())).toBe(2);
    expect(watchlistSymbolCap(state(), true)).toBe(300);

    state().receiveKeys([LIST[0]!, { ...LIST[1]!, disabled: true }]);
    expect(usableDirectKeyCount(state())).toBe(1);
    expect(watchlistSymbolCap(state(), true)).toBe(150);

    state().receiveKeys(LIST);
    state().receiveEvent({ type: "key", key: B, view: { type: "blocked", reason: "in_use_elsewhere", sinceMs: 1 } });
    expect(usableDirectKeyCount(state())).toBe(1);
    expect(watchlistSymbolCap(state(), true)).toBe(150);

    state().receiveEvent(view(B, "ready"));
    state().setOwner(B, "elsewhere");
    expect(usableDirectKeyCount(state())).toBe(1);

    state().receiveEvent(seats([], [], [], false));
    expect(usableDirectKeyCount(state())).toBe(0);
    expect(watchlistSymbolCap(state(), true)).toBeNull();

    state().receiveEvent(seats([], [], [], true));
    state().setOwner(B, "owned");
    expect(usableDirectKeyCount(state())).toBe(2);
    expect(watchlistSymbolCap(state(), true)).toBe(300);
  });

  test("실시간 자리가 없는 한투 키는 directUsable·countsAsSeatKey·상한에 포함하지 않는다", () => {
    state().setEngine("ready");
    state().receiveKeys([{ id: A, broker: "kis", alias: "한투" }]);
    state().receiveEvent(view(A, "ready"));
    state().setOwner(A, "owned");
    expect(directUsable(state())).toBe(false);
    expect(usableDirectKeyCount(state())).toBe(0);
    expect(watchlistSymbolCap(state(), true)).toBeNull();
    expect(countsAsSeatKey(state().keys[0]!)).toBe(false);
    expect(state().keys.filter(countsAsSeatKey)).toHaveLength(0);

    state().receiveKeys([
      { id: A, broker: "kis", alias: "한투" },
      { id: B, broker: "kiwoom", alias: "키움" },
    ]);
    state().receiveEvent(view(B, "ready"));
    state().setOwner(B, "owned");
    expect(directUsable(state())).toBe(true);
    expect(usableDirectKeyCount(state())).toBe(1);
    expect(watchlistSymbolCap(state(), true)).toBe(150);
    expect(state().keys.filter(countsAsSeatKey).map((key) => key.id)).toEqual([B]);
  });

  test("seatDirectLive와 liveDirectSeats는 한투 키가 자리에 들어 있어도 직결로 보지 않는다", () => {
    state().setEngine("ready");
    state().receiveKeys([
      { id: A, broker: "kis", alias: "한투" },
      { id: B, broker: "kiwoom", alias: "키움" },
    ]);
    state().receiveEvent(view(A, "ready"));
    state().receiveEvent(view(B, "ready"));
    state().setOwner(A, "owned");
    state().setOwner(B, "owned");
    state().receiveEvent(seats([["005930", A], ["000660", B]]));
    expect(seatDirectLive(state(), "005930")).toBe(false);
    expect(seatDirectLive(state(), "000660")).toBe(true);
    expect([...liveDirectSeats(state())]).toEqual(["000660"]);
  });

  test("토스 단독 키는 관심종목 상한이 75이고 tossDirectOnly가 켜지며 키움이 함께 있으면 키움 상한이 우선한다", () => {
    state().setEngine("ready");
    state().receiveKeys([{ id: A, broker: "toss", alias: "토스" }]);
    state().receiveEvent(view(A, "ready"));
    state().setOwner(A, "owned");

    expect(directUsable(state())).toBe(true);
    expect(directKiwoomUsable(state())).toBe(false);
    expect(tossDirectOnly(state())).toBe(true);
    expect(watchlistSymbolCap(state(), false)).toBeNull();
    expect(watchlistSymbolCap(state(), true)).toBe(75);
    expect(countsAsSeatKey(state().keys[0]!)).toBe(true);

    state().receiveEvent(seats([["005930", A]]));
    expect(seatDirectLive(state(), "005930")).toBe(true);
    expect([...liveDirectSeats(state())]).toEqual(["005930"]);

    state().receiveKeys([
      { id: A, broker: "toss", alias: "토스" },
      { id: B, broker: "kiwoom", alias: "키움" },
    ]);
    state().receiveEvent(view(B, "ready"));
    state().setOwner(B, "owned");
    expect(directKiwoomUsable(state())).toBe(true);
    expect(tossDirectOnly(state())).toBe(false);
    expect(watchlistSymbolCap(state(), true)).toBe(150);
  });

  test("키움과 토스가 공존할 때 키움 풀이 ip_registration_needed여도 토스 직결 자리와 75종목 상한이 유지된다", () => {
    state().setEngine("ready");
    state().receiveKeys([
      { id: A, broker: "kiwoom", alias: "키움" },
      { id: B, broker: "toss", alias: "토스" },
    ]);
    state().receiveEvent(view(A, "ready"));
    state().receiveEvent(view(B, "ready"));
    state().setOwner(A, "owned");
    state().setOwner(B, "owned");
    state().receiveEvent({
      type: "seats",
      subscribe: [["005930", B], ["000660", A]],
      release: [],
      overflow: [],
      pool: { type: "ip_registration_needed", sinceMs: 1 },
    });

    expect(kiwoomSeatReadyCount(state())).toBe(0);
    expect(tossSeatReadyCount(state())).toBe(1);
    expect(usableDirectKeyCount(state())).toBe(1);
    expect(directUsable(state())).toBe(true);
    expect(directKiwoomUsable(state())).toBe(false);
    expect(tossDirectOnly(state())).toBe(true);
    expect(watchlistSymbolCap(state(), true)).toBe(75);
    expect(directFeedLive(state())).toBe(true);
    expect(seatDirectLive(state(), "005930")).toBe(true);
    expect(seatDirectLive(state(), "000660")).toBe(false);
    expect([...liveDirectSeats(state())]).toEqual(["005930"]);
  });

  test("토스 키가 ip_blocked면 ipRegistrationNeeded는 참이고 키움이 살아 있으면 directFeedIpBlocked는 거짓이다", () => {
    state().setEngine("ready");
    state().receiveKeys([{ id: B, broker: "toss", alias: "토스" }]);
    state().setOwner(B, "owned");
    state().receiveEvent({ type: "key", key: B, view: { type: "blocked", reason: "ip_blocked", sinceMs: 1 } });

    expect(isKeyIpBlocked(state().keys[0]!)).toBe(true);
    expect(ipRegistrationNeeded(state())).toBe(true);
    expect(directFeedIpBlocked(state())).toBe(true);

    state().receiveKeys([
      { id: A, broker: "kiwoom", alias: "키움" },
      { id: B, broker: "toss", alias: "토스" },
    ]);
    state().setOwner(A, "owned");
    state().receiveEvent(view(A, "ready"));

    expect(directUsable(state())).toBe(true);
    expect(ipRegistrationNeeded(state())).toBe(true);
    expect(directFeedIpBlocked(state())).toBe(false);

    state().receiveKeys([
      { id: A, broker: "kiwoom", alias: "키움" },
      { id: B, broker: "toss", alias: "토스", disabled: true },
    ]);
    expect(isKeyIpBlocked(state().keys[1]!)).toBe(false);
    expect(ipRegistrationNeeded(state())).toBe(false);
  });
});

test("이어져 있던 키움 연결이 끊길 때만 다시 연결로 세고 연결을 다시 시도하는 동안과 토스는 세지 않는다", () => {
  state().setEngine("off");
  state().setEngine("ready");
  state().receiveKeys([
    { id: A, broker: "kiwoom", alias: "키움" },
    { id: B, broker: "toss", alias: "토스" },
  ]);
  const session = (key: string, to: "connected" | "reconnecting"): EngineAppEvent => ({ type: "session", key, state: to });
  expect(startsKiwoomReconnect(state(), session(A, "reconnecting"))).toBe(false);
  state().receiveEvent(session(A, "connected"));
  state().receiveEvent(session(B, "connected"));
  expect(startsKiwoomReconnect(state(), session(A, "connected"))).toBe(false);
  expect(startsKiwoomReconnect(state(), session(B, "reconnecting"))).toBe(false);
  expect(startsKiwoomReconnect(state(), session(A, "reconnecting"))).toBe(true);
  state().receiveEvent(session(A, "reconnecting"));
  expect(startsKiwoomReconnect(state(), session(A, "reconnecting"))).toBe(false);
});
