import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { AuditEntry } from "../api/generated/contract/AuditEntry";
import type { AuditPage } from "../api/generated/contract/AuditPage";
import { isDesktopApp } from "../shell";
import type { DeviceSigner } from "../feed/ticket";
import { deviceKeyFingerprint } from "../orders/signing";
import { readSession } from "../session/session";
import { useAccountStore } from "../stores/account";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { Icon } from "../ui/icons";
import "./broker-figures.css";
import type { VaultStatus } from "../vault/protocol";
import type { VaultClient } from "./client";
import { LANE_APP_LABEL, LANE_BROWSER_LABEL } from "./directFeedCopy";
import { FAILURE_TEXT } from "./failures";
import { SyncResetDialog } from "./SyncResetDialog";
import { fetchBlob, hasStrongPassword, putBlob, rememberedVersion, rememberStrongPassword, rememberVersion, resetSyncBlob, VAULT_SYNC_AUDIT_KEY, vaultSyncProblemText } from "./sync";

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
  const session = useQuery({ queryKey: [...VAULT_SYNC_SESSION_KEY, identity], queryFn: () => readSession(), staleTime: 0, gcTime: 0 });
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
      rememberStrongPassword(owner, reply.blob.version);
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
      if (reply.type === "result" && reply.strongPassword === true) rememberStrongPassword(owner, view.blob.version);
      remember(owner, view.blob.version);
      setNote("저장된 키를 이 기기로 불러왔습니다.");
    });

  const resetServerSave = (owner: string) => {
    setResetError(null);
    return run(async () => {
      const written = await resetSyncBlob(signer, version);
      if (!written.ok && written.latestVersion !== null) {
        remember(owner, written.latestVersion);
        setResetError("다른 기기가 방금 저장해 초기화하지 못했습니다. 다시 눌러 주세요.");
        return;
      }
      remember(owner, null);
      queryClient.removeQueries({ queryKey: [...VAULT_SYNC_AUDIT_KEY, owner] });
      setResetError(null);
      setResetOpen(false);
      setNote("서버 저장을 초기화했습니다. 키를 다시 넣고 원하면 새 비밀번호로 다시 저장하세요.");
    }, setResetError);
  };

  const other = version !== null ? (download.data ?? null) : null;
  const actionable = account !== null && !busy;
  const saved = version !== null;
  const passwordUnproven = account !== null && version !== null && !hasStrongPassword(account, version);
  const keyCount = useKeyPresenceStore((state) => state.keys.length + state.appOnlyAccounts.length);
  const openReset = () => {
    setResetError(null);
    setResetOpen(true);
  };
  return (
    <section className="bk-stack" data-testid="vault-sync" aria-label="키 암호화 서버 저장">
      <div className="bk-fig bk-flow" aria-hidden="true">
        <FlowNode icon={<Icon size={22}><rect x="3" y="4.5" width="18" height="12" rx="1.5" /><path d="M9 20h6M12 16.5V20" /></Icon>} title={isDesktopApp() ? LANE_APP_LABEL : LANE_BROWSER_LABEL} sub={`키 ${keyCount}개`} />
        <i className="bk-line bk-flow-line" data-linked={saved ? "" : undefined} />
        <FlowNode icon={<Icon size={22}><rect x="5" y="11" width="14" height="9" rx="1" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></Icon>} title="서버" sub={saved ? "암호화된 채로 저장됨" : "저장 기록 없음"} off={!saved} />
        <i className="bk-line bk-flow-line" data-linked={saved ? "" : undefined} />
        <FlowNode icon={<Icon size={22}><rect x="2.5" y="5" width="13" height="10" rx="1.5" /><path d="M6 19h6" /><rect x="16.5" y="9" width="5" height="10" rx="1" /></Icon>} title="다른 기기" sub={saved ? "비밀번호로 불러옴" : "저장하면 불러올 수 있음"} off={!saved} />
      </div>
      <div className="bk-rows">
        <div className="bk-row">
          <span className="bk-row-text">
            <b>이 기기의 키 저장</b>
            <small>비밀번호를 정하면 이 브라우저에서 암호화해 올립니다</small>
          </span>
          <span className="bk-row-value">
            <span role="status" data-testid="vault-sync-status">
              {saved ? `저장됨 · v${version}` : "미사용"}
            </span>
            <button type="button" className={saved ? "btn" : "btn-primary"} disabled={!actionable || !ready} onClick={() => account !== null && void upload(account)}>
              {saved ? "다시 저장" : "서버에 저장"}
            </button>
          </span>
        </div>
        <div className="bk-row">
          <span className="bk-row-text">
            <b>이 기기로 불러오기</b>
            <small>다른 기기에서 저장한 키를 같은 비밀번호로 풉니다</small>
          </span>
          <span className="bk-row-value">
            <button type="button" className="btn" disabled={!actionable || !ready} onClick={() => account !== null && void restore(account)}>
              불러오기
            </button>
          </span>
        </div>
        {saved && (
          <div className="bk-row">
            <span className="bk-row-text">
              <b>서버 저장 초기화</b>
              <small>모든 기기에서 불러올 수 없게 됩니다</small>
            </span>
            <span className="bk-row-value">
              <button type="button" className="btn-ghost" disabled={!actionable} onClick={openReset}>
                초기화…
              </button>
            </span>
          </div>
        )}
      </div>
      {other ? (
        <p className="text-s text-warning" data-testid="vault-sync-other-device">
          다른 기기가 {timeText(other.atMs)}에 암호화된 키를 불러왔습니다.
        </p>
      ) : null}
      {passwordUnproven ? (
        <p className="text-s text-warning">서버에 저장한 키의 비밀번호가 약할 수 있습니다. ‘다시 저장’을 눌러 추천 비밀번호로 바꾸세요.</p>
      ) : null}
      {note ? <p className="text-s text-text-2">{note}</p> : null}
      {problem ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-s text-danger">
            {problem}
          </p>
          {offerReset && account !== null && (
            <button type="button" className="btn btn-sm" onClick={openReset}>
              서버 저장 초기화(재등록)
            </button>
          )}
        </div>
      ) : null}
      <p className="bk-note">서버는 키를 볼 수 없습니다. 비밀번호를 잊으면 되찾을 수 없어 초기화하고 다시 등록해야 합니다</p>
      <SyncResetDialog
        open={resetOpen}
        busy={busy}
        error={resetError}
        onCancel={() => {
          setResetError(null);
          setResetOpen(false);
        }}
        onConfirm={() => account !== null && void resetServerSave(account)}
      />
    </section>
  );
}

function FlowNode({ icon, title, sub, off = false }: { icon: ReactNode; title: string; sub: string; off?: boolean }) {
  return (
    <div className="bk-node" data-off={off ? "" : undefined}>
      {icon}
      <b>{title}</b>
      <small>{sub}</small>
    </div>
  );
}
