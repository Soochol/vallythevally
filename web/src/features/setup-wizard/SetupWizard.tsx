import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Broker } from "../../api/generated/Broker";
import type { InitialSyncChoice } from "../../api/generated/InitialSyncChoice";
import { checkPublicIp, loadKiwoomLink, useOrdersStatus } from "../../api/system";
import { formatKstMinute } from "../../chart/time";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { useAccountStore } from "../../stores/account";
import { useKiwoomOnlyLink } from "../../stores/kiwoomLink";
import { useSetupChangeStore } from "../../stores/setupChange";
import { PROVIDER_NAME } from "../account/provider";
import { maskedTail } from "../direct-feed/accountNumber";
import { IpRegisterCard } from "../key-wizard/IpRegisterCard";
import { RecoveryCard } from "../key-wizard/RecoveryCard";
import { WizardShell } from "../key-wizard/WizardShell";
import {
  canAdvanceStep,
  clearWizardProgress,
  nextWizardStep,
  prevWizardStep,
  readWizardProgress,
  refusalFromLocalProblem,
  resumeStep,
  stepsFor,
  stepTitle,
  type WizardStepId,
  writeWizardProgress,
} from "../key-wizard/flow";
import { KiwoomKeyForm } from "../system-settings/KiwoomKeyForm";
import { CONNECT_STEPS, formatRemaining } from "../system-settings/kiwoomPanel";
import { useKiwoomPanel } from "../system-settings/useKiwoomPanel";
import { Kbd } from "../ui/Kbd";
import { SetupStepPanel, SyncNote } from "./SetupStepPanel";
import { localConnectStageIndex, localIpToRegister, localWizardFacts } from "./localDriver";
import { needsChoice, useWizardStore } from "./wizardOpen";

const WIZARD_BROKER: Broker = "kiwoom";
const WIZARD_BROKER_NAME = BROKER_GUIDE[WIZARD_BROKER].shortName;

const NEXT_THINGS: readonly { title: string; body: ReactNode }[] = [
  { title: "종목 찾기", body: <><Kbd>/</Kbd> 키로 종목을 검색해 차트에 엽니다</> },
  { title: "관심종목", body: "차트 옆 목록에 자주 보는 종목을 모읍니다" },
  { title: "계정 셋업", body: "시스템 설정의 계정에서 다른 PC와 맞추는 상태를 봅니다" },
];

export function SetupWizard() {
  const account = useAccountStore((s) => s.status);
  const link = useKiwoomOnlyLink();
  const choosing = needsChoice(account);
  const hide = useWizardStore((s) => s.hide);
  useEffect(() => {
    const load = new AbortController();
    void loadKiwoomLink(load.signal);
    return () => load.abort();
  }, []);

  if (link === null) {
    return (
      <div role="dialog" aria-modal="true" aria-labelledby="setup-wizard-title" className="fixed inset-0 z-[var(--z-modal)] overflow-y-auto bg-bg">
        <div className="mx-auto flex min-h-full w-full flex-col items-center gap-4 px-4 py-6 md:py-10">
          <h1 id="setup-wizard-title" className="sr-only">처음 설정</h1>
          <p className="text-m text-text-2">연결 상태를 불러오는 중입니다</p>
        </div>
      </div>
    );
  }

  const accountId = account?.state === "signed_in" ? account.accountId : null;
  const savedProgress = readWizardProgress(accountId);
  const initial = resumeStep("local", localWizardFacts(link, savedProgress.ipConfirmedAt !== null, choosing));
  return <WizardBody key={accountId ?? ""} initial={initial} initialIpConfirmed={savedProgress.ipConfirmedAt !== null || link.registeredIp !== null} onClose={hide} />;
}

