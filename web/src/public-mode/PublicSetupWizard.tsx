import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Broker } from "../api/generated/contract/Broker";
import type { VaultBlobView } from "../api/generated/contract/VaultBlobView";
import { ORDERS_QUERY_KEY } from "../api/system";
import { PROVIDER_NAME } from "../features/account/provider";
import { BrokerPickerCard } from "../features/key-wizard/BrokerPickerCard";
import { IpRegisterCard } from "../features/key-wizard/IpRegisterCard";
import { RecoveryCard } from "../features/key-wizard/RecoveryCard";
import { WizardShell } from "../features/key-wizard/WizardShell";
import {
  canAdvanceStep,
  clearWizardProgress,
  type IpToRegister,
  nextWizardStep,
  prevWizardStep,
  publicConnectFailureStage,
  readWizardProgress,
  refusalFromVaultFailure,
  resumeStep,
  stepsFor,
  stepTitle,
  type StorageChoice,
  type WizardRefusal,
  type WizardStepId,
  writeWizardProgress,
} from "../features/key-wizard/flow";
import { useWizardStore } from "../features/setup-wizard/wizardOpen";
import { browserDeviceSigner, fetchTicket, TicketError } from "../feed/ticket";
import { gatewayRuntime } from "../gateway/start";
import { BROKER_GUIDE } from "../lib/brokerGuides";
import { useAccountStore } from "../stores/account";
import { accountSignatureOf, useKeyPresenceStore } from "../stores/keyPresence";
import { BROKERS_IN_ORDER } from "../vault/brokerKeys";
import type { VaultStatus } from "../vault/protocol";
import { enabledBrokers } from "../vault-client/brokers";
import { VaultClient } from "../vault-client/client";
import { readVaultLocation, type VaultLocation } from "../vault-client/config";
import { fetchGatewayEgress, readGatewayHttpOrigin } from "../vault-client/egress";
import { isBrokerAppOnlyHere, isDesktopApp } from "../shell";
import { readDirectEnabled } from "../feed/direct/config";
import { installedDirectControls } from "../feed/direct/controls";
import { GatewayOrderSwitch } from "../vault-client/GatewayOrderSwitch";
import { endActorAndLease, FAILURE_TEXT } from "../vault-client/KeyConnectPanel";
import { LEASE_QUERY_KEY } from "../vault-client/LeaseControls";
import {
  fetchBlob,
  putBlob,
  rememberedVersion,
  rememberVersion,
  resetSyncBlob,
  VAULT_SYNC_AUDIT_KEY,
  vaultSyncProblemText,
} from "../vault-client/sync";
import { SyncResetDialog } from "../vault-client/SyncResetDialog";
import { DIRECT_CONNECT_STAGES, directConnectSummary, PUBLIC_CONNECT_STAGES, publicWizardFacts } from "../vault-client/vaultDriver";

const STEPS = stepsFor("public");

export function PublicSetupWizard() {
  const account = useAccountStore((s) => s.status);
  const hide = useWizardStore((s) => s.hide);
  const vault = readVaultLocation();
  if (account?.state !== "signed_in") return null;
  if (!vault) {
    return (
      <div role="dialog" aria-modal="true" aria-labelledby="setup-wizard-title" className="fixed inset-0 z-[var(--z-modal)] overflow-y-auto bg-bg">
        <div className="mx-auto flex min-h-full w-full max-w-140 flex-col gap-4 px-4 py-6 md:py-10">
          <h1 id="setup-wizard-title" className="text-l font-semibold">처음 설정</h1>
          <p className="text-m text-text-2">{PROVIDER_NAME[account.provider]} 계정으로 로그인했습니다. 관심종목, 조건식, 레이아웃은 이 계정에 저장됩니다.</p>
          <p className="text-m text-text-2">증권사 키는 이 브라우저에만 보관할 예정이어서, 지금은 연결 단계가 없습니다.</p>
          <div className="mt-auto flex justify-end pt-2">
            <button type="button" className="btn-primary h-9 px-4" onClick={hide}>닫기</button>
          </div>
        </div>
      </div>
    );
  }
  return <PublicVaultWizard key={account.accountId} vault={vault} accountId={account.accountId} provider={account.provider} onClose={hide} />;
}

