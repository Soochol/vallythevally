import { afterEach, describe, expect, test, vi } from "vitest";
import { useServerClock } from "../api/serverClock";
import type { DeviceSigner } from "../feed/ticket";
import { deleteBlob, deleteSigningInput, fetchBlob, putBlob, putSigningInput, readSigningInput, resetSyncBlob, VaultSyncError, vaultSyncProblemText } from "./sync";

const BLOB = { format: 1, version: 2, kdf: { kind: "pbkdf2_sha256" as const, iterations: 600_000 }, salt: "AAAAAAAAAAAAAAAAAAAAAA", iv: "AAAAAAAAAAAAAAAA", ciphertext: "eA" };
const signer: DeviceSigner = { publicKey: async () => new Uint8Array(65), sign: async () => new Uint8Array(64) };

describe("키 암호화 서버 저장 요청", () => {
  test("서명 입력이 서버(contract vault_blob 시험)와 같은 벡터다", async () => {
    expect(await putSigningInput(1, BLOB, 7)).toBe("tikk-vault-blob-v1\nput\n1\n2\n1\npbkdf2-sha256:i=600000\nAAAAAAAAAAAAAAAAAAAAAA\nAAAAAAAAAAAAAAAA\ntu14E33USzgoR6LsqWvoz6XG1eoW2hCHXGU81diGeOE\n7");
    expect(deleteSigningInput(3, 9)).toBe("tikk-vault-blob-v1\ndelete\n3\n9");
    expect(readSigningInput(5)).toBe("tikk-vault-blob-v1\nget\n5");
  });

  test("판이 다르면 최신 묶음을 돌려주고, 묶음이 없으면 null이며, 재전송 거절은 서명 시각을 올려 다시 보낸다", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const replies = [
      new Response(JSON.stringify({ code: "replayed_signature" }), { status: 409 }),
      new Response(JSON.stringify({ code: "version_conflict", latestVersion: BLOB.version }), { status: 409 }),
      new Response(null, { status: 404 }),
    ];
    const fetcher = (async (url: string, init: RequestInit) => (sent.push({ url, init }), replies.shift()!)) as unknown as typeof fetch;
    expect(await putBlob(signer, 0, { ...BLOB, version: 1 }, fetcher, () => 100)).toEqual({ ok: false, latestVersion: BLOB.version });
    expect(sent.map((call) => JSON.parse(String(call.init.body)).signedAtMs)).toEqual([100, 101]);
    expect(await fetchBlob(signer, fetcher, () => 200)).toBeNull();
    expect(sent[2]!.init.headers).toMatchObject({ "x-tikk-signed-at": "200" });
    expect(JSON.stringify(sent.map((call) => call.init.body ?? ""))).not.toMatch(/password/i);
  });

  test("계정이 바뀌었다는 409는 판 충돌이 아니고 저장·삭제·초기화가 모두 실패한다", async () => {
    const fetcher = (async () => new Response(JSON.stringify({ code: "account_changed" }), { status: 409 })) as unknown as typeof fetch;
    const refused = { status: 409, code: "account_changed" };
    await expect(putBlob(signer, 0, { ...BLOB, version: 1 }, fetcher, () => 100)).rejects.toMatchObject(refused);
    await expect(deleteBlob(signer, 1, fetcher, () => 100)).rejects.toMatchObject(refused);
    await expect(resetSyncBlob(signer, 1, fetcher, () => 100)).rejects.toMatchObject(refused);
    expect(vaultSyncProblemText(new VaultSyncError(409, "account_changed"))).toBe("다른 계정으로 로그인되어 있습니다.");
  });

  test("429 응답은 서버 원문 대신 code로 안내 문구를 고르고 실패 JSON을 한 번만 파싱한다", async () => {
    const countedReply = (code: string, message: string) => {
      let jsonCalls = 0;
      const response = new Response(JSON.stringify({ code, message }), { status: 429 });
      const original = response.json.bind(response);
      response.json = () => {
        jsonCalls += 1;
        return original();
      };
      return { fetcher: (async () => response) as unknown as typeof fetch, calls: () => jsonCalls };
    };
    const put = countedReply("rate_limited", "raw server internal detail");
    const putError = await putBlob(signer, 0, { ...BLOB, version: 1 }, put.fetcher, () => 100).catch((error: unknown) => error);
    expect(vaultSyncProblemText(putError)).toBe("요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.");
    expect(put.calls()).toBe(1);

    const del = countedReply("rate_limited", "raw server internal detail");
    const deleteError = await deleteBlob(signer, 1, del.fetcher, () => 100).catch((error: unknown) => error);
    expect(vaultSyncProblemText(deleteError)).toBe("요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.");
    expect(del.calls()).toBe(1);

    const get = countedReply("vault_reads_exhausted", "raw server internal detail");
    const getError = await fetchBlob(signer, get.fetcher, () => 100).catch((error: unknown) => error);
    expect(vaultSyncProblemText(getError)).toBe("금고 묶음 내려받기가 한 시간 한도를 넘었습니다.");
    expect(get.calls()).toBe(1);

    const bare429 = await putBlob(signer, 0, { ...BLOB, version: 1 }, (async () => new Response("", { status: 429 })) as unknown as typeof fetch, () => 100).catch((error: unknown) => error);
    expect(vaultSyncProblemText(bare429)).toBe("요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.");
  });

  test("fetchBlob은 retryAt이 있는 429·503을 재시도하고 3번 연속이면 VaultSyncError를 던진다", async () => {
    const nowMs = 1_800_000_000_000;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: nowMs });
    vi.spyOn(Math, "random").mockReturnValue(0);
    useServerClock.setState({ serverTimeOrigin: null });
    try {
      let calls = 0;
      const view = { blob: BLOB, updatedAtMs: 5 };
      const retryFetcher = vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return Response.json(
            { code: "rate_limited", retryAt: Math.floor(Date.now() / 1000) + 1 },
            { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
          );
        }
        return Response.json(view);
      });
      const pending = fetchBlob(signer, retryFetcher as unknown as typeof fetch, () => Date.now());
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(pending).resolves.toEqual(view);
      expect(calls).toBe(2);
      expect(useServerClock.getState().serverTimeOrigin).not.toBeNull();

      let failCalls = 0;
      const failFetcher = vi.fn(async () => {
        failCalls += 1;
        return Response.json(
          { code: "rate_limited", retryAt: Math.floor(Date.now() / 1000) + 1 },
          { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
        );
      });
      const failing = fetchBlob(signer, failFetcher as unknown as typeof fetch, () => Date.now());
      const caught = failing.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(5_000);
      const err = await caught;
      expect(err).toBeInstanceOf(VaultSyncError);
      expect(err).toMatchObject({ status: 429, code: "rate_limited" });
      expect(failCalls).toBe(3);

      let netCalls = 0;
      const netError = new TypeError("offline");
      const netFetcher = vi.fn(async () => {
        netCalls += 1;
        throw netError;
      });
      const netPending = fetchBlob(signer, netFetcher as unknown as typeof fetch, () => Date.now());
      const netCaught = netPending.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await netCaught).toBe(netError);
      expect(netCalls).toBe(3);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      useServerClock.setState({ serverTimeOrigin: null });
    }
  });
});

