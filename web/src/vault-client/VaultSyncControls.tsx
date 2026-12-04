import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { AuditEntry } from "../api/generated/contract/AuditEntry";
import type { AuditPage } from "../api/generated/contract/AuditPage";
import type { DeviceSigner } from "../feed/ticket";
import { deviceKeyFingerprint } from "../gateway/signing";
import { readSession } from "../public-mode/session";
import { useAccountStore } from "../stores/account";
import type { VaultStatus } from "../vault/protocol";
import type { VaultClient } from "./client";
import { FAILURE_TEXT } from "./KeyConnectPanel";
import { SyncResetDialog } from "./SyncResetDialog";
import { fetchBlob, putBlob, rememberedVersion, rememberVersion, resetSyncBlob, VAULT_SYNC_AUDIT_KEY, vaultSyncProblemText } from "./sync";

export { VAULT_SYNC_AUDIT_KEY };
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
  const own = await deviceKeyFingerprint(new Uint8Array(await signer.publicKey()));
  let cursor = head.headSeq;
  while (cursor > 0) {
    const after = Math.max(0, cursor - MAX_AUDIT_PAGE);
    const chunk = await page(after, cursor - after);
    if (chunk === null) return null;
    const found = chunk.records
      .filter((record) => record.seq > after && record.seq <= cursor)
      .map((record) => JSON.parse(record.entry) as AuditEntry)
      .filter((entry) => entry.event.type === "vault_sync" && entry.event.action === "downloaded" && entry.deviceKey !== undefined && entry.deviceKey !== own)
      .at(-1);
    if (found) return found;
    cursor = after;
  }
  return null;
}

