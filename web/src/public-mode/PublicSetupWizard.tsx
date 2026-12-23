import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Broker } from "../api/generated/contract/Broker";
import type { VaultBlobView } from "../api/generated/contract/VaultBlobView";
import { ORDERS_QUERY_KEY } from "../session/system";
import { PROVIDER_NAME } from "../features/account/provider";
import { BrokerPickerCard } from "../features/key-wizard/BrokerPickerCard";
import { ConnectedAccounts } from "../features/key-wizard/ConnectedAccounts";
import { IpRegisterCard } from "../features/key-wizard/IpRegisterCard";
import { RecoveryCard } from "../features/key-wizard/RecoveryCard";
import { SecureKeyFrame } from "../features/key-wizard/SecureKeyFrame";
import { WizardShell } from "../features/key-wizard/WizardShell";
import {
  canAdvanceStep,
  clearWizardProgress,
  nextWizardStep,
  prevWizardStep,
  readWizardProgress,
  resumeStep,
  stepsFor,
  stepTitle,
  type WizardStepId,
  writeWizardProgress,
} from "../vault-client/keyFlow";
import { conditionOfKey } from "../vault-client/keyStates";
import { useWizardStore } from "../stores/setupWizardOpen";
import { browserDeviceSigner } from "../feed/ticket";
import { BROKER_GUIDE } from "../lib/brokerGuides";
import { useAccountStore } from "../stores/account";
import { accountSignatureOf, countsAsSeatKey, useKeyPresenceStore } from "../stores/keyPresence";
import { BROKERS_IN_ORDER } from "../vault/brokerKeys";
import { enabledBrokers } from "../vault-client/brokers";
import { readVaultLocation, type VaultLocation } from "../vault-client/config";
import { isBrokerAppOnlyHere, isBrokerDirectHere, isDesktopApp } from "../shell";
import { readDirectEnabled } from "../feed/direct/config";
import { installedDirectControls } from "../feed/direct/controls";
import { FAILURE_TEXT } from "../vault-client/failures";
import { fetchBlob, rememberStrongPassword, rememberVersion, resetSyncBlob, VAULT_SYNC_AUDIT_KEY, vaultSyncProblemText } from "../vault-client/sync";
import { SyncResetDialog } from "../vault-client/SyncResetDialog";
import { VaultSyncControls } from "../vault-client/VaultSyncControls";
import { DIRECT_CONNECT_STAGES, directConnectSummary, publicWizardFacts } from "../vault-client/vaultDriver";
import { useVaultFrame, VAULT_UNAVAILABLE_TEXT, VaultFrame } from "../vault-client/vaultFrame";

const STEPS = stepsFor("public");

