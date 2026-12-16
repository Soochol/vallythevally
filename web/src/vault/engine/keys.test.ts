import { describe, expect, test } from "vitest";
import { toBase64url } from "../bytes";
import { keyFingerprint, type StoredKey } from "../store";
import { connectsDirect, engineKeySet, parseVaultBroadcast, setEngineKeyDisabled } from "./keys";

const kiwoom: StoredKey = { broker: "kiwoom", label: "키움 1", appKey: "SYNTH-APPKEY-1", appSecret: "SYNTH-SECRET-1" };
const kiwoomTwo: StoredKey = { broker: "kiwoom", label: "키움 2", appKey: "SYNTH-APPKEY-2", appSecret: "SYNTH-SECRET-2" };
const kis: StoredKey = { broker: "kis", label: "한투 1", appKey: "SYNTH-APPKEY-3", appSecret: "SYNTH-SECRET-3", accountNo: "12345678-01" };

function source(keys: StoredKey[], disabled: string[] = []) {
  let current = disabled;
  return {
    keys: () => Promise.resolve(keys),
    engineDisabledKeys: () => Promise.resolve(current),
    saveEngineDisabledKeys: (next: readonly string[]) => {
      current = [...next];
      return Promise.resolve();
    },
    saved: () => current,
  };
}

describe("엔진에 먹일 키", () => {
  test("웹에서 직결하는 증권사 키만 지문과 함께 고른다", async () => {
    expect(connectsDirect(kiwoom)).toBe(true);
    expect(connectsDirect(kis)).toBe(false);
    const set = await engineKeySet(source([kiwoom, kis, kiwoomTwo]));
    const first = toBase64url(await keyFingerprint(kiwoom));
    expect(set.listing).toEqual([
      { id: first, broker: "kiwoom", alias: "키움 1", disabled: false },
      { id: toBase64url(await keyFingerprint(kiwoomTwo)), broker: "kiwoom", alias: "키움 2", disabled: false },
    ]);
    expect(set.workerKeys.map((key) => key.key.appKey)).toEqual(["SYNTH-APPKEY-1", "SYNTH-APPKEY-2"]);
    expect(set.appOnlyAccounts).toEqual([{ id: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), broker: "kis", brokerAccount: "12345678-01", alias: "한투 1" }]);
    const withoutAccount = await engineKeySet(source([{ ...kis, accountNo: undefined }]));
    expect(withoutAccount.appOnlyAccounts).toEqual([{ id: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), broker: "kis", brokerAccount: null, alias: "한투 1" }]);
    expect(JSON.stringify(set.listing)).not.toContain("SYNTH-");
    expect(JSON.stringify(set.appOnlyAccounts)).not.toContain("SYNTH-");
  });

  test("이 기기에서 쓰지 않기로 한 키는 disabled로 표시하고, 설정은 지문 목록으로만 저장한다", async () => {
    const first = toBase64url(await keyFingerprint(kiwoom));
    const store = source([kiwoom, kiwoomTwo]);
    await setEngineKeyDisabled(store, first, true);
    expect(store.saved()).toEqual([first]);
    expect((await engineKeySet(store)).workerKeys.map((key) => key.disabled)).toEqual([true, false]);
    await setEngineKeyDisabled(store, first, false);
    expect(store.saved()).toEqual([]);
  });

  test("다른 탭의 금고 방송 메시지를 종류별로 파싱하고 깨진 모양은 버린다", () => {
    expect(parseVaultBroadcast({ type: "changed", reason: "key_saved", account: "acct-A" })).toEqual({ type: "changed", reason: "key_saved", account: "acct-A" });
    expect(parseVaultBroadcast({ type: "changed", reason: "key_removed", account: "acct-A" })).toEqual({ type: "changed", reason: "key_removed", account: "acct-A" });
    expect(parseVaultBroadcast({ type: "account", account: "acct-B" })).toEqual({ type: "account", account: "acct-B" });
    expect(parseVaultBroadcast({ type: "account", account: null })).toEqual({ type: "account", account: null });
    expect(parseVaultBroadcast({ type: "lock" })).toEqual({ type: "lock" });
    expect(parseVaultBroadcast({ type: "changed", reason: "key_saved", account: "" })).toBeNull();
    expect(parseVaultBroadcast({ type: "changed", reason: "other", account: "acct-A" })).toBeNull();
    expect(parseVaultBroadcast({ type: "account", account: "  " })).toBeNull();
    expect(parseVaultBroadcast("key_saved")).toBeNull();
    expect(parseVaultBroadcast("lock")).toBeNull();
    expect(parseVaultBroadcast(null)).toBeNull();
  });
});
