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
import { fetchBlob, putBlob, rememberedVersion, rememberVersion, resetSyncBlob, VaultSyncError } from "./sync";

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

function problemText(error: unknown): string {
  if (error instanceof VaultSyncError && error.status === 429) return "내려받기가 한 시간 한도를 넘었습니다. 잠시 뒤 다시 하세요.";
  if (error instanceof VaultSyncError && error.status === 401) return "로그인 상태를 확인하지 못했습니다.";
  return "금고 동기화 요청이 실패했습니다.";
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

  useEffect(() => {
    setVersion(account === null ? null : rememberedVersion(account));
    setNote(null);
    setProblem(null);
    setOfferReset(false);
    setResetOpen(false);
  }, [account]);

  const downloadKey = [...VAULT_SYNC_AUDIT_KEY, account] as const;
  const download = useQuery({ queryKey: downloadKey, queryFn: () => otherDeviceDownload(signer), retry: false, enabled: account !== null && version !== null });

  const current = useRef(account);
  current.current = account;
  const remember = (owner: string, next: number | null) => {
    rememberVersion(owner, next);
    if (current.current === owner) setVersion(next);
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    setNote(null);
    setOfferReset(false);
    try {
      await work();
    } catch (error) {
      setProblem(problemText(error));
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
        return setProblem("다른 기기가 먼저 올렸습니다. 다시 누르면 그 판 위에 올립니다.");
      }
      remember(owner, reply.blob.version);
      setNote("암호화한 키 목록을 올렸습니다.");
    });

  const restore = (owner: string) =>
    run(async () => {
      const view = await fetchBlob(signer);
      if (view === null) return setProblem("올려 둔 금고 묶음이 없습니다.");
      const reply = await client.request({ type: "sync_open", blob: view.blob });
      onStatus(reply.status);
      if (reply.type === "failed") {
        if (reply.code === "reset_requested") {
          setResetOpen(true);
          return;
        }
        if (reply.code === "wrong_password") setOfferReset(true);
        return setProblem(FAILURE_TEXT[reply.code]);
      }
      remember(owner, view.blob.version);
      setNote("이 기기 금고에 키를 되살렸습니다.");
    });

  const turnOff = (owner: string, resetMessage = false) =>
    run(async () => {
      const written = await resetSyncBlob(signer, version);
      if (!written.ok && written.latestVersion !== null) {
        remember(owner, written.latestVersion);
        return setProblem("다른 기기가 막 올려서 지우지 못했습니다. 다시 눌러 주세요.");
      }
      remember(owner, null);
      queryClient.removeQueries({ queryKey: [...VAULT_SYNC_AUDIT_KEY, owner] });
      setResetOpen(false);
      setNote(
        resetMessage
          ? "동기화 금고를 초기화했습니다. 키를 다시 넣고 원하면 새 비밀번호로 동기화를 켜세요."
          : "동기화를 껐습니다. 서버의 암호문을 지웠습니다.",
      );
    });

  const other = version !== null ? (download.data ?? null) : null;
  const actionable = account !== null && !busy;
  return (
    <section className="flex flex-col gap-2 rounded-m border border-line p-3" data-testid="vault-sync" aria-label="금고 동기화">
      <h3 className="text-m font-semibold">금고 동기화</h3>
      <p className="text-s text-text-3">
        기본은 꺼짐입니다. 켜면 금고가 비밀번호로 암호화한 키 목록만 서버에 둡니다. 비밀번호를 잊으면 서버에서도 복구할 수 없으며, 금고를 초기화하고 증권사 키를 다시 입력해야 합니다.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-primary" disabled={!actionable || !ready} onClick={() => account !== null && void upload(account)}>
          {version === null ? "동기화 켜기" : "다시 올리기"}
        </button>
        <button type="button" className="btn" disabled={!actionable || !ready} onClick={() => account !== null && void restore(account)}>
          이 기기로 되살리기
        </button>
        {version !== null ? (
          <button type="button" className="btn" disabled={!actionable} onClick={() => account !== null && void turnOff(account)}>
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
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-s text-danger">
            {problem}
          </p>
          {offerReset && account !== null && (
            <button type="button" className="btn btn-sm" onClick={() => setResetOpen(true)}>
              동기화 금고 초기화(재등록)
            </button>
          )}
        </div>
      ) : null}
      <SyncResetDialog
        open={resetOpen}
        busy={busy}
        onCancel={() => setResetOpen(false)}
        onConfirm={() => account !== null && void turnOff(account, true)}
      />
    </section>
  );
}
