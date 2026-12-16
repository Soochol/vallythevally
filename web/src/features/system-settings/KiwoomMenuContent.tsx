import { useCallback, useState } from "react";
import { useKiwoomKeys } from "../../session/system";
import { useAccountStore } from "../../stores/account";
import { useMarketSource } from "../../stores/kiwoomLink";
import { useSelectionStore } from "../../stores/selection";
import { readWizardProgress, resumeStepNumber } from "../../vault-client/keyFlow";
import { localWizardFacts } from "../setup-wizard/localDriver";
import { openKeyWizard } from "../../stores/setupWizardOpen";
import { KiwoomAccountList } from "./KiwoomAccountList";
import { KiwoomIpHelp } from "./KiwoomIpHelp";
import { KiwoomStatusCard } from "./KiwoomStatusCard";
import { KiwoomUsageCard } from "./KiwoomUsageCard";
import { MarketKeyLine } from "./MarketKeyLine";
import { feedLine, KEY_LIST_REFRESH_MS, marketKeyOf } from "./kiwoomKeys";
import { useKiwoomPanel } from "./useKiwoomPanel";
import { useMarketPanel } from "./useMarketPanel";
import "./broker-tab.css";

export function KiwoomMenuContent() {
  const account = useAccountStore((s) => s.status);
  const closeDialog = useSelectionStore((s) => s.closeDialog);
  const keys = useKiwoomKeys(KEY_LIST_REFRESH_MS).data?.keys;
  const marketKey = keys && marketKeyOf(keys);
  const kiwoom = useKiwoomPanel();
  const panel = useMarketPanel(kiwoom, marketKey);
  const source = useMarketSource();
  const [ipHelpRequests, setIpHelpRequests] = useState(0);
  const openIpHelp = useCallback(() => setIpHelpRequests((n) => n + 1), []);
  const line = feedLine(source, keys ?? []);
  const ipHelpProps = { status: kiwoom.status, checked: kiwoom.checkedIp, onChecked: kiwoom.setCheckedIp, command: kiwoom.ipCommand, openRequests: ipHelpRequests };
  const ipHelpInline = panel.view.ipHelpOpensByItself;
  const noKeys = (keys !== undefined && keys.length === 0) || panel.status?.state === "noKey";
  const canLaunchWizard = (account?.state === "local_only" || account?.state === "signed_in") && noKeys;
  const accountId = account?.state === "signed_in" ? account.accountId : account?.state === "local_only" ? "local" : null;
  const savedProgress = readWizardProgress(accountId);
  const wizardFacts = localWizardFacts(kiwoom.status, kiwoom.confirmations.registeredIp || savedProgress.ipConfirmedAt !== null, false);
  const pausedStep = resumeStepNumber("local", wizardFacts);

  const launchWizard = () => {
    closeDialog();
    openKeyWizard();
  };

  return (
    <div className="sys-stack">
      {canLaunchWizard && (
        <section aria-label="키 등록 마법사" data-testid="kiwoom-wizard-callout" className="sys-card-row sys-flat">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h3 className="text-m font-semibold">
              {pausedStep > 1 ? `키 등록을 ${pausedStep}단계에서 멈췄습니다` : "처음 연결이라면 마법사로 차례대로 설정하세요"}
            </h3>
            <p className="text-s text-text-2">공인 IP 등록, 앱키 입력, 연결 테스트와 원인별 복구를 한 흐름으로 안내합니다.</p>
          </div>
          <button type="button" className="btn-primary" onClick={launchWizard}>
            {pausedStep > 1 ? "이어서 하기" : "키 등록 마법사 열기"}
          </button>
        </section>
      )}
      <KiwoomStatusCard
        label="시세 공급원"
        heading="시세 공급원"
        description="차트·호가·체결 시세를 받는 키입니다"
        header={<MarketKeyLine keys={keys ?? []} />}
        footer={line && <p className="text-s text-text-3" data-testid="feed-line">{line}</p>}
        ipHelp={<KiwoomIpHelp {...ipHelpProps} inline openByItself />}
        broker={marketKey?.broker}
        status={panel.status}
        view={panel.view}
        confirmations={panel.confirmations}
        onConfirm={panel.confirm}
        busy={panel.command.busy}
        onConnect={panel.connect}
        onDisconnect={panel.disconnect}
        onRecheckTokenFile={panel.recheckTokenFile}
      />
      {panel.command.error && <p role="alert" className="text-m text-danger">{panel.command.error}</p>}
      <KiwoomAccountList onOpenIpHelp={openIpHelp} />
      <KiwoomUsageCard />
      {!ipHelpInline && <KiwoomIpHelp {...ipHelpProps} openByItself={kiwoom.view.ipHelpOpensByItself} />}
      {kiwoom.ipCommand.error && <p role="alert" className="text-m text-danger">{kiwoom.ipCommand.error}</p>}
    </div>
  );
}
