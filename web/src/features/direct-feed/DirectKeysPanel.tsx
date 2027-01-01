import { useRef, useState } from "react";
import type { Broker } from "../../api/generated/contract/Broker";
import { readDirectEnabled } from "../../feed/direct/config";
import { detailOpenerKey } from "../../lib/settingsPlace";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { ChevronIcon, PlusIcon } from "../../ui/icons";
import { openSystemSettings } from "../system-settings/open";
import { Notice } from "../ui/Notice";
import "../../vault-client/broker-figures.css";
import {
  ACCOUNT_HIDE_ACTION,
  ACCOUNT_SHOW_ACTION,
  CONNECT_ACCOUNT_ACTION,
  ENGINE_HELD_BY_OLD_TAB_TEXT,
  ENGINE_UNAVAILABLE_TEXT,
  KEYS_TITLE,
  LOADING_TEXT,
  SYNC_ACTION,
  SYNC_LINK_HINT,
  SYNC_SAVED_TEXT,
} from "../../vault-client/directFeedCopy";
import { isRevealed, useAccountReveal } from "./accountReveal";
import { BrokerGroup } from "./BrokerGroup";
import { DirectOverview } from "./DirectOverview";
import { NoAccounts } from "./NoAccounts";
import { useBrokerGroups, useBrokerRows } from "./brokerRows";
import { useSyncSavedVersion } from "./useSyncSaved";

function LinkRow({ opener, title, hint, value, onOpen }: { opener: string; title: string; hint: string; value: string | null; onOpen(): void }) {
  return (
    <button type="button" className="bk-row bk-link" data-opens={opener} onClick={onOpen}>
      <span className="bk-row-text">
        <b>{title}</b>
        <small>{hint}</small>
      </span>
      <span className="bk-row-value">
        {value !== null && <span data-testid={`${opener}-value`}>{value}</span>}
        <span aria-hidden="true" className="bk-chev">
          <ChevronIcon size={16} />
        </span>
      </span>
    </button>
  );
}

function BrokerLinks() {
  const savedVersion = useSyncSavedVersion();
  return (
    <div className="bk-rows" data-testid="direct-broker-links">
      <LinkRow
        opener="vault-sync"
        title={SYNC_ACTION}
        hint={SYNC_LINK_HINT}
        value={savedVersion === null ? null : SYNC_SAVED_TEXT}
        onOpen={() => openSystemSettings({ kind: "vault-sync" })}
      />
    </div>
  );
}

function ConnectAccountButton() {
  return (
    <button
      type="button"
      className="btn-primary bk-head-add"
      data-opens={detailOpenerKey({ kind: "account-add" })}
      onClick={() => openSystemSettings({ kind: "account-add" })}
    >
      <PlusIcon />
      {CONNECT_ACCOUNT_ACTION}
    </button>
  );
}

export function DirectKeysHeadActions() {
  const enabled = readDirectEnabled();
  const rows = useBrokerRows();
  const reveal = useAccountReveal();
  if (!enabled || rows.length === 0) return null;
  const allShown = rows.every((row) => isRevealed(reveal, row.rowId));
  return (
    <>
      <button type="button" className="btn-ghost" aria-pressed={allShown} onClick={() => reveal.setAll(!allShown)}>
        {allShown ? ACCOUNT_HIDE_ACTION : ACCOUNT_SHOW_ACTION}
      </button>
      <ConnectAccountButton />
    </>
  );
}

export function DirectKeysPanel() {
  const enabled = readDirectEnabled();
  const groups = useBrokerGroups();
  const engine = useKeyPresenceStore((state) => state.engine);
  const heldByOldTab = useKeyPresenceStore((state) => state.engineHeldByOldTab);
  const panelRef = useRef<HTMLElement>(null);
  const [expandedBroker, setExpandedBroker] = useState<Broker | null>(null);

  if (!enabled) return null;

  const openIp = (broker: Broker) => {
    if (groups.some((group) => group.broker === broker && group.ipRefused)) {
      panelRef.current?.querySelector<HTMLElement>(`[data-testid="broker-ip-panel-${broker}"] button`)?.focus();
      return;
    }
    setExpandedBroker(broker);
  };

  return (
    <section ref={panelRef} aria-label={KEYS_TITLE} className="sys-groups" data-testid="direct-keys">
      {heldByOldTab ? (
        <Notice tone="warning">{ENGINE_HELD_BY_OLD_TAB_TEXT}</Notice>
      ) : (
        engine === "unavailable" && <Notice tone="danger">{ENGINE_UNAVAILABLE_TEXT}</Notice>
      )}
      {groups.length > 0 ? (
        <>
          <DirectOverview showIp={expandedBroker === null && !groups.some((group) => group.ipRefused)} />
          {groups.map((group) => (
            <BrokerGroup
              key={group.broker}
              group={group}
              ipOpen={group.ipRefused || expandedBroker === group.broker}
              onToggleIp={() => setExpandedBroker((current) => (current === group.broker ? null : group.broker))}
              onOpenIp={openIp}
            />
          ))}
          <div className="sys-group">
            <div className="sys-group-body">
              <BrokerLinks />
            </div>
          </div>
        </>
      ) : heldByOldTab ? null : engine === "starting" ? (
        <div className="bk-grp bk-empty">
          <p role="status" className="text-m text-text-3">
            {LOADING_TEXT}
          </p>
        </div>
      ) : (
        <NoAccounts />
      )}
    </section>
  );
}