export function PublicSetupWizard() {
  const account = useAccountStore((s) => s.status);
  const hide = useWizardStore((s) => s.hide);
  const vault = readVaultLocation();
  if (account?.state !== "signed_in") return null;
  if (!vault || !readDirectEnabled()) {
    return (
      <div role="dialog" aria-modal="true" aria-labelledby="setup-wizard-title" className="fixed inset-0 z-[var(--z-modal)] overflow-y-auto bg-bg">
        <div className="mx-auto flex min-h-full w-full max-w-140 flex-col gap-4 px-4 py-6 md:py-8">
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
  return <PublicVaultWizard key={account.accountId} vault={vault} accountId={account.accountId} onClose={hide} />;
}

function PublicVaultWizard({
  vault,
  accountId,
  onClose,
}: {
  vault: VaultLocation;
  accountId: string;
  onClose(): void;
}) {
  const signer = useMemo(() => browserDeviceSigner(), []);
  const queryClient = useQueryClient();

  const initialProgress = useMemo(() => readWizardProgress(accountId), [accountId]);
  const [broker, setBroker] = useState<Broker | null>(() => initialProgress.broker ?? null);
  const [directIp, setDirectIp] = useState<string | null>(null);
  const [directIpError, setDirectIpError] = useState<string | null>(null);
  const [directIpChecking, setDirectIpChecking] = useState(false);
  const [ipConfirmed, setIpConfirmed] = useState(() => initialProgress.ipConfirmedAt !== null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [remoteBlob, setRemoteBlob] = useState<VaultBlobView | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetVersion, setResetVersion] = useState<number | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetDone, setResetDone] = useState(false);

  const [step, setStep] = useState<WizardStepId>(() => ((initialProgress.broker ?? null) === null ? "broker" : initialProgress.ipConfirmedAt !== null ? "keys" : "prepare"));

  const stepDecided = useRef(false);
  const remoteBlobChecked = useRef(false);
  const mounted = useRef(true);
  const syncEpoch = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const { frameRef, client, status: vaultStatus, setStatus: setVaultStatus, failed: vaultFailed, promptOpen, heightPx } = useVaultFrame(vault.origin, {
    onReady: (status) => {
      if (stepDecided.current) return;
      stepDecided.current = true;
      setStep(resumeStep("public", publicWizardFacts(status, readWizardProgress(accountId), null)));
    },
  });

  const vaultReady = vaultStatus !== null;
  const hasKeys = (vaultStatus?.keys ?? 0) > 0;

  const engine = useKeyPresenceStore((s) => s.engine);
  const pool = useKeyPresenceStore((s) => s.pool);
  const presenceKeys = useKeyPresenceStore((s) => s.keys);
  const appOnlyKeys = useKeyPresenceStore((s) => s.appOnlyAccounts);
  const keyBrokers: readonly Broker[] = [...(vaultStatus?.brokers ?? []), ...[...presenceKeys, ...appOnlyKeys].map((key) => key.broker)];
  const keyBroker: Broker | null = broker !== null && (keyBrokers.length === 0 || keyBrokers.includes(broker)) ? broker : (keyBrokers[0] ?? null);
  const stepBroker: Broker | null = step === "connect" ? keyBroker : broker;
  const activeBroker: Broker = stepBroker ?? keyBroker ?? BROKERS_IN_ORDER[0]!;
  const accountSignature = useKeyPresenceStore(accountSignatureOf);
  const directSummary = directConnectSummary({ engine, pool, keys: presenceKeys, appOnly: appOnlyKeys }, hasKeys, step === "connect" ? keyBroker : activeBroker);

  useEffect(() => {
    if (directSummary.state === "connected" || accountSignature !== "") {
      void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
    }
  }, [accountSignature, directSummary.state, queryClient]);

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

  const progress = { broker, ipConfirmedAt: ipConfirmed ? (initialProgress.ipConfirmedAt ?? Date.now()) : null };
  const facts = publicWizardFacts(vaultStatus, progress, directSummary.refusal, directSummary.state === "connected");
  const egressIps = directIp === null ? [] : [directIp];

  const cancelVaultPrompt = (targetView: "keys" | "list" = "keys") => {
    if (!syncBusy && !syncOpen) return;
    syncEpoch.current += 1;
    setSyncOpen(false);
    setSyncBusy(false);
    if (vaultReady) {
      void client.request({ type: "view", view: targetView }).catch(() => undefined);
    }
  };

  const toggleSync = () => {
    if (syncOpen) return cancelVaultPrompt("list");
    setSyncOpen(true);
    void client.request({ type: "view", view: "sync" }).catch(() => undefined);
  };

  const goToStep = (next: WizardStepId) => {
    stepDecided.current = true;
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
    stepDecided.current = true;
    if (next === broker) return;
    setBroker(next);
    setIpConfirmed(false);
    const current = readWizardProgress(accountId);
    writeWizardProgress(accountId, { ...current, broker: next, ipConfirmedAt: null });
  };

  const handleIpConfirmed = (checked: boolean) => {
    stepDecided.current = true;
    setIpConfirmed(checked);
    const current = readWizardProgress(accountId);
    writeWizardProgress(accountId, { ...current, ipConfirmedAt: checked ? Date.now() : null });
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
      if (accountId) {
        rememberVersion(accountId, remoteBlob.blob.version);
        if (reply.type === "result" && reply.strongPassword === true) rememberStrongPassword(accountId, remoteBlob.blob.version);
      }
      const current = readWizardProgress(accountId);
      writeWizardProgress(accountId, { ...current, broker: null });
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
      const written = await resetSyncBlob(signer, resetVersion);
      if (!written.ok && written.latestVersion !== null) {
        setResetVersion(written.latestVersion);
        setResetError("다른 기기가 막 올려서 지우지 못했습니다. 다시 눌러 주세요.");
        return;
      }
      if (accountId) {
        rememberVersion(accountId, null);
        queryClient.removeQueries({ queryKey: [...VAULT_SYNC_AUDIT_KEY, accountId] });
      }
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
    if (!controls) return;
    if (directSummary.retryKind === "reconnect") controls.reconnect();
    else if (directSummary.retryKind === "takeover" && directSummary.targetKeyId) controls.takeover(directSummary.targetKeyId);
    else if (directSummary.retryKind === "retry" && directSummary.targetKeyId) controls.retry(directSummary.targetKeyId);
  };

  const showVaultFrame = step === "keys" || (step === "connect" && promptOpen);
  const place = isDesktopApp() ? "이 앱" : "이 브라우저";
  const readyAccounts = presenceKeys.filter((key) => isBrokerDirectHere(key.broker) && conditionOfKey(key) === "active");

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
  } else if (step === "connect" && directSummary.state === "connected") {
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
        title={step === "connect" && directSummary.state === "connected" ? `${keyBroker === null ? "증권사" : BROKER_GUIDE[keyBroker].shortName}에 연결했습니다` : stepTitle(step, stepBroker)}
        subtitle={step === "keys" ? "포털에서 받은 값을 그대로 붙여 넣으세요." : undefined}
        steps={STEPS}
        current={step}
        facts={facts}
        allowClose
        onClose={handleClose}
        onLater={handleClose}
        onPrev={step !== "broker" ? () => goToStep(prevWizardStep(STEPS, step)) : undefined}
        footerActions={footerActions}
      >
        {vaultFailed && <p role="alert" className="text-m text-danger">{VAULT_UNAVAILABLE_TEXT}</p>}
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
            ipConfirmed={ipConfirmed}
            onIpConfirmed={handleIpConfirmed}
            keysStored={facts.keysStored}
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
                <p className="text-s text-text-2">키를 다시 넣고, 원하면 연결한 뒤 "다른 기기에서도 쓰기"에서 새 비밀번호로 다시 보관하세요.</p>
              </div>
            )}
            {syncError && <p role="alert" className="text-s text-danger">{syncError}</p>}
            {vaultStatus && vaultStatus.keys > 0 && (
              <p role="status" className="text-s text-success">
                {place}에 키 {vaultStatus.keys}개가 저장돼 있습니다.
              </p>
            )}
          </div>
        )}

        <SecureKeyFrame origin={vault.origin} place={place} visible={showVaultFrame} below={step === "connect"}>
          <VaultFrame frameRef={frameRef} src={vault.url} heightPx={heightPx} />
        </SecureKeyFrame>

        {step === "connect" && (
          <div className="flex flex-col gap-4">
            <ol aria-label="연결 단계" className="flex flex-col gap-2 text-s">
              {DIRECT_CONNECT_STAGES.map((label, index) => {
                const state =
                  directSummary.state === "connected" || index < directSummary.stage
                    ? "done"
                    : directSummary.state === "running" && index === directSummary.stage
                      ? "run"
                      : directSummary.state === "failed" && index === directSummary.stage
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

            {directSummary.state === "failed" && directSummary.refusal && (
              <RecoveryCard
                mode="public"
                broker={activeBroker}
                refusal={directSummary.refusal}
                ips={egressIps}
                checkingIp={directIpChecking}
                ipError={directIpError}
                onCheckLocalIp={() => void handleCheckDirectIp()}
                detail={directSummary.detail}
                onRetry={handleRetryDirect}
                onEditKeys={() => goToStep("keys")}
                onRelogin={() => window.location.reload()}
              />
            )}

            {directSummary.state === "connected" && (
              <>
                <div role="status" className="flex flex-col gap-1 rounded-m border border-success bg-success-soft p-4">
                  <strong className="text-m font-semibold text-text">연결했습니다</strong>
                  {readyAccounts.length > 0 ? (
                    <ConnectedAccounts accounts={readyAccounts} seatKeys={readyAccounts.filter(countsAsSeatKey).length} place={place} />
                  ) : (
                    <p className="text-s text-text-2">
                      {isBrokerAppOnlyHere(activeBroker)
                        ? "키를 저장했습니다. 주문은 데스크톱 앱에서 진행합니다."
                        : `${place}에서 증권사 토큰과 연결을 확인했습니다.`}
                    </p>
                  )}
                </div>
                {readyAccounts.length > 0 && <p className="text-s text-text-2">바로 주문할 수 있습니다.</p>}
                <button type="button" aria-expanded={syncOpen} className="btn self-start" onClick={toggleSync}>
                  다른 기기에서도 쓰기
                </button>
                {syncOpen && <VaultSyncControls client={client} signer={signer} ready={vaultReady} onStatus={setVaultStatus} />}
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
