import { installedDirectControls } from "../../feed/direct/controls";
import { readDirectEnabled } from "../../feed/direct/config";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { type PresenceKey, useKeyPresenceStore } from "../../stores/keyPresence";
import { Switch } from "../ui/Switch";
import { KEY_RECONNECT_ACTION, KEY_STATE_TEXT, KEY_SWITCH_LABEL, KEYS_TITLE, SEAT_GROW_TEXT, seatHeadText } from "./copy";
import { LightModeSwitch } from "./LightModeSwitch";
import { countsAsSeatKey, stateOfKey } from "./keyStates";

function KeyRow({ item }: { item: PresenceKey }) {
  const state = stateOfKey(item);
  const controls = installedDirectControls();
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-m border border-line bg-raised px-3 py-2" data-testid="direct-key-row" data-state={state}>
      <span className="min-w-0 flex-1 truncate text-m font-semibold">{item.alias}</span>
      <span className="text-s text-text-3">{BROKER_GUIDE[item.broker].shortName}</span>
      <span className="text-s text-text-2" data-testid="direct-key-state">
        {KEY_STATE_TEXT[state]}
      </span>
      {state === "reconnect" && (
        <button type="button" className="btn btn-sm" onClick={() => controls?.retry(item.id)}>
          {KEY_RECONNECT_ACTION}
        </button>
      )}
      <Switch size="sm" checked={item.disabled} onChange={(next) => (next ? controls?.keepOff(item.id) : controls?.resume(item.id))} ariaLabel={`${item.alias} ${KEY_SWITCH_LABEL}`} label={KEY_SWITCH_LABEL} />
    </li>
  );
}

export function DirectKeysPanel() {
  const enabled = readDirectEnabled();
  const keys = useKeyPresenceStore((state) => state.keys);
  if (!enabled || keys.length === 0) return null;
  const seatKeys = keys.filter(countsAsSeatKey).length;
  return (
    <section aria-label={KEYS_TITLE} className="flex flex-col gap-3 rounded-m border border-line bg-surface p-3" data-testid="direct-keys">
      <header className="flex flex-col gap-0.5">
        <h3 className="text-m font-semibold" data-testid="direct-keys-head">
          {seatHeadText(seatKeys)}
        </h3>
        <p className="text-s text-text-2">{SEAT_GROW_TEXT}</p>
      </header>
      <ul className="flex flex-col gap-2">
        {keys.map((key) => (
          <KeyRow key={key.id} item={key} />
        ))}
      </ul>
      <LightModeSwitch />
    </section>
  );
}
