import { BROKER_PROFILE } from "../../api/generated/brokerProfiles";
import type { Broker } from "../../api/generated/contract/Broker";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { brokerChips } from "./brokerCards";

interface BrokerPickerCardProps {
  brokers: readonly Broker[];
  enabled: readonly Broker[];
  connected: readonly Broker[];
  selected: Broker | null;
  onSelect(broker: Broker): void;
}

export function BrokerPickerCard({ brokers, enabled, connected, selected, onSelect }: BrokerPickerCardProps) {
  return (
    <div role="group" aria-label="증권사 고르기" className="flex flex-col gap-2">
      {brokers.map((broker) => {
        const ready = enabled.includes(broker);
        const chips = brokerChips(BROKER_PROFILE[broker]);
        const name = BROKER_GUIDE[broker].name;
        return (
          <button
            key={broker}
            type="button"
            disabled={!ready}
            aria-pressed={selected === broker}
            onClick={() => onSelect(broker)}
            className="flex flex-col items-start gap-2 rounded-m border border-[var(--line-strong)] bg-raised p-3 text-left enabled:hover:bg-overlay aria-pressed:border-accent aria-pressed:bg-accent-soft disabled:text-[var(--text-off)] disabled:[&_*]:text-[var(--text-off)]"
          >
            <span className="flex w-full items-center justify-between gap-2">
              <strong className="text-m font-semibold text-text">{name}</strong>
              {!ready && <span className="text-s text-text-3">준비 중</span>}
              {ready && connected.includes(broker) && <span className="text-s text-success">연결됨</span>}
            </span>
            <ul aria-label={`${name} 지원`} className="flex flex-wrap gap-1.5">
              {chips.support.map((chip) => (
                <li key={chip} className="rounded-s border border-line bg-bg px-2 py-0.5 text-s text-text-2">{chip}</li>
              ))}
            </ul>
            {chips.caution.length > 0 && (
              <ul aria-label={`${name} 주의`} className="flex flex-wrap gap-1.5">
                {chips.caution.map((chip) => (
                  <li key={chip} className="rounded-s border border-warning bg-warning-soft px-2 py-0.5 text-s text-warning">{chip}</li>
                ))}
              </ul>
            )}
          </button>
        );
      })}
    </div>
  );
}