describe("서버 저장 버전과 다른 기기 알림", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("판 번호는 계정마다 따로 남고 예전 공용 키는 지운다", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key) });
    const { rememberVersion, rememberedVersion } = await import("./sync");
    localStorage.setItem("tikk.vault-sync.version", "9");
    rememberVersion("account-a", 3);
    expect(rememberedVersion("account-a")).toBe(3);
    expect(rememberedVersion("account-b")).toBeNull();
    expect(localStorage.getItem("tikk.vault-sync.version")).toBeNull();
    rememberVersion("account-a", null);
    expect(rememberedVersion("account-a")).toBeNull();
  });

  test("다른 기기 내려받기는 감사 기록의 마지막 쪽부터 거슬러 처음까지 찾는다", async () => {
    const { otherDeviceDownload } = await import("./VaultSyncControls");
    const { MAX_AUDIT_PAGE } = await import("./audit");
    const { deviceKeyFingerprint } = await import("../orders/signing");
    const own = await deviceKeyFingerprint(new Uint8Array(65));
    const asked: (number | null)[] = [];
    const entry = (seq: number, deviceKey: string) => ({ seq, prevHash: "", hash: "", entry: JSON.stringify({ seq, atMs: seq, deviceKey, event: { type: "vault_sync", action: "downloaded" } }) });
    const page = async (after: number | null, limit: number) => {
      asked.push(after);
      if (limit === 1) return { account: "account-a", records: [entry(1200, own)], cursor: 1200, more: false, headSeq: 1200, headHash: "" };
      const from = after ?? 0;
      const records = [entry(300, "other-device"), entry(1150, own)].filter((record) => record.seq > from && record.seq <= from + limit);
      return { account: "account-a", records, cursor: from + limit, more: from + limit < 1200, headSeq: 1200, headHash: "" };
    };
    const found = await otherDeviceDownload(signer, page);
    expect(asked).toEqual([null, 1200 - MAX_AUDIT_PAGE, 1200 - 2 * MAX_AUDIT_PAGE]);
    expect(found?.seq).toBe(300);
    expect(await otherDeviceDownload(signer, async (after, limit) => (limit === 1 ? { account: "account-a", records: [], cursor: 0, more: false, headSeq: 900, headHash: "" } : { account: "account-a", records: [entry(Math.min(900, (after ?? 0) + limit), own)], cursor: 0, more: false, headSeq: 900, headHash: "" }))).toBeNull();
  }, 15_000);
});