function WizardBody({ initial, initialIpConfirmed, onClose }: { initial: WizardStepId; initialIpConfirmed: boolean; onClose(): void }) {
  const account = useAccountStore((s) => s.status);
  const accountId = account?.state === "signed_in" ? account.accountId : null;
  const panel = useKiwoomPanel(true);
  const orders = useOrdersStatus();
  const [step, setStep] = useState<WizardStepId>(initial);
  const [chosen, setChosen] = useState<InitialSyncChoice | null>(null);
  const [editingKey, setEditingKey] = useState(false);
  const [ipConfirmed, setIpConfirmed] = useState(initialIpConfirmed);
  const choosing = needsChoice(account);
  const [withChoice, setWithChoice] = useState(choosing);
  if (choosing && !withChoice) setWithChoice(true);

  const connected = panel.status?.state === "connected";
  const wasConnected = useRef(connected);
  useEffect(() => {
    if (step === "connect" && !wasConnected.current && connected && withChoice && choosing) {
      setStep("setup");
    }
    wasConnected.current = connected;
  }, [connected, step, withChoice, choosing]);

  if (account?.state !== "signed_in" || !panel.status) return null;

  const status = panel.status;
  const steps = stepsFor("local", withChoice);
  const facts = { ...localWizardFacts(status, ipConfirmed, choosing), ipConfirmed: ipConfirmed || connected };
  const ipInfo = localIpToRegister(panel.checkedIp, status);
  const localIps = [panel.checkedIp?.ip, status.registeredIp?.ip].filter((ip): ip is string => Boolean(ip));
  const uniqueLocalIps = [...new Set(localIps)];

  const handleIpConfirm = (checked: boolean) => {
    setIpConfirmed(checked);
    const current = readWizardProgress(accountId);
    writeWizardProgress(accountId, { ...current, ipConfirmedAt: checked ? Date.now() : null });
    panel.confirm({ ...panel.confirmations, registeredIp: checked }, checked);
  };

  const handleCheckLocalIp = () => {
    void panel.ipCommand.run(async () => {
      panel.setCheckedIp(await checkPublicIp());
    });
  };

  const handleFinish = () => {
    clearWizardProgress(accountId);
    onClose();
  };

  const handleLater = () => {
    if (choosing) setStep("setup");
    else onClose();
  };

  const showLater = step !== "setup";
  const canGoPrev = step !== "prepare" && !(step === "setup" && choosing);

  const title = step === "connect" && connected ? `${WIZARD_BROKER_NAME}에 연결했습니다` : stepTitle(step, WIZARD_BROKER);

  let footerActions: ReactNode = null;
  if (step === "prepare") {
    footerActions = (
      <button type="button" className="btn-primary" disabled={!canAdvanceStep("prepare", facts)} onClick={() => setStep(nextWizardStep(steps, "prepare"))}>
        다음
      </button>
    );
  } else if (step === "keys" && status.keySource !== "none" && !editingKey) {
    footerActions = (
      <button type="button" className="btn-primary" onClick={() => setStep(nextWizardStep(steps, "keys"))}>
        다음
      </button>
    );
  } else if (step === "connect" && connected) {
    footerActions =
      withChoice && choosing ? (
        <button type="button" className="btn-primary" onClick={() => setStep("setup")}>
          다음
        </button>
      ) : (
        <button type="button" className="btn-primary" onClick={handleFinish}>
          차트 보기
        </button>
      );
  } else if (step === "setup" && !choosing) {
    footerActions = (
      <button type="button" className="btn-primary" onClick={handleFinish}>
        차트 보기
      </button>
    );
  }

  return (
    <WizardShell
      kicker="처음 설정"
      title={title}
      subtitle={`${PROVIDER_NAME[account.provider]} 계정으로 로그인했습니다. ${WIZARD_BROKER_NAME} 연결과 셋업을 차례로 맞춥니다.`}
      steps={steps}
      current={step}
      facts={facts}
      allowClose={!choosing}
      onClose={onClose}
      onLater={showLater ? handleLater : undefined}
      onPrev={canGoPrev ? () => setStep(prevWizardStep(steps, step)) : undefined}
      footerActions={footerActions}
    >
      {step === "prepare" && (
        <IpRegisterCard
          mode="local"
          ipInfo={ipInfo}
          ipConfirmed={ipConfirmed}
          onIpConfirmed={handleIpConfirm}
          keysStored={status.keySource !== "none"}
          onCheckLocalIp={handleCheckLocalIp}
          checkingIp={panel.ipCommand.busy}
          ipError={panel.ipCommand.error}
          lastCheckedText={panel.checkedIp ? formatKstMinute(panel.checkedIp.checkedAt) : null}
        />
      )}

      {step === "keys" && (
        <>
          <p className="text-m text-text-2">
            {WIZARD_BROKER_NAME} Open API 앱키와 시크릿을 넣습니다. 키는 이 PC에만 저장되고 계정 서버에는 올라가지 않습니다.
          </p>
          <KiwoomKeyForm
            status={status}
            command={panel.command}
            onSaved={() => {
              panel.clearConfirmations();
              setStep("connect");
            }}
            onOpenIpHelp={() => setStep("prepare")}
            onEditingChange={setEditingKey}
          />
          {panel.command.error && <p role="alert" className="text-m text-danger">{panel.command.error}</p>}
        </>
      )}

      {step === "connect" && (
        <div className="flex flex-col gap-4">
          <LocalConnectStages status={status} />

          {status.state === "connecting" && (
            <div className="flex flex-col gap-2 rounded-m border border-line bg-raised p-4">
              <h3 className="text-m font-semibold">
                {status.step === "issueInterval" ? "발급 간격 대기" : "연결 중"}
              </h3>
              <p className="text-s text-text-2">{status.message}</p>
              {panel.view.countdown && panel.view.countdown.remainingSeconds > 0 && (
                <p className="text-s text-warning">
                  {formatRemaining(panel.view.countdown.remainingSeconds)} 뒤 저절로 이어 연결합니다
                </p>
              )}
            </div>
          )}

          {status.state === "disconnected" && (
            <div className="flex flex-col items-start gap-3 rounded-m border border-line bg-raised p-4">
              {panel.view.startNote && <p className="text-m text-text">{panel.view.startNote}</p>}
              <button type="button" className="btn-primary" disabled={panel.command.busy} onClick={() => panel.connect(false)}>
                {`${WIZARD_BROKER_NAME}에 연결`}
              </button>
            </div>
          )}

          {status.state === "noKey" && (
            <div className="flex flex-col items-start gap-3 rounded-m border border-line bg-raised p-4">
              <p className="text-m text-text-2">아직 저장된 {WIZARD_BROKER_NAME} 키가 없습니다. 이전 단계에서 키를 저장하세요.</p>
              <button type="button" className="btn-primary" onClick={() => setStep("keys")}>
                키 입력으로
              </button>
            </div>
          )}

          {status.state === "failed" && (
            status.problem === "tokenFileUnusable" ? (
              <div role="alert" className="flex flex-col items-start gap-3 rounded-m border border-danger bg-danger-soft p-4">
                <h3 className="text-m font-semibold">토큰 파일을 읽지 못했습니다</h3>
                <p className="text-s text-text-2">{status.message}</p>
                <button type="button" className="btn-primary" disabled={panel.command.busy} onClick={panel.recheckTokenFile}>
                  파일 다시 확인
                </button>
              </div>
            ) : (
              <RecoveryCard
                mode="local"
                refusal={refusalFromLocalProblem(status.problem, status.message, WIZARD_BROKER, status.needsAcknowledgement)}
                ips={uniqueLocalIps}
                detail={status.message}
                remainingSeconds={panel.view.countdown?.remainingSeconds ?? 0}
                busy={panel.command.busy}
                checkingIp={panel.ipCommand.busy}
                ipError={panel.ipCommand.error}
                onCheckLocalIp={handleCheckLocalIp}
                onRetry={panel.view.connect ? (acknowledged) => panel.connect(acknowledged) : undefined}
                onEditKeys={() => setStep("keys")}
              />
            )
          )}

          {status.state === "connected" && (
            <>
              <div role="status" className="flex flex-col gap-1 rounded-m border border-success bg-success-soft p-4">
                <strong className="text-m font-semibold text-text">{`${WIZARD_BROKER_NAME}에 연결했습니다`}</strong>
                <p className="text-s text-text-2">다음부터는 서버를 켜면 자동으로 연결합니다</p>
              </div>
              {orders.data && orders.data.accounts.length > 0 && (
                <ul aria-label="연결된 계좌" className="flex flex-col gap-2">
                  {orders.data.accounts.map((item) => (
                    <li key={item.keyId} className="flex items-center justify-between rounded-m border border-line bg-raised px-3 py-2 text-m">
                      <span className="font-semibold">{item.alias}</span>
                      <span className="font-mono text-text-2">{item.accountTail ? maskedTail(item.accountTail) : "계좌 확인 중"}</span>
                    </li>
                  ))}
                </ul>
              )}
              <SyncNote sync={account.sync} chosen={chosen} />
              <ul aria-label="다음 할 일" className="grid grid-cols-3 gap-2 max-md:grid-cols-1">
                {NEXT_THINGS.map((thing) => (
                  <li key={thing.title} className="flex flex-col gap-1 rounded-m border border-line bg-raised p-3">
                    <span className="text-m font-semibold">{thing.title}</span>
                    <span className="text-s text-text-2">{thing.body}</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {panel.command.error && <p role="alert" className="text-m text-danger">{panel.command.error}</p>}
        </div>
      )}

      {step === "setup" && (
        <>
          <SetupStepPanel
            sync={account.sync}
            chosen={chosen}
            onChosen={(choice) => {
              setChosen(choice);
              useSetupChangeStore.getState().settleChoice();
            }}
          />
          {!choosing && (
            <ul aria-label="다음 할 일" className="grid grid-cols-3 gap-2 max-md:grid-cols-1">
              {NEXT_THINGS.map((thing) => (
                <li key={thing.title} className="flex flex-col gap-1 rounded-m border border-line bg-raised p-3">
                  <span className="text-m font-semibold">{thing.title}</span>
                  <span className="text-s text-text-2">{thing.body}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </WizardShell>
  );
}

function LocalConnectStages({ status }: { status: NonNullable<ReturnType<typeof useKiwoomPanel>["status"]> }) {
  const stageIndex = localConnectStageIndex(status);
  return (
    <ol aria-label="연결 단계" className="grid grid-cols-4 gap-2 max-md:grid-cols-2">
      {CONNECT_STEPS.map((item, index) => {
        const state =
          status.state === "connected" || index < stageIndex
            ? "done"
            : status.state === "connecting" && index === stageIndex
              ? "run"
              : status.state === "failed" && index === stageIndex
                ? "fail"
                : "idle";
        return (
          <li
            key={item.step}
            aria-current={state === "run" ? "step" : undefined}
            data-stage-state={state}
            className="flex flex-col gap-1 text-s text-text-3 data-[stage-state=done]:text-success data-[stage-state=fail]:text-danger data-[stage-state=run]:font-semibold data-[stage-state=run]:text-accent"
          >
            <span aria-hidden="true" className="h-1 rounded-round bg-current opacity-60" />
            <span>{index + 1}. {item.label}</span>
          </li>
        );
      })}
    </ol>
  );
}
