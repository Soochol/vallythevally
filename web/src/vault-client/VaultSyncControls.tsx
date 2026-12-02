import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { AuditEntry } from "../api/generated/contract/AuditEntry";
import type { AuditPage } from "../api/generated/contract/AuditPage";
import type { DeviceSigner } from "../feed/ticket";
import { readSession } from "../public-mode/session";
import { deviceKeyFingerprint } from "../gateway/signing";
import type { VaultStatus } from "../vault/protocol";
import type { VaultClient } from "./client";
import { FAILURE_TEXT } from "./KeyConnectPanel";
import { deleteBlob, fetchBlob, putBlob, rememberedVersion, rememberVersion, VaultSyncError } from "./sync";

export const VAULT_SYNC_AUDIT_KEY = ["vault-sync", "downloads"] as const;
const VAULT_SYNC_SESSION_KEY = ["vault-sync", "session"] as const;
export const MAX_AUDIT_PAGE = 500;

const timeText = (ms: number) => new Date(ms).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });

async function auditPage(after: number | null, limit: number): Promise<AuditPage | null> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (after !== null) query.set("after", String(after));
  const response = await fetch(`/v1/audit?${query}`, { credentials: "include" });
  return response.ok ? ((await response.json()) as AuditPage) : null;
}

export async function otherDeviceDownload(signer: DeviceSigner, page: (after: number | null, limit: number) => Promise<AuditPage | null> = auditPage): Promise<AuditEntry | null> {
  const head = await page(null, 1);
  if (head === null) return null;
  const latest = await page(Math.max(0, head.headSeq - MAX_AUDIT_PAGE), MAX_AUDIT_PAGE);
  if (latest === null) return null;
  const own = await deviceKeyFingerprint(new Uint8Array(await signer.publicKey()));
  const downloads = latest.records
    .map((record) => JSON.parse(record.entry) as AuditEntry)
    .filter((entry) => entry.event.type === "vault_sync" && entry.event.action === "downloaded" && entry.deviceKey !== undefined && entry.deviceKey !== own);
  return downloads.at(-1) ?? null;
}

function problemText(error: unknown): string {
  if (error instanceof VaultSyncError && error.status === 429) return "내려받기가 한 시간 한도를 넘었습니다. 잠시 뒤 다시 하세요.";
  if (error instanceof VaultSyncError && error.status === 401) return "로그인 상태를 확인하지 못했습니다.";
  return "금고 동기화 요청이 실패했습니다.";
}

export function VaultSyncControls({ client, signer, ready, onStatus }: { client: VaultClient; signer: DeviceSigner; ready: boolean; onStatus: (status: VaultStatus) => void }) {
  const session = useQuery({ queryKey: VAULT_SYNC_SESSION_KEY, queryFn: () => readSession(), retry: false });
  const account = session.data?.state === "signed_in" && session.data.accountId !== "" ? session.data.accountId : null;
  const [version, setVersion] = useState<number | null>(null);
  useEffect(() => setVersion(account === null ? null : rememberedVersion(account)), [account]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const download = useQuery({ queryKey: VAULT_SYNC_AUDIT_KEY, queryFn: () => otherDeviceDownload(signer), retry: false, enabled: version !== null });

  const remember = (next: number | null) => {
    if (account !== null) rememberVersion(account, next);
    setVersion(next);
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    setNote(null);
    try {
      await work();
    } catch (error) {
      setProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  };

  const upload = () =>
    run(async () => {
      const readVersion = version ?? 0;
      const reply = await client.request({ type: "sync_seal", version: readVersion + 1 });
      if (reply.type === "failed") return setProblem(FAILURE_TEXT[reply.code]);
      if (reply.type !== "sync_sealed") return setProblem(FAILURE_TEXT.unsupported);
      const written = await putBlob(signer, readVersion, reply.blob);
      if (!written.ok) {
        remember(written.latest?.blob.version ?? null);
        return setProblem("다른 기기가 먼저 올렸습니다. 다시 누르면 그 판 위에 올립니다.");
      }
      remember(reply.blob.version);
      setNote("암호화한 키 목록을 올렸습니다.");
    });

  const restore = () =>
    run(async () => {
      const view = await fetchBlob(signer);
      if (view === null) return setProblem("올려 둔 금고 묶음이 없습니다.");
      const reply = await client.request({ type: "sync_open", blob: view.blob });
      onStatus(reply.status);
      if (reply.type === "failed") return setProblem(FAILURE_TEXT[reply.code]);
      remember(view.blob.version);
      setNote("이 기기 금고에 키를 되살렸습니다.");
    });

  const turnOff = () =>
    run(async () => {
      let written = await deleteBlob(signer, version ?? 0);
      if (!written.ok && written.latest !== null) written = await deleteBlob(signer, written.latest.blob.version);
      if (!written.ok && written.latest !== null) return setProblem("다른 기기가 막 올려서 지우지 못했습니다. 다시 눌러 주세요.");
      remember(null);
      setNote("동기화를 껐습니다. 서버의 암호문을 지웠습니다.");
    });

  const other = download.data ?? null;
  return (
    <section className="flex flex-col gap-2 rounded-m border border-line p-3" data-testid="vault-sync" aria-label="금고 동기화">
      <h3 className="text-m font-semibold">금고 동기화</h3>
      <p className="text-s text-text-3">기본은 꺼짐입니다. 켜면 금고가 비밀번호로 암호화한 키 목록만 서버에 둡니다. 비밀번호는 금고 창에서만 넣습니다.</p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-primary" disabled={busy || !ready} onClick={() => void upload()}>
          {version === null ? "동기화 켜기" : "다시 올리기"}
        </button>
        <button type="button" className="btn" disabled={busy || !ready} onClick={() => void restore()}>
          이 기기로 되살리기
        </button>
        {version !== null ? (
          <button type="button" className="btn" disabled={busy} onClick={() => void turnOff()}>
            동기화 끄기
          </button>
        ) : null}
        <span role="status" data-testid="vault-sync-status">
          {version === null ? "꺼짐" : `켜짐 · ${version}판`}
        </span>
      </div>
      {other ? (
        <p className="text-s text-warning" data-testid="vault-sync-other-device">
          다른 기기가 {timeText(other.atMs)}에 금고 묶음을 내려받았습니다.
        </p>
      ) : null}
      {note ? <p className="text-s text-text-2">{note}</p> : null}
      {problem ? (
        <p role="alert" className="text-s text-danger">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
