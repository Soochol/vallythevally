// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import type { AuditEvent } from "../api/generated/contract/AuditEvent";
import { checkNewDevices, confirmDevice, deviceText, finishRefusal, type ReadAuditPage, refuseDevice, useNewDeviceStore } from "./newDevices";

const ACCOUNT = "account-a";
const OWN = "own-device";

const downloaded: AuditEvent = { type: "vault_sync", action: "downloaded", device: { os: "windows", app: "chrome" } };
const enabled: AuditEvent = { type: "vault_sync", action: "enabled" };

let log: { deviceKey: string; event: AuditEvent }[] = [];
let asked: number[] = [];

const readPage: ReadAuditPage = async (after) => {
  asked.push(after);
  const records = log.slice(after, after + 2).map(({ deviceKey, event }, index) => {
    const seq = after + index + 1;
    return { seq, prevHash: "", hash: "", entry: JSON.stringify({ seq, atMs: seq * 1_000, deviceKey, event }) };
  });
  const cursor = after + records.length;
  return { account: ACCOUNT, records, cursor, more: cursor < log.length, headSeq: log.length, headHash: "" };
};

const check = () => checkNewDevices(ACCOUNT, OWN, readPage);
const waiting = () => useNewDeviceStore.getState().ledger.waiting.map((item) => item.deviceKey);

beforeEach(() => {
  localStorage.clear();
  log = [];
  asked = [];
  useNewDeviceStore.getState().open(ACCOUNT);
});

describe("새 기기 내려받기", () => {
  test("이 기기가 저장을 쓰기 시작한 뒤 다른 기기가 내려받은 것만 알린다", async () => {
    log = [
      { deviceKey: "old-device", event: downloaded },
      { deviceKey: OWN, event: enabled },
      { deviceKey: OWN, event: downloaded },
      { deviceKey: "phone", event: downloaded },
      { deviceKey: "phone", event: { type: "logout" } },
    ];
    await check();
    expect(waiting()).toEqual(["phone"]);
    expect(useNewDeviceStore.getState().ledger.waiting[0]).toMatchObject({ atMs: 4_000, device: { os: "windows", app: "chrome" }, refusal: null });
  });

  test("다음 확인은 읽은 곳부터 이어서 읽는다", async () => {
    log = [{ deviceKey: OWN, event: enabled }, { deviceKey: OWN, event: downloaded }, { deviceKey: OWN, event: downloaded }];
    await check();
    expect(asked).toEqual([0, 2]);
    asked = [];
    log.push({ deviceKey: "phone", event: downloaded });
    await check();
    expect(asked).toEqual([3]);
    expect(waiting()).toEqual(["phone"]);
  });

  test("서버 기록이 되돌아가 순번이 줄면 처음부터 다시 읽는다", async () => {
    log = [{ deviceKey: OWN, event: enabled }, { deviceKey: OWN, event: downloaded }, { deviceKey: OWN, event: downloaded }];
    await check();
    log = [{ deviceKey: OWN, event: enabled }, { deviceKey: "phone", event: downloaded }];
    await check();
    expect(waiting()).toEqual(["phone"]);
  });

  test("내가 했다고 답한 기기는 다시 내려받아도 알리지 않고, 답은 새로 열어도 남는다", async () => {
    log = [{ deviceKey: OWN, event: enabled }, { deviceKey: "phone", event: downloaded }];
    await check();
    confirmDevice(ACCOUNT, "phone");
    log.push({ deviceKey: "phone", event: downloaded });
    useNewDeviceStore.getState().open(null);
    useNewDeviceStore.getState().open(ACCOUNT);
    await check();
    expect(waiting()).toEqual([]);
  });

  test("내가 아니라고 답하면 한 일을 기억하고, 끝낸 뒤 같은 기기가 또 내려받으면 다시 알린다", async () => {
    log = [{ deviceKey: OWN, event: enabled }, { deviceKey: "thief", event: downloaded }];
    await check();
    refuseDevice(ACCOUNT, "thief");
    refuseDevice(ACCOUNT, "thief", { othersLoggedOut: true });
    log.push({ deviceKey: "thief", event: downloaded });
    await check();
    expect(useNewDeviceStore.getState().ledger.waiting[0]).toMatchObject({ atMs: 3_000, refusal: { othersLoggedOut: true, blobDeleted: false } });
    finishRefusal(ACCOUNT, "thief");
    await check();
    expect(waiting()).toEqual([]);
    log.push({ deviceKey: "thief", event: downloaded });
    await check();
    expect(waiting()).toEqual(["thief"]);
  });

  test("확인하는 사이에 한 답을 되돌리지 않는다", async () => {
    log = [{ deviceKey: OWN, event: enabled }, { deviceKey: "phone", event: downloaded }];
    await check();
    await checkNewDevices(ACCOUNT, OWN, async (after, limit) => {
      confirmDevice(ACCOUNT, "phone");
      return readPage(after, limit);
    });
    expect(waiting()).toEqual([]);
  });

  test("다른 탭의 늦은 확인은 답하지 않은 알림을 지우지도, 끝낸 알림을 되살리지도 않는다", async () => {
    log = [{ deviceKey: OWN, event: enabled }];
    await check();
    const late = async (work: () => Promise<void>) => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      const slow = checkNewDevices(ACCOUNT, OWN, async (after, limit) => {
        const page = await readPage(after, limit);
        await gate;
        return page;
      });
      await Promise.resolve();
      await work();
      release();
      await slow;
    };
    await late(async () => {
      log.push({ deviceKey: "thief", event: downloaded });
      await check();
    });
    expect(waiting()).toEqual(["thief"]);
    log.push({ deviceKey: "tablet", event: downloaded });
    await late(async () => {
      await check();
      refuseDevice(ACCOUNT, "tablet");
      finishRefusal(ACCOUNT, "tablet");
    });
    expect(waiting()).toEqual(["thief"]);
  });

  test("로그인한 계정이 바뀐 답은 버리고, 돌아오면 놓치지 않는다", async () => {
    log = [{ deviceKey: OWN, event: enabled }];
    await check();
    const stranger: ReadAuditPage = async (after, limit) => ({ ...(await readPage(after, limit)), account: "account-b", headSeq: 9 });
    await expect(checkNewDevices(ACCOUNT, OWN, stranger)).rejects.toThrow("다른 계정");
    log.push({ deviceKey: "thief", event: downloaded });
    await check();
    expect(waiting()).toEqual(["thief"]);
  });

  test("이 기기가 저장을 쓴 기록이 없으면 알리지 않고, 기록이 되돌아가도 쓰기 전 내려받기는 알리지 않는다", async () => {
    log = [{ deviceKey: "phone", event: downloaded }];
    await check();
    expect(waiting()).toEqual([]);
    log.push({ deviceKey: OWN, event: enabled }, { deviceKey: OWN, event: downloaded });
    await check();
    log.pop();
    await check();
    expect(waiting()).toEqual([]);
  });

  test("기기 종류를 모르면 알 수 없음으로 보인다", () => {
    expect(deviceText({ os: "windows", app: "chrome" })).toBe("Windows · Chrome");
    expect(deviceText({ os: "ios", app: "other" })).toBe("iOS");
    expect(deviceText({ os: "other", app: "other" })).toBe("알 수 없음");
    expect(deviceText(null)).toBe("알 수 없음");
  });
});
