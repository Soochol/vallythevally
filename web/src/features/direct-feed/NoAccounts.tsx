import { brokerOrder } from "../../lib/brokers";
import { detailOpenerKey } from "../../lib/settingsPlace";
import {
  ADD_PICK_BROKER_HINT,
  KEY_RESTORE_ACTION,
  NEW_ACCOUNT_TITLE,
  NO_ACCOUNT_DESC,
  NO_ACCOUNT_RESTORE_HINT,
  SAVED_KEYS_DESC,
  SAVED_KEYS_TITLE,
} from "../../vault-client/directFeedCopy";
import { useSavedKeys } from "../../vault-client/savedKeys";
import { openSystemSettings } from "../system-settings/open";
import { BrokerPickText } from "./BrokerPickText";

function SavedKeysCard() {
  return (
    <div className="bk-grp bk-saved" data-testid="saved-keys">
      <div className="bk-row-text">
        <b>{SAVED_KEYS_TITLE}</b>
        <small>{SAVED_KEYS_DESC}</small>
      </div>
      <button type="button" className="btn-primary" data-opens={detailOpenerKey({ kind: "key-restore" })} onClick={() => openSystemSettings({ kind: "key-restore" })}>
        {KEY_RESTORE_ACTION}
      </button>
    </div>
  );
}

export function NoAccounts() {
  const savedKeys = useSavedKeys();
  const saved = savedKeys === "saved";
  return (
    <>
      {saved && <SavedKeysCard />}
      <div className="bk-grp bk-empty">
        <b>{saved ? NEW_ACCOUNT_TITLE : ADD_PICK_BROKER_HINT}</b>
        <p>{NO_ACCOUNT_DESC}</p>
        <div className="bk-pick" role="group" aria-label="증권사">
          {brokerOrder().map((broker) => (
            <button
              key={broker}
              type="button"
              className="bk-pick-btn"
              data-opens={detailOpenerKey({ kind: "account-add", broker })}
              onClick={() => openSystemSettings({ kind: "account-add", broker })}
            >
              <BrokerPickText broker={broker} />
            </button>
          ))}
        </div>
      </div>
      {savedKeys === "none" && <p className="bk-note">{NO_ACCOUNT_RESTORE_HINT}</p>}
    </>
  );
}
