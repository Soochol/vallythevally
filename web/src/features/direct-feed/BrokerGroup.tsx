import { useId } from "react";
import type { Broker } from "../../api/generated/contract/Broker";
import { installedDirectControls } from "../../feed/direct/controls";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { detailOpenerKey } from "../../lib/settingsPlace";
import { ChevronIcon } from "../../ui/icons";
import { IP_REGISTER_TOGGLE_ACTION, KEY_MANAGE_ACTION, KEY_USE_SWITCH_LABEL } from "../../vault-client/directFeedCopy";
import { Switch } from "../ui/Switch";
import { fullAccount, maskedAccount } from "./accountNumber";
import { isRevealed, useAccountReveal } from "./accountReveal";
import { BrokerIpPanel } from "./BrokerIpPanel";
import { type BrokerGroupModel, type BrokerRow, rowStatusOf } from "./brokerRows";
import { fixOf, openAccountDetail } from "./rowActions";

const BROKER_MARK: Record<Broker, string> = { kiwoom: "키", kis: "한", toss: "토" };

function AccountRow({ row, onOpenIp }: { row: BrokerRow; onOpenIp(broker: Broker): void }) {
  const shown = useAccountReveal((state) => isRevealed(state, row.rowId));
  const status = rowStatusOf(row);
  const { keyId } = row;
  return (
    <li className="bk-acc" data-testid="direct-key-row" data-state={row.state} data-link={row.link}>
      <button
        type="button"
        className="bk-acc-open"
        aria-label={`${row.alias} ${KEY_MANAGE_ACTION}`}
        data-opens={detailOpenerKey({ kind: "account", keyId: row.rowId })}
        onClick={() => openAccountDetail(row.rowId)}
      >
        <span aria-hidden="true" className="bk-mark">{BROKER_MARK[row.broker]}</span>
        <b>{row.alias}</b>
        {row.account !== null && (
          <span className="bk-mono" data-testid="direct-key-account">
            {shown ? fullAccount(row.broker, row.account) : maskedAccount(row.account)}
          </span>
        )}
      </button>
      {status.fix === null ? (
        <span className="bk-st" data-testid="direct-key-state" data-tone={status.tone}>
          <i aria-hidden="true" />
          <span>{status.text}</span>
        </span>
      ) : (
        <button
          type="button"
          className="bk-st bk-st-fix"
          data-testid="direct-key-state"
          data-tone={status.tone}
          aria-label={`${row.alias} ${status.text}`}
          onClick={fixOf(row, status.fix, onOpenIp)}
        >
          <i aria-hidden="true" />
          <span>{status.text}</span>
        </button>
      )}
      {keyId !== null ? (
        <Switch
          className="bk-acc-switch"
          label={KEY_USE_SWITCH_LABEL}
          ariaLabel={`${row.alias} ${KEY_USE_SWITCH_LABEL}`}
          checked={!row.disabled}
          onChange={(next) => (next ? installedDirectControls()?.resume(keyId) : installedDirectControls()?.keepOff(keyId))}
        />
      ) : (
        <span aria-hidden="true" className="bk-acc-spacer" />
      )}
      <span aria-hidden="true" className="bk-chev bk-acc-chev">
        <ChevronIcon size={16} />
      </span>
    </li>
  );
}

export function BrokerGroup({
  group,
  ipOpen,
  onToggleIp,
  onOpenIp,
}: {
  group: BrokerGroupModel;
  ipOpen: boolean;
  onToggleIp(): void;
  onOpenIp(broker: Broker): void;
}) {
  const ids = useId();
  const headingId = `${ids}-heading`;
  const ipPanelId = `${ids}-ip`;
  const guide = BROKER_GUIDE[group.broker];
  return (
    <section
      className="sys-group"
      aria-labelledby={headingId}
      data-testid={`broker-group-${group.broker}`}
      data-broker={group.broker}
    >
      <div className="sys-group-head">
        <h3 id={headingId}>{guide.name}</h3>
        {group.subtitle !== null && (
          <small
            data-testid={group.broker === "kiwoom" ? "direct-seat-total" : undefined}
            data-off={group.subtitleOff ? "" : undefined}
          >
            {group.subtitle}
          </small>
        )}
        {!group.ipRefused && (
          <button
            type="button"
            className="btn-ghost bk-ip-toggle"
            aria-expanded={ipOpen}
            aria-controls={ipPanelId}
            onClick={onToggleIp}
          >
            {IP_REGISTER_TOGGLE_ACTION}
            <span aria-hidden="true" className="bk-ip-caret" data-open={ipOpen ? "" : undefined}>
              <ChevronIcon size={14} />
            </span>
          </button>
        )}
      </div>
      <div className="sys-group-body">
        {ipOpen && (
          <div id={ipPanelId}>
            <BrokerIpPanel broker={group.broker} refused={group.ipRefused} />
          </div>
        )}
        <ul className="bk-acc-list">
          {group.rows.map((row) => (
            <AccountRow key={row.rowId} row={row} onOpenIp={onOpenIp} />
          ))}
        </ul>
      </div>
    </section>
  );
}
