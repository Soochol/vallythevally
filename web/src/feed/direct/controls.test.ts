import { describe, expect, test } from "vitest";
import type { EngineAppCommand } from "../../vault/protocol";
import type { EngineSink } from "../enginePort";
import { CLEAR_KEYS_UNCONNECTED_REASON, CLEAR_KEYS_WAIT_MS, createDirectControls, PUBLIC_IP_WAIT_MS } from "./controls";

const ID = "A".repeat(43);

class Rig {
  commands: EngineAppCommand[] = [];
  requests: Record<string, unknown>[] = [];
  sinks = new Set<EngineSink>();
  timers: { ms: number; run: () => void; live: boolean }[] = [];
  nextId: number | null = 7;
  owner = { calls: [] as string[], takeover: async (id: string) => void this.owner.calls.push(`takeover:${id}`), keepOff: (id: string) => void this.owner.calls.push(`keepOff:${id}`) };
  controls = createDirectControls(
    this.owner,
    {
      command: (command) => void this.commands.push(command),
      request: (message) => {
        this.requests.push(message);
        return this.nextId;
      },
      subscribe: (sink) => {
        this.sinks.add(sink);
        return () => void this.sinks.delete(sink);
      },
    },
    {
      setTimer: (run, ms) => {
        const timer = { ms, run, live: true };
        this.timers.push(timer);
        return timer;
      },
      clearTimer: (handle) => ((handle as { live: boolean }).live = false),
    },
  );
  reply(reply: { type: string; id?: number; [field: string]: unknown }) {
    for (const sink of [...this.sinks]) sink.reply?.(reply);
  }
}

describe("직결 조작", () => {
  test("가져오기·쓰지 않기는 키 주인 조정자에게 넘기고, 다시 쓰기·다시 연결·재시도는 엔진 명령이 된다", () => {
    const rig = new Rig();
    rig.controls.takeover(ID);
    rig.controls.keepOff(ID);
    rig.controls.resume(ID);
    rig.controls.retry(ID);
    rig.controls.reconnect();
    expect(rig.owner.calls).toEqual([`takeover:${ID}`, `keepOff:${ID}`]);
    expect(rig.commands).toEqual([{ type: "set_key_disabled", id: ID, disabled: false }, { type: "retry_key", id: ID }, { type: "reconnect" }]);
  });

  test("IP 확인은 금고에 public_ip를 묻고 같은 id의 답에서 IP를 돌려준다", async () => {
    const rig = new Rig();
    const pending = rig.controls.checkIp();
    expect(rig.requests).toEqual([{ type: "public_ip" }]);
    rig.reply({ type: "public_ip", id: 99, ip: "9.9.9.9" });
    rig.reply({ type: "public_ip", id: 7, ip: "203.0.113.7" });
    await expect(pending).resolves.toBe("203.0.113.7");
    expect(rig.sinks.size).toBe(0);
    expect(rig.timers.every((timer) => !timer.live)).toBe(true);
  });

  test("실패 답, 기다림 초과, 금고가 준비되지 않은 경우는 null이다", async () => {
    const failed = new Rig();
    const first = failed.controls.checkIp();
    failed.reply({ type: "failed", id: 7, code: "ip_check_failed" });
    await expect(first).resolves.toBeNull();

    const slow = new Rig();
    const second = slow.controls.checkIp();
    expect(slow.timers[0]!.ms).toBe(PUBLIC_IP_WAIT_MS);
    slow.timers[0]!.run();
    await expect(second).resolves.toBeNull();
    expect(slow.sinks.size).toBe(0);

    const closed = new Rig();
    closed.nextId = null;
    await expect(closed.controls.checkIp()).resolves.toBeNull();
    expect(closed.sinks.size).toBe(0);
  });

  test("clearKeys는 금고 result면 완료하고 failed·시간 초과·미연결이면 사유로 거부한다", async () => {
    const okRig = new Rig();
    const pendingOk = okRig.controls.clearKeys();
    expect(okRig.requests).toEqual([{ type: "clear_keys" }]);
    okRig.reply({ type: "result", id: 99 });
    okRig.reply({ type: "result", id: 7 });
    await expect(pendingOk).resolves.toBeUndefined();
    expect(okRig.sinks.size).toBe(0);
    expect(okRig.timers.every((timer) => !timer.live)).toBe(true);

    const notSignedIn = new Rig();
    const pendingNotSignedIn = notSignedIn.controls.clearKeys();
    notSignedIn.reply({ type: "failed", id: 7, code: "not_signed_in" });
    await expect(pendingNotSignedIn).rejects.toThrow("로그인 상태를 확인하지 못해 이 기기의 키를 지우지 못했습니다.");

    const accountMismatch = new Rig();
    const pendingMismatch = accountMismatch.controls.clearKeys();
    accountMismatch.reply({ type: "failed", id: 7, code: "account_mismatch" });
    await expect(pendingMismatch).rejects.toThrow("로그인한 계정과 달라 이 기기의 키를 지우지 못했습니다.");

    const storageFailed = new Rig();
    const pendingStorage = storageFailed.controls.clearKeys();
    storageFailed.reply({ type: "failed", id: 7, code: "storage_failed" });
    await expect(pendingStorage).rejects.toThrow("브라우저 금고에서 키를 지우지 못했습니다.");

    const unknownFailed = new Rig();
    const pendingUnknown = unknownFailed.controls.clearKeys();
    unknownFailed.reply({ type: "failed", id: 7, code: "mystery_error" });
    await expect(pendingUnknown).rejects.toThrow("이 기기의 키를 지우지 못했습니다.");

    const slow = new Rig();
    const pendingTimeout = slow.controls.clearKeys();
    expect(slow.timers[0]!.ms).toBe(CLEAR_KEYS_WAIT_MS);
    slow.timers[0]!.run();
    await expect(pendingTimeout).rejects.toThrow("금고 응답이 없어 이 기기의 키를 지우지 못했습니다.");
    expect(slow.sinks.size).toBe(0);

    const closed = new Rig();
    closed.nextId = null;
    await expect(closed.controls.clearKeys()).rejects.toThrow(CLEAR_KEYS_UNCONNECTED_REASON);
    expect(closed.sinks.size).toBe(0);
  });
});
