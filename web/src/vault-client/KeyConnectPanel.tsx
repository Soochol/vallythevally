import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { ORDERS_QUERY_KEY } from "../api/system";
import { readWizardProgress, resumeStepNumber } from "../features/key-wizard/flow";
import { readDirectEnabled } from "../feed/direct/config";
import { installedDirectControls } from "../feed/direct/controls";
import { BROKER_GUIDE } from "../lib/brokerGuides";
import { openKeyWizard } from "../features/setup-wizard/wizardOpen";
import { browserDeviceSigner, fetchTicket, TicketError } from "../feed/ticket";
import { gatewayRuntime } from "../gateway/start";
import { useAccountStore } from "../stores/account";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { useSelectionStore } from "../stores/selection";
import type { VaultFailure, VaultStatus } from "../vault/protocol";
import { VaultClient } from "./client";
import { GatewayOrderSwitch } from "./GatewayOrderSwitch";
import { LEASE_QUERY_KEY } from "./LeaseControls";
import { rememberedVersion } from "./sync";
import { VaultSyncControls } from "./VaultSyncControls";
import { endLease } from "../public-mode/accumulate";
import type { VaultLocation } from "./config";
import { directConnectSummary, publicWizardFacts } from "./vaultDriver";

export const END_LEASE_ATTEMPTS = 3;
export const VAULT_READY_TIMEOUT_MS = 10_000;
const VAULT_UNAVAILABLE_TEXT = "금고를 열지 못했습니다. 잠시 뒤 새로고침하거나 운영자에게 문의하세요.";

export async function endActorAndLease(end: () => Promise<void> = () => endLease(), pause: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), detach: () => Promise<unknown> | undefined = () => gatewayRuntime()?.client.call({ type: "detach" })): Promise<boolean> {
  void detach()?.catch(() => undefined);
  for (let attempt = 1; attempt <= END_LEASE_ATTEMPTS; attempt++) {
    try {
      await end();
      return true;
    } catch {
      if (attempt < END_LEASE_ATTEMPTS) await pause(attempt * 1000);
    }
  }
  return false;
}

export const FAILURE_TEXT: Record<VaultFailure | "ticket", string> = {
  cancelled: "금고에서 취소했습니다.",
  reset_requested: "서버 저장 초기화를 요청했습니다.",
  wrong_password: "동기화 비밀번호가 맞지 않습니다. 서버에는 아무것도 보내지 않았습니다.",
  weak_kdf: "보안 하한보다 약하게 암호화된 묶음이라 풀지 않았습니다.",
  bad_blob: "서버에 저장된 키를 읽지 못했습니다.",
  bad_lease: "임대 기간이 맞지 않습니다.",
  no_keys: "금고에 저장된 키가 없습니다. 먼저 키를 저장하세요.",
  bad_ticket: "입장권을 읽지 못했습니다. 다시 시도하세요.",
  not_signed_in: "금고가 로그인 상태를 확인하지 못해 키를 보내지 않았습니다.",
  account_mismatch: "로그인한 계정과 다른 계정으로 온 요청이라 금고가 키를 보내지 않았습니다.",
  gateway_key_untrusted: "연결 서버를 확인하지 못해 키를 보내지 않았습니다.",
  gateway_unreachable: "지금 연결할 수 없습니다. 잠시 뒤 다시 시도하세요.",
  key_in_use: "이 키는 다른 곳에서 쓰고 있습니다.",
  ip_not_registered: "증권사가 이 IP를 거절했습니다. 포털의 허용 IP에 출구 IP를 등록하세요.",
  key_rejected: "증권사가 앱키·시크릿을 받지 않았습니다. 키를 다시 확인하세요.",
  broker_unavailable: "증권사가 지금 응답하지 않습니다. 잠시 뒤 다시 시도하세요.",
  busy: "다른 탭에서 연결하고 있습니다. 잠시 뒤 다시 시도하세요.",
  cell_full: "지금 연결 자리가 없습니다. 잠시 뒤 다시 시도하세요.",
  rejected: "연결을 받지 못했습니다.",
  ip_check_failed: "공인 IP를 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.",
  unsupported: "이 금고에서는 지원하지 않는 동작입니다.",
  unknown_command: "금고가 모르는 명령입니다.",
  ticket: "로그인 상태를 확인하지 못했습니다.",
};