function PublicVaultWizard({
  vault,
  accountId,
  provider,
  onClose,
}: {
  vault: VaultLocation;
  accountId: string;
  provider: "google" | "naver";
  onClose(): void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const client = useMemo(() => new VaultClient(() => frame.current?.contentWindow ?? null, vault.origin), [vault.origin]);
  const signer = useMemo(() => browserDeviceSigner(), []);
  const queryClient = useQueryClient();

  const initialProgress = useMemo(() => readWizardProgress(accountId), [accountId]);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [broker, setBroker] = useState<Broker | null>(() => initialProgress.broker ?? null);
  const [ipInfo, setIpInfo] = useState<IpToRegister>({ kind: "gateway_unavailable" });
  const [loadingIp, setLoadingIp] = useState(true);
  const [directIp, setDirectIp] = useState<string | null>(null);
  const [directIpError, setDirectIpError] = useState<string | null>(null);
  const [directIpChecking, setDirectIpChecking] = useState(false);
  const [ipConfirmed, setIpConfirmed] = useState(() => initialProgress.ipConfirmedAt !== null);
  const [storage, setStorage] = useState<StorageChoice>(() => initialProgress.storageChosen ?? "local");
  const [syncAck, setSyncAck] = useState(false);
  const [serverVersion, setServerVersion] = useState<number | null>(() => (accountId ? rememberedVersion(accountId) : null));
  const [syncUploaded, setSyncUploaded] = useState(false);
  const [syncFrameActive, setSyncFrameActive] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [remoteBlob, setRemoteBlob] = useState<VaultBlobView | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetVersion, setResetVersion] = useState<number | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetDone, setResetDone] = useState(false);

  const [step, setStep] = useState<WizardStepId>(() => ((initialProgress.broker ?? null) === null ? "broker" : initialProgress.ipConfirmedAt !== null ? "keys" : "prepare"));
  const [connectState, setConnectState] = useState<"idle" | "running" | "connected" | "failed">("idle");
  const [connectStage, setConnectStage] = useState(0);
  const [refusal, setRefusal] = useState<WizardRefusal | null>(null);
  const [connectDetail, setConnectDetail] = useState<string | null>(null);

  const initialized = useRef(false);
  const remoteBlobChecked = useRef(false);
  const mounted = useRef(true);
  const syncEpoch = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const vaultReady = vaultStatus !== null;
  const hasKeys = (vaultStatus?.keys ?? 0) > 0;
  const loadEgress = async () => {
    setLoadingIp(true);
    const result = await fetchGatewayEgress(readGatewayHttpOrigin());
    setIpInfo(result);
    setLoadingIp(false);
  };

  const directMode = readDirectEnabled();
  const directOnly = directMode;
  const engine = useKeyPresenceStore((s) => s.engine);
  const pool = useKeyPresenceStore((s) => s.pool);
  const presenceKeys = useKeyPresenceStore((s) => s.keys);
  const appOnlyKeys = useKeyPresenceStore((s) => s.appOnlyAccounts);
  const keyBrokers: readonly Broker[] = [...(vaultStatus?.brokers ?? []), ...(directMode ? [...presenceKeys, ...appOnlyKeys].map((key) => key.broker) : [])];
  const keyBroker: Broker | null = broker !== null && (keyBrokers.length === 0 || keyBrokers.includes(broker)) ? broker : (keyBrokers[0] ?? null);
  const stepBroker: Broker | null = step === "connect" ? keyBroker : broker;
  const activeBroker: Broker = stepBroker ?? keyBroker ?? BROKERS_IN_ORDER[0]!;
  const accountSignature = useKeyPresenceStore(accountSignatureOf);
  const directSummary = directMode ? directConnectSummary({ engine, pool, keys: presenceKeys, appOnly: appOnlyKeys }, hasKeys, step === "connect" ? keyBroker : activeBroker) : null;
  const egressAsked = useRef(false);

  useEffect(() => {
    if (directMode) {
      setLoadingIp(false);
      return;
    }
    if (egressAsked.current) return;
    egressAsked.current = true;
    void loadEgress();
  }, [directMode]);

  useEffect(() => {
    if (!directMode) return;
    if (directSummary?.state === "connected" || accountSignature !== "") {
      void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
    }
  }, [accountSignature, directMode, directSummary?.state, queryClient]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => client.receive(event);
    window.addEventListener("message", onMessage);
    const stopReady = client.onReady((status) => {
      setVaultStatus(status);
      if (status.connected) setConnectState("connected");
      if (!initialized.current) {
        initialized.current = true;
        const progress = readWizardProgress(accountId);
        const facts = publicWizardFacts(status, progress, accountId ? rememberedVersion(accountId) : null, null);
        setStep(resumeStep("public", facts));
      }
    });
    const stopSaved = client.onKeySaved((status) => {
      setVaultStatus(status);
      setConnectState("idle");
      setConnectStage(0);
      setRefusal(null);
      setConnectDetail(null);
      setSyncUploaded(false);
    });
    const stopRemoved = client.onKeyRemoved((status) => {
      setVaultStatus(status);
      setConnectState("idle");
      setConnectStage(0);
      setRefusal(null);
      setConnectDetail(null);
      setSyncUploaded(false);
      if (directMode) return;
      void endActorAndLease().then(() => queryClient.invalidateQueries({ queryKey: LEASE_QUERY_KEY }));
    });
    return () => {
      window.removeEventListener("message", onMessage);
      stopReady();
      stopSaved();
      stopRemoved();
    };
  }, [accountId, client, directMode, queryClient]);

  useEffect(() => {
    if (!vaultReady) return;
    if (step === "keys") {
      void client.request({ type: "view", view: "keys", broker: activeBroker }).catch(() => undefined);
    }
  }, [activeBroker, client, step, vaultReady]);

  useEffect(() => {
    if (step !== "keys" || !vaultReady || hasKeys || resetDone || remoteBlobChecked.current) return;
    remoteBlobChecked.current = true;
    void fetchBlob(signer).then(
      (view) => {
        if (mounted.current) setRemoteBlob(view);
      },
      () => undefined,
    );
  }, [hasKeys, resetDone, signer, step, vaultReady]);

  const effectiveConnectState = directSummary ? directSummary.state : connectState;
  const effectiveConnectStage = directSummary ? directSummary.stage : connectStage;
  const effectiveRefusal = directSummary ? directSummary.refusal : refusal;
  const effectiveConnectDetail = directSummary ? directSummary.detail : connectDetail;
  const connectStages = directMode ? DIRECT_CONNECT_STAGES : PUBLIC_CONNECT_STAGES;

  const progress = { broker, ipConfirmedAt: ipConfirmed ? (initialProgress.ipConfirmedAt ?? Date.now()) : null, storageChosen: storage };
  const facts = publicWizardFacts(vaultStatus, progress, syncUploaded ? serverVersion : null, effectiveRefusal, directSummary?.state === "connected");
  const egressIps = directOnly ? (directIp === null ? [] : [directIp]) : ipInfo.kind === "gateway" ? ipInfo.ips : [];

  const cancelVaultPrompt = (targetView: "keys" | "list" = "keys") => {
    if (!syncBusy && !syncFrameActive) return;
    syncEpoch.current += 1;
    setSyncFrameActive(false);
    setSyncBusy(false);
    if (vaultReady) {
      void client.request({ type: "view", view: targetView }).catch(() => undefined);
    }
  };

  const goToStep = (next: WizardStepId) => {
    if (next !== step) cancelVaultPrompt(next === "keys" ? "keys" : "list");
    setStep(next);
  };

  const handleClose = () => {
    cancelVaultPrompt("list");
    onClose();
  };

  const handleFinish = () => {
    clearWizardProgress(accountId);
    handleClose();
  };

  const handleCheckDirectIp = async () => {
    setDirectIpChecking(true);
    setDirectIpError(null);
    try {
      const reply = await client.requestPublicIp();
      if (!mounted.current) return;
      if (reply.type === "public_ip") setDirectIp(reply.ip);
      else setDirectIpError(FAILURE_TEXT[reply.code]);
    } catch {
      if (mounted.current) setDirectIpError(FAILURE_TEXT.ip_check_failed);
    } finally {
      if (mounted.current) setDirectIpChecking(false);
    }
  };

  const handleSelectBroker = (next: Broker) => {
    if (next === broker) return;
    setBroker(next);
    setIpConfirmed(false);
    const current = readWizardProgress(accountId);
    writeWizardProgress(accountId, { ...current, broker: next, ipConfirmedAt: null });
  };

  const handleIpConfirmed = (checked: boolean) => {
    setIpConfirmed(checked);
    const current = readWizardProgress(accountId);
    writeWizardProgress(accountId, { ...current, ipConfirmedAt: checked ? Date.now() : null });
  };

  const handleSelectStorage = (next: StorageChoice) => {
    setStorage(next);
    setSyncError(null);
    if (next === "local") {
      cancelVaultPrompt("keys");
      const current = readWizardProgress(accountId);
      writeWizardProgress(accountId, { ...current, storageChosen: "local" });
    }
  };

  const handleSealSync = async () => {
    const epoch = ++syncEpoch.current;
    setSyncBusy(true);
    setSyncError(null);
    setSyncFrameActive(true);
    try {
      await client.request({ type: "view", view: "sync" });
      if (syncEpoch.current !== epoch) return;
      const readVersion = serverVersion ?? 0;
      const reply = await client.request({ type: "sync_seal", version: readVersion + 1 });
      if (syncEpoch.current !== epoch) return;
      if (reply.type === "failed") {
        setSyncError(FAILURE_TEXT[reply.code]);
        return;
      }
      if (reply.type !== "sync_sealed") {
        setSyncError(FAILURE_TEXT.unsupported);
        return;
      }
      const written = await putBlob(signer, readVersion, reply.blob);
      if (syncEpoch.current !== epoch) return;
      if (!written.ok) {
        const latest = written.latest?.blob.version ?? null;
        if (accountId) rememberVersion(accountId, latest);
        setServerVersion(latest);
        setSyncUploaded(false);
        setSyncError("다른 기기가 먼저 올렸습니다. 다시 누르면 그 판 위에 올립니다.");
        return;
      }
      if (accountId) rememberVersion(accountId, reply.blob.version);
      setServerVersion(reply.blob.version);
      setSyncUploaded(true);
      const current = readWizardProgress(accountId);
      writeWizardProgress(accountId, { ...current, storageChosen: "sync" });
    } catch (error) {
      if (syncEpoch.current === epoch) setSyncError(vaultSyncProblemText(error));
    } finally {
      if (syncEpoch.current === epoch) {
        setSyncFrameActive(false);
        setSyncBusy(false);
      }
    }
  };

  const handleRestoreFromBlob = async () => {
    if (!remoteBlob) return;
    const epoch = ++syncEpoch.current;
    setSyncBusy(true);
    setSyncError(null);
    try {
      const reply = await client.request({ type: "sync_open", blob: remoteBlob.blob });
      if (syncEpoch.current !== epoch) return;
      if (reply.type === "failed") {
        if (reply.code === "reset_requested") {
          setResetVersion(remoteBlob.blob.version);
          setResetError(null);
          setResetOpen(true);
          return;
        }
        setSyncError(FAILURE_TEXT[reply.code]);
        return;
      }
      setVaultStatus(reply.status);
      setBroker(null);
      if (accountId) rememberVersion(accountId, remoteBlob.blob.version);
      setServerVersion(remoteBlob.blob.version);
      setStorage("sync");
      setSyncUploaded(true);
      const current = readWizardProgress(accountId);
      writeWizardProgress(accountId, { ...current, broker: null, storageChosen: "sync" });
      setStep("connect");
    } catch (error) {
      if (syncEpoch.current === epoch) setSyncError(vaultSyncProblemText(error));
    } finally {
      if (syncEpoch.current === epoch) setSyncBusy(false);
    }
  };

  const handleConfirmReset = async () => {
    setSyncBusy(true);
    setResetError(null);
    try {
      const written = await resetSyncBlob(signer, resetVersion ?? serverVersion);
      if (!written.ok && written.latestVersion !== null) {
        setResetVersion(written.latestVersion);
        setResetError("다른 기기가 막 올려서 지우지 못했습니다. 다시 눌러 주세요.");
        return;
      }
      if (accountId) {
        rememberVersion(accountId, null);
        queryClient.removeQueries({ queryKey: [...VAULT_SYNC_AUDIT_KEY, accountId] });
      }
      setServerVersion(null);
      setSyncUploaded(false);
      setRemoteBlob(null);
      setResetVersion(null);
      setResetError(null);
      setResetOpen(false);
      setResetDone(true);
      setStep("keys");
    } catch (error) {
      setResetError(vaultSyncProblemText(error));
    } finally {
      setSyncBusy(false);
    }
  };

  const handleRetryDirect = () => {
    const controls = installedDirectControls();
    if (!controls || !directSummary) return;
    if (directSummary.retryKind === "reconnect") controls.reconnect();
    else if (directSummary.retryKind === "takeover" && directSummary.targetKeyId) controls.takeover(directSummary.targetKeyId);
    else if (directSummary.retryKind === "retry" && directSummary.targetKeyId) controls.retry(directSummary.targetKeyId);
  };

  const handleConnect = async () => {
    if (directMode) return handleRetryDirect();
    setConnectState("running");
    setConnectStage(0);
    setRefusal(null);
    setConnectDetail(null);
    try {
      const grant = await fetchTicket(signer, "gw");
      setConnectStage(2);
      const reply = await client.request({ type: "connect", ticket: grant.ticket });
      setVaultStatus(reply.status);
      if (reply.type === "failed") {
        setRefusal(refusalFromVaultFailure(reply.code));
        setConnectDetail(FAILURE_TEXT[reply.code]);
        setConnectStage(publicConnectFailureStage(reply.code));
        setConnectState("failed");
        return;
      }
      setConnectStage(PUBLIC_CONNECT_STAGES.length);
      setConnectState("connected");
      gatewayRuntime()?.client.retry();
      void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
    } catch (error) {
      const code = error instanceof TicketError ? "ticket" : "gateway_unreachable";
      setRefusal(refusalFromVaultFailure(code));
      setConnectDetail(FAILURE_TEXT[code]);
      setConnectStage(publicConnectFailureStage(code));
      setConnectState("failed");
    }
  };

  const showVaultFrame = step === "keys" || (step === "storage" && syncFrameActive);
  const canProceedStorage = storage === "local" || syncUploaded;

  let footerActions: ReactNode = null;
  if (step === "broker") {
    footerActions = (
      <button type="button" className="btn-primary" disabled={!canAdvanceStep("broker", facts)} onClick={() => goToStep(nextWizardStep(STEPS, "broker"))}>
        다음
      </button>
    );
  } else if (step === "prepare") {
    footerActions = (
      <button type="button" className="btn-primary" disabled={!canAdvanceStep("prepare", facts)} onClick={() => goToStep(nextWizardStep(STEPS, "prepare"))}>
        다음
      </button>
    );
  } else if (step === "keys") {
    footerActions = (
      <button type="button" className="btn-primary" disabled={!canAdvanceStep("keys", facts)} onClick={() => goToStep(nextWizardStep(STEPS, "keys"))}>
        다음
      </button>
    );
  } else if (step === "storage") {
    footerActions = (
      <button
        type="button"
        className="btn-primary"
        disabled={!canProceedStorage}
        onClick={() => {
          const current = readWizardProgress(accountId);
          writeWizardProgress(accountId, { ...current, storageChosen: storage });
          goToStep("connect");
        }}
      >
        다음
      </button>
    );
  } else if (step === "connect" && effectiveConnectState === "connected") {
    footerActions = (
      <button type="button" className="btn-primary" onClick={handleFinish}>
        완료
      </button>
    );
  }

  return (
    <>
      <WizardShell
        kicker="처음 설정 · 증권사 키"
        title={step === "connect" && effectiveConnectState === "connected" ? `${keyBroker === null ? "증권사" : BROKER_GUIDE[keyBroker].shortName}에 연결했습니다` : stepTitle(step, stepBroker)}
        subtitle={`${PROVIDER_NAME[provider]} 계정으로 로그인했습니다. 키는 금고 출처에만 저장되고 tikk 앱은 읽지 못합니다.`}
        steps={STEPS}
        current={step}
        facts={facts}
        allowClose
        onClose={handleClose}
        onLater={handleClose}
        onPrev={step !== "broker" ? () => goToStep(prevWizardStep(STEPS, step)) : undefined}
        footerActions={footerActions}
      >
        {step === "broker" && (
          <div className="flex flex-col gap-3">
            <p className="text-s text-text-2">연결할 증권사를 고릅니다. 다른 증권사는 연결을 마친 뒤 키를 하나 더 넣어 이어서 추가할 수 있습니다.</p>
            <BrokerPickerCard brokers={BROKERS_IN_ORDER} enabled={enabledBrokers()} connected={vaultStatus?.brokers ?? []} selected={broker} onSelect={handleSelectBroker} />
          </div>
        )}

        {step === "prepare" && (
          <IpRegisterCard
            mode="public"
            broker={activeBroker}
            ipInfo={ipInfo}
            ipConfirmed={ipConfirmed}
            onIpConfirmed={handleIpConfirmed}
            keysStored={facts.keysStored}
            onRetryGatewayIp={() => void loadEgress()}
            checkingIp={loadingIp}
            directIp={vaultReady ? { ip: directIp, error: directIpError, checking: directIpChecking, onCheck: () => void handleCheckDirectIp() } : undefined}
          />
        )}

        {step === "keys" && (
          <div className="flex flex-col gap-3">
            {remoteBlob && !resetDone && (
              <div role="status" className="flex flex-col items-start gap-2 rounded-m border border-warning bg-warning-soft p-3">
                <strong className="text-m font-semibold text-text">동기화한 금고가 있습니다</strong>
                <p className="text-s text-text-2">다른 기기에서 올린 암호화 금고를 비밀번호로 되살리면 키를 다시 넣지 않아도 됩니다.</p>
                <button type="button" className="btn btn-sm" disabled={syncBusy} onClick={() => void handleRestoreFromBlob()}>
                  비밀번호로 되살리기
                </button>
              </div>
            )}
            {resetDone && (
              <div role="status" className="flex flex-col gap-1 rounded-m border border-success bg-success-soft p-3">
                <strong className="text-m font-semibold text-text">동기화 금고를 초기화했습니다</strong>
                <p className="text-s text-text-2">키를 다시 넣고, 원하면 다음 단계에서 새 비밀번호로 동기화를 켜세요.</p>
              </div>
            )}
            {syncError && <p role="alert" className="text-s text-danger">{syncError}</p>}
            {vaultStatus && vaultStatus.keys > 0 && (
              <p role="status" className="text-s text-success">
                이 브라우저 금고에 키 {vaultStatus.keys}개가 저장돼 있습니다.
              </p>
            )}
          </div>
        )}

        {step === "storage" && (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-2 max-md:grid-cols-1" role="group" aria-label="키 보관 방식">
              <button
                type="button"
                aria-pressed={storage === "local"}
                onClick={() => handleSelectStorage("local")}
                className="flex flex-col items-start gap-1.5 rounded-m border border-[var(--line-strong)] bg-raised p-3 text-left hover:bg-overlay aria-pressed:border-accent aria-pressed:bg-accent-soft"
              >
                <strong className="text-m font-semibold text-text">이 브라우저에만 보관 (기본)</strong>
                <span className="text-s text-text-2">남는 것: 금고 출처 IndexedDB의 키. 서버에는 아무것도 없습니다.</span>
                <span className="text-s text-text-2">위험: 브라우저 데이터를 지우거나 다른 기기에서 쓰려면 키를 다시 넣어야 합니다.</span>
              </button>
              <button
                type="button"
                aria-pressed={storage === "sync"}
                onClick={() => handleSelectStorage("sync")}
                className="flex flex-col items-start gap-1.5 rounded-m border border-[var(--line-strong)] bg-raised p-3 text-left hover:bg-overlay aria-pressed:border-accent aria-pressed:bg-accent-soft"
              >
                <strong className="text-m font-semibold text-text">기기 간 암호화 동기화</strong>
                <span className="text-s text-text-2">남는 것: 비밀번호로 암호화한 묶음만 서버에 둡니다(PBKDF2 600,000회, 서버는 풀 수 없음).</span>
                <span className="text-s text-text-2">위험: 비밀번호를 잃으면 복구할 수 없습니다.</span>
              </button>
            </div>

            {storage === "sync" && (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-2 rounded-m border border-danger bg-danger-soft p-3">
                  <strong className="text-m font-semibold text-text">
                    비밀번호를 잊으면 서버에서도 복구할 수 없으며, 금고를 초기화하고 증권사 키를 다시 입력해야 합니다.
                  </strong>
                  <label className="flex min-h-8 cursor-pointer items-center gap-2 text-m text-text">
                    <input type="checkbox" className="size-4 accent-accent" checked={syncAck} onChange={(e) => setSyncAck(e.target.checked)} />
                    <span>이해했습니다</span>
                  </label>
                </div>
                {syncUploaded && serverVersion !== null ? (
                  <p role="status" className="text-s text-success">
                    금고 창에서 비밀번호를 정하고 암호화 묶음 {serverVersion}판을 올렸습니다.
                  </p>
                ) : (
                  <button
                    type="button"
                    className="btn self-start"
                    disabled={!syncAck || syncBusy || !vaultReady}
                    onClick={() => void handleSealSync()}
                  >
                    금고에서 비밀번호 정하고 올리기
                  </button>
                )}
                {syncError && <p role="alert" className="text-s text-danger">{syncError}</p>}
              </div>
            )}
          </div>
        )}

        <div className={showVaultFrame ? "flex flex-col gap-2 rounded-m border border-dashed border-warning bg-bg p-3" : "hidden"}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-warning">
            <span className="font-mono">{vault.origin} (금고 iframe)</span>
            <span>tikk 앱은 이 칸의 키를 읽지 못합니다</span>
          </div>
          <iframe
            ref={frame}
            title="증권사 키 금고"
            src={vault.url}
            allow="clipboard-read"
            referrerPolicy="no-referrer"
            className="h-96 w-full rounded-s border border-line bg-surface"
          />
          <p className="text-xs text-text-3">이 칸은 {vault.origin}에서 열립니다. tikk 앱도 키를 읽을 수 없습니다.</p>
        </div>

        {step === "connect" && (
          <div className="flex flex-col gap-4">
            <ol aria-label="연결 단계" className="flex flex-col gap-1.5 text-s">
              {connectStages.map((label, index) => {
                const state =
                  effectiveConnectState === "connected" || index < effectiveConnectStage
                    ? "done"
                    : effectiveConnectState === "running" && index === effectiveConnectStage
                      ? "run"
                      : effectiveConnectState === "failed" && index === effectiveConnectStage
                        ? "fail"
                        : "idle";
                return (
                  <li
                    key={label}
                    data-stage-state={state}
                    className="flex items-center gap-2 text-text-3 data-[stage-state=done]:text-success data-[stage-state=fail]:text-danger data-[stage-state=run]:font-semibold data-[stage-state=run]:text-warning"
                  >
                    <span aria-hidden="true" className="size-2 rounded-round bg-current" />
                    <span>{label}</span>
                  </li>
                );
              })}
            </ol>

            {!directMode && effectiveConnectState === "idle" && (
              <button type="button" className="btn-primary self-start" disabled={!vaultReady} onClick={() => void handleConnect()}>
                주문 서버에 연결
              </button>
            )}

            {effectiveConnectState === "failed" && effectiveRefusal && (
              <RecoveryCard
                mode="public"
                broker={activeBroker}
                refusal={effectiveRefusal}
                ips={egressIps}
                direct={directOnly}
                checkingIp={directOnly ? directIpChecking : undefined}
                ipError={directOnly ? directIpError : undefined}
                onCheckLocalIp={directOnly ? () => void handleCheckDirectIp() : undefined}
                detail={effectiveConnectDetail}
                onRetry={() => (directMode ? handleRetryDirect() : void handleConnect())}
                onEditKeys={() => goToStep("keys")}
                onRelogin={() => window.location.reload()}
              />
            )}

            {effectiveConnectState === "connected" && (
              <>
                <div role="status" className="flex flex-col gap-1 rounded-m border border-success bg-success-soft p-4">
                  <strong className="text-m font-semibold text-text">연결했습니다</strong>
                  <p className="text-s text-text-2">
                    {directMode
                      ? isBrokerAppOnlyHere(activeBroker)
                        ? "키를 저장했습니다. 주문은 데스크톱 앱에서 진행합니다."
                        : isDesktopApp()
                          ? "이 앱에서 증권사 토큰과 연결을 확인했습니다."
                          : "이 브라우저에서 증권사 토큰과 연결을 확인했습니다."
                      : "주문 서버가 토큰을 받아 금고에 돌려주었습니다. 다음 연결은 발급을 건너뜁니다."}
                  </p>
                </div>
                {gatewayRuntime() ? <GatewayOrderSwitch /> : null}
              </>
            )}
          </div>
        )}
      </WizardShell>
      <SyncResetDialog
        open={resetOpen}
        busy={syncBusy}
        error={resetError}
        onCancel={() => {
          setResetError(null);
          setResetOpen(false);
        }}
        onConfirm={() => void handleConfirmReset()}
      />
    </>
  );
}
