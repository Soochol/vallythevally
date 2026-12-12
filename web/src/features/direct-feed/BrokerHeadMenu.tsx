import { useState, useSyncExternalStore } from "react";
import { lightMode } from "../../feed/direct/lightMode";
import type { VaultLocation } from "../../vault-client/config";
import { isRevealed, useAccountReveal } from "./accountReveal";
import { useBrokerRows } from "./brokerRows";
import { ACCOUNT_HIDE_ACTION, ACCOUNT_SHOW_ACTION, HEAD_MENU_LABEL, IP_MENU_ACTION, LIGHT_LABEL, SYNC_ACTION } from "../../vault-client/directFeedCopy";
import { useIpDialog } from "./ipDialog";
import { MoreMenu } from "./MoreMenu";
import { VaultDialog } from "./VaultDialog";

export function BrokerHeadMenu({ vault }: { vault: VaultLocation }) {
  const rows = useBrokerRows();
  const reveal = useAccountReveal();
  const light = useSyncExternalStore(lightMode.subscribe, lightMode.on, () => false);
  const showIp = useIpDialog((state) => state.show);
  const [syncing, setSyncing] = useState(false);
  if (rows.length === 0) return null;
  const allShown = rows.every((row) => isRevealed(reveal, row.rowId));
  return (
    <>
      <MoreMenu
        label={HEAD_MENU_LABEL}
        switches={[{ label: LIGHT_LABEL, checked: light, onChange: (next) => lightMode.set(next), testId: "direct-light-mode-switch" }]}
        actions={[
          { label: SYNC_ACTION, onSelect: () => setSyncing(true) },
          { label: IP_MENU_ACTION, onSelect: showIp },
          { label: allShown ? ACCOUNT_HIDE_ACTION : ACCOUNT_SHOW_ACTION, onSelect: () => reveal.setAll(!allShown) },
        ]}
      />
      {syncing && <VaultDialog vault={vault} request={{ kind: "sync" }} onClose={() => setSyncing(false)} />}
    </>
  );
}