function statusText(status: VaultStatus | null, unavailable: boolean): string {
  if (!status) return unavailable ? "금고를 열지 못했습니다" : "금고를 여는 중";
  if (status.connected) return `연결됨 · ${status.brokers.map((broker) => BROKER_GUIDE[broker].shortName).join(", ")}`;
  return status.keys > 0 ? `저장된 키 ${status.keys}개 · 연결 안 됨` : "저장된 키 없음";
}

export function manageVaultUrl(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("mode", "manage");
  return parsed.toString();
}

export function KeyConnectPanel({ vault }: { vault: VaultLocation }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const client = useMemo(() => new VaultClient(() => frame.current?.contentWindow ?? null, vault.origin), [vault.origin]);
  const frameSrc = useMemo(() => manageVaultUrl(vault.url), [vault.url]);
  const signer = useMemo(() => browserDeviceSigner(), []);
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [promptOpen, setPromptOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const queryClient = useQueryClient();
  const directMode = readDirectEnabled();
  const engine = useKeyPresenceStore((s) => s.engine);
  const pool = useKeyPresenceStore((s) => s.pool);
  const presenceKeys = useKeyPresenceStore((s) => s.keys);
  const appOnlyKeys = useKeyPresenceStore((s) => s.appOnlyAccounts);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => client.receive(event);
    window.addEventListener("message", onMessage);
    const stop = client.onReady((next) => {
      setUnavailable(false);
      setStatus(next);
    });
    const stopUnavailable = client.onUnavailable(() => setUnavailable(true));
    const readyTimer = setTimeout(() => setUnavailable(true), VAULT_READY_TIMEOUT_MS);
    const stopSaved = client.onKeySaved(setStatus);
    const stopPrompt = client.onPrompt(setPromptOpen);
    const stopRemoved = client.onKeyRemoved((next) => {
      setStatus(next);
      if (directMode) return;
      void endActorAndLease().then((ended) => {
        if (!ended) setProblem("키를 지웠지만 서버의 모으기 임대를 끝내지 못했습니다. 잠시 뒤 다시 시도하세요.");
        return queryClient.invalidateQueries({ queryKey: LEASE_QUERY_KEY });
      });
    });
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(readyTimer);
      stop();
      stopUnavailable();
      stopSaved();
      stopPrompt();
      stopRemoved();
    };
  }, [client, directMode, queryClient]);

  const connect = async () => {
    if (directMode) return;
    setBusy(true);
    setProblem(null);
    try {
      const grant = await fetchTicket(signer, "gw");
      const reply = await client.request({ type: "connect", ticket: grant.ticket });
      setStatus(reply.status);
      if (reply.type === "failed") setProblem(FAILURE_TEXT[reply.code]);
      else {
        gatewayRuntime()?.client.retry();
        void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      }
    } catch (error) {
      setProblem(error instanceof TicketError ? FAILURE_TEXT.ticket : FAILURE_TEXT.gateway_unreachable);
    } finally {
      setBusy(false);
    }
  };

  const hasKeys = (status?.keys ?? 0) > 0;
  const directSummary = directMode ? directConnectSummary({ engine, pool, keys: presenceKeys, appOnly: appOnlyKeys }, hasKeys) : null;

  const retryDirect = () => {
    const controls = installedDirectControls();
    if (!controls || !directSummary) return;
    if (directSummary.retryKind === "reconnect") controls.reconnect();
    else if (directSummary.retryKind === "takeover" && directSummary.targetKeyId) controls.takeover(directSummary.targetKeyId);
    else if (directSummary.retryKind === "retry" && directSummary.targetKeyId) controls.retry(directSummary.targetKeyId);
  };

  const account = useAccountStore((s) => s.status);
  const accountId = account?.state === "signed_in" ? account.accountId : null;
  const closeDialog = useSelectionStore((s) => s.closeDialog);
  const savedProgress = readWizardProgress(accountId);
  const pausedStep = resumeStepNumber("public", publicWizardFacts(status, savedProgress, accountId ? rememberedVersion(accountId) : null, null, directSummary?.state === "connected"));

  const launchWizard = () => {
    closeDialog();
    openKeyWizard();
  };

  const vaultFailed = unavailable && status === null;
  const frameExpanded = hasKeys || promptOpen || vaultFailed;
  const expandedHeight = promptOpen ? (hasKeys ? "h-96" : "h-80") : "h-40";

  return (
    <div className="flex flex-col gap-[var(--sys-card-gap,var(--size-12))]" data-testid="key-connect">
      <section aria-label="키 등록 마법사" data-testid="public-wizard-callout" className="sys-card-row rounded-m border border-line bg-surface">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-m font-semibold">
            {hasKeys
              ? "새 증권사 키를 추가하거나 다시 설정할 수 있습니다"
              : pausedStep > 1
                ? `키 등록을 ${pausedStep}단계에서 멈췄습니다`
                : "처음이라면 마법사로 차례대로 연결하세요"}
          </h3>
          <p className="text-s text-text-2">
            {directMode
              ? hasKeys
                ? "이 PC의 IP 확인, 키 추가 입력, 보관 방식 선택, 연결 테스트를 마법사로 차례대로 진행합니다."
                : "이 PC의 IP 등록, 금고 키 입력, 보관 방식 선택, 연결 테스트를 한 흐름으로 안내합니다."
              : hasKeys
                ? "출구 IP 확인, 키 추가 입력, 서버 저장·연결 테스트를 마법사로 차례대로 진행합니다."
                : "출구 IP 등록, 금고 키 입력, 보관 방식 선택, 연결 테스트를 한 흐름으로 안내합니다."}
          </p>
        </div>
        <button type="button" className={hasKeys ? "btn" : "btn-primary"} onClick={launchWizard}>
          {hasKeys ? "키 추가 · 마법사 열기" : pausedStep > 1 ? "이어서 하기" : "키 등록 마법사 열기"}
        </button>
      </section>
      <div
        data-testid="vault-frame-wrap"
        className={frameExpanded ? "" : "pointer-events-none -mt-[var(--sys-card-gap,var(--size-12))] h-0 overflow-hidden"}
      >
        <iframe
          ref={frame}
          title="증권사 키 금고"
          src={frameSrc}
          allow="clipboard-read"
          referrerPolicy="no-referrer"
          tabIndex={frameExpanded ? undefined : -1}
          className={`${expandedHeight} w-full rounded-m border border-line bg-surface`}
        />
      </div>
      <div className="flex items-center gap-[var(--sys-card-gap,var(--size-12))]">
        {directMode ? (
          directSummary?.retryKind ? (
            <button type="button" className="btn-primary" onClick={retryDirect}>
              {directSummary.retryKind === "takeover" ? "이 기기로 가져오기" : "다시 연결"}
            </button>
          ) : null
        ) : (
          <button type="button" className="btn-primary" disabled={busy || status === null} onClick={() => void connect()}>
            주문 서버에 연결
          </button>
        )}
        <span role="status" className="text-m text-text-3" data-testid="key-connect-status">
          {directMode && status !== null ? directSummary?.statusText : statusText(status, unavailable)}
        </span>
      </div>
      {vaultFailed || (directMode ? directSummary?.detail : problem) ? (
        <p role="alert" className="text-m text-danger">
          {vaultFailed ? VAULT_UNAVAILABLE_TEXT : directMode ? directSummary?.detail : problem}
        </p>
      ) : null}
      {gatewayRuntime() ? <GatewayOrderSwitch /> : null}
      <VaultSyncControls client={client} signer={signer} ready={status !== null} onStatus={setStatus} />
    </div>
  );
}
