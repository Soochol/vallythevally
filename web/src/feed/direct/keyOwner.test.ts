import { describe, expect, test } from "vitest";
import type { EngineAppCommand } from "../../vault/protocol";
import type { DeviceSigner } from "../ticket";
import { claimSigningInput, fingerprintHex, KEY_OWNER_BEAT_MS, KEY_OWNER_HOLDER_STORAGE, KEY_OWNER_LOCK, KEY_OWNER_RETRY_MS, KeyOwnerCoordinator, type KeyOwner, type OwnerDetail, type OwnerLocks } from "./keyOwner";

const ID = "A".repeat(43);
const LISTING = { id: ID, broker: "kiwoom" as const, alias: "주계좌" };
const OTHER = { id: "B".repeat(43), broker: "kiwoom" as const, alias: "보조" };

interface Call {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

class Rig {
  now = 1_000;
  calls: Call[] = [];
  answers: ((call: Call) => Response | Promise<Response>)[] = [];
  commands: EngineAppCommand[] = [];
  reports: [string, KeyOwner, OwnerDetail | undefined][] = [];
  timers: { at: number; run: () => void; live: boolean }[] = [];
  storage = new Map<string, string>();
  lockHeld = false;
  lockQueue: (() => Promise<unknown>)[] = [];
  lockRelease: (() => void)[] = [];
  signed: string[] = [];
  withLocks = true;

  readonly locks: OwnerLocks = {
    request: (name, callback) => {
      expect(name).toBe(KEY_OWNER_LOCK);
      this.lockQueue.push(callback);
      return Promise.resolve();
    },
  };

  readonly signer: DeviceSigner = {
    publicKey: async () => new Uint8Array(65).fill(4),
    sign: async (message) => {
      this.signed.push(message);
      return new Uint8Array(64).fill(1);
    },
  };

  make(): KeyOwnerCoordinator {
    const coordinator = new KeyOwnerCoordinator(
      {
        fetch: async (input, init) => {
          const call = { path: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> };
          this.calls.push(call);
          const answer = this.answers.shift();
          return answer ? answer(call) : json(200, { state: "owned", beatEveryMs: 30_000, staleAfterMs: 90_000 });
        },
        signer: this.signer,
        now: () => this.now,
        setTimer: (run, ms) => {
          const timer = { at: this.now + ms, run, live: true };
          this.timers.push(timer);
          return timer;
        },
        clearTimer: (handle) => ((handle as { live: boolean }).live = false),
        locks: this.withLocks ? this.locks : null,
        storage: { getItem: (key) => this.storage.get(key) ?? null, setItem: (key, value) => void this.storage.set(key, value) },
        randomBytes: (length) => new Uint8Array(length).fill(0xab),
      },
      { command: (command) => this.commands.push(command) },
      (id, owner, detail) => this.reports.push([id, owner, detail]),
    );
    return coordinator;
  }

  async grantLock(): Promise<void> {
    const callback = this.lockQueue.shift()!;
    void callback();
    await flush();
  }

  async advance(ms: number): Promise<void> {
    this.now += ms;
    for (const timer of [...this.timers]) if (timer.live && timer.at <= this.now) {
      timer.live = false;
      timer.run();
    }
    await flush();
  }