export function VaultSyncControls({ client, signer, ready, onStatus }: { client: VaultClient; signer: DeviceSigner; ready: boolean; onStatus: (status: VaultStatus) => void }) {
  const status = useAccountStore((state) => state.status);
  const identity = status === null ? "unknown" : status.state === "signed_in" ? `${status.provider}:${status.accountId}:${status.signedInAt}` : status.state;
  const session = useQuery({ queryKey: [...VAULT_SYNC_SESSION_KEY, identity], queryFn: () => readSession(), retry: false, staleTime: 0, gcTime: 0 });
  const account = session.data?.state === "signed_in" && session.data.accountId !== "" ? session.data.accountId : null;
  const queryClient = useQueryClient();
  const [version, setVersion] = useState<number | null>(() => (account === null ? null : rememberedVersion(account)));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [offerReset, setOfferReset] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  useEffect(() => {
    setVersion(account === null ? null : rememberedVersion(account));
    setNote(null);
    setProblem(null);
    setOfferReset(false);
    setResetOpen(false);
    setResetError(null);
  }, [account]);

  const downloadKey = [...VAULT_SYNC_AUDIT_KEY, account] as const;
  const download = useQuery({ queryKey: downloadKey, queryFn: () => otherDeviceDownload(signer), retry: false, enabled: account !== null && version !== null });

  const current = useRef(account);
  current.current = account;
  const remember = (owner: string, next: number | null) => {
    rememberVersion(owner, next);
    if (current.current === owner) setVersion(next);
  };

  const run = async (work: () => Promise<void>, onError: (message: string) => void = setProblem) => {
    setBusy(true);
    setProblem(null);
    setNote(null);
    setOfferReset(false);
    try {
      await work();
    } catch (error) {
      onError(vaultSyncProblemText(error));
    } finally {
      setBusy(false);
    }
  };

  const upload = (owner: string) =>
    run(async () => {
      const readVersion = version ?? 0;
      const reply = await client.request({ type: "sync_seal", version: readVersion + 1 });
      if (reply.type === "failed") return setProblem(FAILURE_TEXT[reply.code]);
      if (reply.type !== "sync_sealed") return setProblem(FAILURE_TEXT.unsupported);
      const written = await putBlob(signer, readVersion, reply.blob);
      if (!written.ok) {
        remember(owner, written.latest?.blob.version ?? null);
        return setProblem("다른 기기가 먼저 저장했습니다. 다시 누르면 그 버전 위에 저장합니다.");
      }
      remember(owner, reply.blob.version);
      setNote("암호화한 키를 서버에 저장했습니다.");
    });

  const restore = (owner: string) =>
    run(async () => {
      const view = await fetchBlob(signer);
      if (view === null) return setProblem("서버에 저장된 키가 없습니다.");
      const reply = await client.request({ type: "sync_open", blob: view.blob });
      onStatus(reply.status);
      if (reply.type === "failed") {
        if (reply.code === "reset_requested") {
          setResetError(null);
          setResetOpen(true);
          return;
        }
        if (reply.code === "wrong_password") setOfferReset(true);
        return setProblem(FAILURE_TEXT[reply.code]);
      }
      remember(owner, view.blob.version);
      setNote("저장된 키를 이 기기로 불러왔습니다.");
    });

  const turnOff = (owner: string, resetMessage = false) => {
    if (resetMessage) setResetError(null);
    return run(
      async () => {
        const written = await resetSyncBlob(signer, version);
        if (!written.ok && written.latestVersion !== null) {
          remember(owner, written.latestVersion);
          const message = "다른 기기가 방금 저장해 삭제하지 못했습니다. 다시 눌러 주세요.";
          if (resetMessage) setResetError(message);
          else setProblem(message);
          return;
        }
        remember(owner, null);
        queryClient.removeQueries({ queryKey: [...VAULT_SYNC_AUDIT_KEY, owner] });
        setResetError(null);
        setResetOpen(false);
        setNote(
          resetMessage
            ? "서버 저장을 초기화했습니다. 키를 다시 넣고 원하면 새 비밀번호로 다시 저장하세요."
            : "서버 저장을 삭제했습니다.",
        );
      },
      resetMessage ? setResetError : setProblem,
    );
  };

  const other = version !== null ? (download.data ?? null) : null;
  const actionable = account !== null && !busy;
  return (
    <section className="flex flex-col gap-2 rounded-m border border-line p-3" data-testid="vault-sync" aria-label="키 암호화 서버 저장">
      <h3 className="text-m font-semibold">키 암호화 서버 저장</h3>
      <p className="text-s text-text-2">
        다른 기기에서도 증권사 키를 다시 입력하지 않고 불러올 수 있습니다.
      </p>
      <p className="text-s text-text-3">
        설정한 비밀번호로 내 브라우저에서 암호화해 저장하므로 서버는 키를 볼 수 없으며, 비밀번호를 잊으면 복구할 수 없어 초기화 후 다시 등록해야 합니다.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-primary" disabled={!actionable || !ready} onClick={() => account !== null && void upload(account)}>
          {version === null ? "서버에 저장" : "다시 저장"}
        </button>
        <button type="button" className="btn" disabled={!actionable || !ready} onClick={() => account !== null && void restore(account)}>
          {version === null ? "저장된 키 불러오기" : "이 기기로 불러오기"}
        </button>
        {version !== null ? (
          <button type="button" className="btn" disabled={!actionable} onClick={() => account !== null && void turnOff(account)}>
            서버 저장 삭제
          </button>
        ) : null}
        <span role="status" data-testid="vault-sync-status">
          {version === null ? "미사용" : `저장됨 · v${version}`}
        </span>
      </div>
      {other ? (
        <p className="text-s text-warning" data-testid="vault-sync-other-device">
          다른 기기가 {timeText(other.atMs)}에 암호화된 키를 불러왔습니다.
        </p>
      ) : null}
      {note ? <p className="text-s text-text-2">{note}</p> : null}
      {problem ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-s text-danger">
            {problem}
          </p>
          {offerReset && account !== null && (
            <button type="button" className="btn btn-sm" onClick={() => { setResetError(null); setResetOpen(true); }}>
              서버 저장 초기화(재등록)
            </button>
          )}
        </div>
      ) : null}
      <SyncResetDialog
        open={resetOpen}
        busy={busy}
        error={resetError}
        onCancel={() => {
          setResetError(null);
          setResetOpen(false);
        }}
        onConfirm={() => account !== null && void turnOff(account, true)}
      />
    </section>
  );
}
