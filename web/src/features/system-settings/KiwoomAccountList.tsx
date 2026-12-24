import { useQueryClient } from "@tanstack/react-query";
import { memo, useEffect, useState } from "react";
import { connectKiwoomKey, KIWOOM_KEYS_QUERY_KEY, loadKiwoomLink, ORDERS_QUERY_KEY, storeKiwoomKeys, useKiwoomKeys, useOrdersStatus } from "../../session/system";
import type { KiwoomKeyList } from "../../api/generated/KiwoomKeyList";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { ErrorState, Skeleton } from "../overlay/State";
import { Notice } from "../ui/Notice";
import { AddKeyPanel } from "./AddKeyPanel";
import { BROKERS } from "../../lib/brokers";
import { MOCK_KEY_NOTICE } from "./KiwoomKeyForm";
import { KiwoomKeyRow } from "./KiwoomKeyRow";
import { brokerKeys, brokersShown, KEY_LIST_REFRESH_MS } from "./kiwoomKeys";
import { SettingsGroup, SettingsGroupTail } from "./SettingsGroup";
import { useCommand } from "./useCommand";
import { useWaitingClock } from "./useWaitingClock";

export const IP_HALT_TEXT = "이 PC에서는 직접 연결할 수 없습니다. 이 PC의 IP를 등록하면 모든 키에 적용됩니다";

function IpHaltNotice({ list, onOpenIpHelp }: { list: KiwoomKeyList; onOpenIpHelp(): void }) {
  const queryClient = useQueryClient();
  const command = useCommand();
  const anchor = list.keys.find((key) => key.broker === "kiwoom" && !key.disabled);
  const reconnect = () =>
    void command.run(async () => {
      if (!anchor) return;
      await storeKiwoomKeys(queryClient, await connectKiwoomKey(anchor.keyId, { acknowledged: true }));
      await loadKiwoomLink();
    });
  return (
    <Notice tone="danger">
      <div className="flex flex-col gap-2" data-testid="ip-halt">
        <p>{IP_HALT_TEXT}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn" onClick={onOpenIpHelp}>IP 확인</button>
          <button type="button" className="btn-primary" disabled={command.busy || !anchor} onClick={reconnect}>다시 연결</button>
        </div>
        {command.error && <p role="alert">{command.error}</p>}
      </div>
    </Notice>
  );
}

export const KiwoomAccountList = memo(function KiwoomAccountList({ onOpenIpHelp }: { onOpenIpHelp(): void }) {
  const queryClient = useQueryClient();
  const query = useKiwoomKeys(KEY_LIST_REFRESH_MS);
  const status = useKiwoomLinkStore((s) => s.status);
  const [expanded, setExpanded] = useState<string | null>(null);
  const orders = useOrdersStatus().data?.accounts;
  const list = query.data;
  const now = useWaitingClock(list?.keys.flatMap((key) => [key.link.retryAt, key.reconnectAt]) ?? []);
  const mock = status?.environment === "mock";

  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: KIWOOM_KEYS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
  }, [status, queryClient]);

  if (!list) return (
    <section aria-label="계좌 목록" className="sys-flat">
      {query.isError ? <ErrorState message="키 목록을 불러오지 못했습니다" retry={() => void query.refetch()} /> : <Skeleton label="키 목록을 불러오는 중입니다" />}
    </section>
  );

  return (
    <section aria-label="계좌 목록" className="sys-groups">
      {list.keyFileProblem && <Notice tone="danger">{list.keyFileProblem}</Notice>}
      {list.ipHalt !== null && <IpHaltNotice list={list} onOpenIpHelp={onOpenIpHelp} />}
      {brokersShown(list).map((broker) => {
        const keys = brokerKeys(list, broker);
        return (
          <SettingsGroup key={broker} title={BROKERS[broker].name} meta={<span className="sys-group-meta" aria-label={`${keys.length}개 / 상한 ${list.limit}개`}>{keys.length} / {list.limit}</span>}>
            <ul className="flex flex-col">
              {keys.map((key) => (
                <KiwoomKeyRow key={key.keyId} entry={key} order={orders?.find((account) => account.keyId === key.keyId)} keys={list.keys} mock={mock} expanded={expanded === key.keyId} now={now} onToggle={() => setExpanded(expanded === key.keyId ? null : key.keyId)} onOpenIpHelp={onOpenIpHelp} />
              ))}
            </ul>
          </SettingsGroup>
        );
      })}
      <SettingsGroupTail>
        {mock ? <p className="text-s text-text-3" data-testid="mock-key-notice">{MOCK_KEY_NOTICE}</p> : <AddKeyPanel list={list} now={now} onOpenIpHelp={onOpenIpHelp} onOpenOrders={setExpanded} />}
      </SettingsGroupTail>
    </section>
  );
});