  paths(): string[] {
    return this.calls.map((call) => call.path.replace("/v1/key-owners/", ""));
  }
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const empty = (status: number): Response => new Response(null, { status });

describe("키 주인 claim", () => {
  test("서명 입력은 Rust KeyOwnerClaim::signing_input과 글자까지 같다", () => {
    expect(claimSigningInput("kiwoom", "0".repeat(64), "web", "b".repeat(32), false, 5)).toBe(`tikk-key-owner-claim-v1\nkiwoom\n${"0".repeat(64)}\nweb\n${"b".repeat(32)}\nfalse\n5`);
    expect(claimSigningInput("kiwoom", "0".repeat(64), "web", "b".repeat(32), true, 6)).toContain("\ntrue\n6");
  });

  test("base64url 43자는 소문자 hex 64자로 바뀌고, 모양이 틀리면 null이다", () => {
    expect(fingerprintHex("A".repeat(43))).toBe("0".repeat(64));
    expect(fingerprintHex(ID)).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprintHex("short")).toBeNull();
    expect(fingerprintHex("A".repeat(44))).toBeNull();
  });

  test("락을 쥔 탭만 claim하고, 200이면 owned를 금고에 알린다", async () => {
    const rig = new Rig();
    const owner = rig.make();
    owner.start();
    owner.engineState("starting");
    owner.keys([LISTING]);
    await flush();
    expect(rig.calls).toEqual([]);
    await rig.grantLock();
    expect(rig.paths()).toEqual(["claim"]);
    expect(rig.calls[0]!.body).toEqual({ broker: "kiwoom", keyFingerprint: "0".repeat(64), holder: "ab".repeat(16), place: "web", takeover: false, signedAtMs: 1_000, signature: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ" });
    expect(rig.signed).toEqual([claimSigningInput("kiwoom", "0".repeat(64), "web", "ab".repeat(16), false, 1_000)]);
    expect(rig.commands).toEqual([{ type: "key_owner", id: ID, owned: true }]);
    expect(rig.reports).toEqual([[ID, "owned", undefined]]);
  });

  test("holder는 localStorage에 한 번 만들어 두고 같은 브라우저 탭이 다시 쓴다", async () => {
    const rig = new Rig();
    rig.make().start();
    expect(rig.make().holder).toBe("ab".repeat(16));
    expect(rig.storage.get(KEY_OWNER_HOLDER_STORAGE)).toBe("ab".repeat(16));
    rig.storage.set(KEY_OWNER_HOLDER_STORAGE, "c".repeat(32));
    expect(rig.make().holder).toBe("c".repeat(32));
  });

  test("409 key_in_use면 owned:false를 알리고 자리·시각을 함께 보고한다", async () => {
    const rig = new Rig();
    rig.answers.push(() => json(409, { code: "key_in_use", place: "app", sinceMs: 777 }));
    const owner = rig.make();
    owner.start();
    await rig.grantLock();
    owner.engineState("starting");
    owner.keys([LISTING]);
    await flush();
    expect(rig.commands).toEqual([{ type: "key_owner", id: ID, owned: false }]);
    expect(rig.reports).toEqual([[ID, "elsewhere", { code: "key_in_use", place: "app", sinceMs: 777 }]]);
    await rig.advance(KEY_OWNER_BEAT_MS * 2);
    expect(rig.paths()).toEqual(["claim"]);
  });

  test("device_key_required면 기기 키를 묶고 한 번 다시 claim한다", async () => {
    const rig = new Rig();
    rig.answers.push(() => json(409, { code: "device_key_required", message: "x" }), () => empty(204));
    const owner = rig.make();
    owner.start();
    await rig.grantLock();
    owner.engineState("ready");
    owner.keys([LISTING]);
    await flush();
    expect(rig.paths()).toEqual(["claim", "/v1/device-key", "claim"]);
    expect(rig.commands).toEqual([{ type: "key_owner", id: ID, owned: true }]);
  });

  test("네트워크 실패와 5xx는 키를 꺼진 채로 두고 30초 뒤 다시 한다", async () => {
    const rig = new Rig();
    rig.answers.push(() => json(503, { code: "busy", message: "x" }));
    const owner = rig.make();
    owner.start();
    await rig.grantLock();
    owner.engineState("ready");
    owner.keys([LISTING]);
    await flush();
    expect(rig.commands).toEqual([]);
    await rig.advance(KEY_OWNER_RETRY_MS - 1);
    expect(rig.paths()).toEqual(["claim"]);
    await rig.advance(1);
    expect(rig.paths()).toEqual(["claim", "claim"]);
    expect(rig.commands).toEqual([{ type: "key_owner", id: ID, owned: true }]);
  });

  test("엔진이 준비되지 않았거나 쓸 수 없으면 claim하지 않는다", async () => {
    const rig = new Rig();
    const owner = rig.make();
    owner.start();
    await rig.grantLock();
    owner.keys([LISTING]);
    owner.engineState("unavailable");
    await flush();
    expect(rig.calls).toEqual([]);
    owner.engineState("ready");
    await flush();
    expect(rig.paths()).toEqual(["claim"]);
    owner.engineState("unavailable");
    await flush();
    expect(rig.paths()).toEqual(["claim", "release"]);
  });
});

describe("키 주인 beat와 release", () => {
  const claimed = async (rig: Rig, listings = [LISTING]) => {
    const owner = rig.make();
    owner.start();
    await rig.grantLock();
    owner.engineState("ready");
    owner.keys(listings);
    await flush();
    rig.calls.length = 0;
    return owner;
  };

  test("30초마다 beat를 보낸다", async () => {
    const rig = new Rig();
    await claimed(rig);
    await rig.advance(KEY_OWNER_BEAT_MS - 1);
    expect(rig.calls).toEqual([]);
    rig.answers.push(() => empty(204));
    await rig.advance(1);
    expect(rig.calls).toEqual([{ path: "/v1/key-owners/beat", body: { broker: "kiwoom", keyFingerprint: "0".repeat(64), holder: "ab".repeat(16) } }]);
    rig.answers.push(() => empty(204));
    await rig.advance(KEY_OWNER_BEAT_MS);
    expect(rig.paths()).toEqual(["beat", "beat"]);
  });

  test("beat가 taken_over면 owned:false를 알리고 다시 claim하지 않는다", async () => {
    const rig = new Rig();
    await claimed(rig);
    rig.answers.push(() => json(409, { code: "taken_over" }));
    await rig.advance(KEY_OWNER_BEAT_MS);
    expect(rig.commands.at(-1)).toEqual({ type: "key_owner", id: ID, owned: false });
    expect(rig.reports.at(-1)![1]).toBe("taken_over");
    await rig.advance(KEY_OWNER_BEAT_MS * 3);
    expect(rig.paths()).toEqual(["beat"]);
  });

  test("beat가 not_owner면 다시 claim한다", async () => {
    const rig = new Rig();
    await claimed(rig);
    rig.answers.push(() => json(409, { code: "not_owner" }));
    await rig.advance(KEY_OWNER_BEAT_MS);
    expect(rig.paths()).toEqual(["beat", "claim"]);
  });

  test("beat 네트워크 실패는 주인 상태를 바꾸지 않는다", async () => {
    const rig = new Rig();
    await claimed(rig);
    rig.answers.push(() => {
      throw new Error("offline");
    });
    await rig.advance(KEY_OWNER_BEAT_MS);
    expect(rig.commands).toEqual([{ type: "key_owner", id: ID, owned: true }]);
    expect(rig.reports).toHaveLength(1);
  });

  test("release는 목록에서 키가 사라질 때만 간다", async () => {
    const rig = new Rig();
    const owner = await claimed(rig, [LISTING, OTHER]);
    owner.keys([LISTING, OTHER]);
    await flush();
    expect(rig.calls).toEqual([]);
    rig.answers.push(() => empty(204));
    owner.keys([OTHER]);
    await flush();
    expect(rig.calls).toEqual([{ path: "/v1/key-owners/release", body: { broker: "kiwoom", keyFingerprint: "0".repeat(64), holder: "ab".repeat(16) } }]);
    rig.calls.length = 0;
    owner.keys([]);
    await flush();
    expect(rig.paths()).toEqual(["release"]);
  });

  test("멈출 때(탭이 닫힐 때)는 release하지 않는다", async () => {
    const rig = new Rig();
    const owner = await claimed(rig);
    owner.stop();
    await rig.advance(KEY_OWNER_BEAT_MS * 2);
    expect(rig.calls).toEqual([]);
  });

  test("락을 못 쥔 탭은 아무것도 보내지 않다가, 락을 넘겨받으면 claim한다", async () => {
    const rig = new Rig();
    const owner = rig.make();
    owner.start();
    owner.engineState("ready");
    owner.keys([LISTING]);
    await rig.advance(KEY_OWNER_BEAT_MS * 3);
    expect(rig.calls).toEqual([]);
    expect(rig.commands).toEqual([]);
    await rig.grantLock();
    expect(rig.paths()).toEqual(["claim"]);
  });

  test("Web Locks가 없으면 바로 주인 노릇을 한다", async () => {
    const rig = new Rig();
    rig.withLocks = false;
    const owner = rig.make();
    owner.start();
    owner.engineState("ready");
    owner.keys([LISTING]);
    await flush();
    expect(rig.paths()).toEqual(["claim"]);
  });
});
